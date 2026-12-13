#![allow(dead_code)]

//! Modulo 6 (Avanzato) — Server Live SSE (Server-Sent Events) & Controllo Radio Real-Time.
//!
//! Trasforma il driver user-space in un ponte HTTP/1.1 + SSE a zero dipendenze esterne
//! (`std::net::TcpListener`, `std::sync::mpsc::SyncSender`, `AtomicU8`):
//! - `GET /events`         -> Stream `text/event-stream` (`event: frame` ed `event: stats`)
//! - `GET /api/status`     -> Stato JSON corrente della chiavetta WG111v3
//! - `GET /api/channel`    -> Cambia canale al volo (`?ch=1..13` oppure `?mode=hop`) sul PLL RTL8225z2
//!
//! Architettura concorrente non bloccante:
//! Un thread dedicato accetta le connessioni HTTP del browser; il thread USB principale esegue
//! `read_bulk(0x83)` e usa `try_send` su canali limitati (`sync_channel(64)`) in modo che un
//! tab del browser lento o disconnesso non rallenti mai la ricezione hardware dei pacchetti.

use crate::eeprom::ChannelTxPower;
use crate::rf_rtl8225::{channel_to_freq_mhz, set_channel};
use crate::rtl8187b::HwRev;
use crate::rx_80211::{
    parse_80211_frame, parse_rx_hdr, EP_BULK_RX, RTL8187B_RX_HDR_LEN, RTL8187_MAX_RX,
};
use rusb::{DeviceHandle, UsbContext};
use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

/// Stato condiviso lock-free tra il server HTTP/SSE e il loop hardware USB Bulk `0x83`.
pub struct LiveControl {
    /// `0` = Channel Hopping automatico `1..=13`; `1..=13` = canale fisso bloccato.
    pub target_channel: AtomicU8,
    pub running: AtomicBool,
    pub status_json: Mutex<String>,
}

impl LiveControl {
    pub fn new(initial_channel: u8, initial_status: String) -> Self {
        Self {
            target_channel: AtomicU8::new(initial_channel),
            running: AtomicBool::new(true),
            status_json: Mutex::new(initial_status),
        }
    }
}

/// Hub broadcast fan-out per client SSE (`SyncSender` limitati, rimozione automatica dei client chiusi).
pub struct SseHub {
    clients: Mutex<Vec<mpsc::SyncSender<String>>>,
}

impl SseHub {
    pub fn new() -> Self {
        Self {
            clients: Mutex::new(Vec::new()),
        }
    }

    pub fn subscribe(&self) -> mpsc::Receiver<String> {
        let (tx, rx) = mpsc::sync_channel(64);
        if let Ok(mut guard) = self.clients.lock() {
            guard.push(tx);
        }
        rx
    }

    pub fn broadcast(&self, event_name: &str, json_payload: &str) {
        let msg = format!("event: {event_name}\ndata: {json_payload}\n\n");
        if let Ok(mut guard) = self.clients.lock() {
            guard.retain(|tx| match tx.try_send(msg.clone()) {
                Ok(()) => true,
                // Se la coda è piena (browser lento) scartiamo il singolo evento senza uccidere il client;
                // rimuoviamo invece il client solo se ha chiuso il socket (`Disconnected`).
                Err(mpsc::TrySendError::Full(_)) => true,
                Err(mpsc::TrySendError::Disconnected(_)) => false,
            });
        }
    }
}

struct LiveApState {
    bssid: [u8; 6],
    ssid: String,
    channel: u8,
    rssi_dbm: i16,
    security: &'static str,
    beacon_count: u32,
}

fn json_escape(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', " ")
        .replace('\r', " ")
}

fn format_mac(mac: &[u8; 6]) -> String {
    format!(
        "{:02X}:{:02X}:{:02X}:{:02X}:{:02X}:{:02X}",
        mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]
    )
}

fn is_allowed_loopback_origin(origin: &str) -> bool {
    let trimmed = origin.trim();
    let Some(rest) = trimmed
        .strip_prefix("http://")
        .or_else(|| trimmed.strip_prefix("HTTP://"))
    else {
        return false;
    };

    if rest.is_empty()
        || rest
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || matches!(c, '@' | '/' | '?' | '#'))
    {
        return false;
    }

    let (host, port_opt) = match rest.split_once(':') {
        Some((h, p)) => (h, Some(p)),
        None => (rest, None),
    };

    if !(host.eq_ignore_ascii_case("localhost") || host == "127.0.0.1") {
        return false;
    }

    match port_opt {
        None => true,
        Some(p) => !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()) && p.parse::<u16>().map_or(false, |v| v >= 1),
    }
}

fn write_http_json(stream: &mut TcpStream, status: &str, body: &str, cors_origin: &str) {
    let resp = format!(
        "HTTP/1.1 {status}\r\n\
         Content-Type: application/json; charset=utf-8\r\n\
         Content-Length: {}\r\n\
         Access-Control-Allow-Origin: {cors_origin}\r\n\
         Vary: Origin\r\n\
         Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
         Access-Control-Allow-Headers: Content-Type\r\n\
         Cache-Control: no-cache\r\n\
         Connection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
}

fn handle_client(mut stream: TcpStream, control: Arc<LiveControl>, hub: Arc<SseHub>) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let mut reader = match stream.try_clone() {
        Ok(s) => BufReader::new(s),
        Err(_) => return,
    };

    const MAX_HTTP_LINE_BYTES: usize = 4096;
    const MAX_HTTP_HEADERS: usize = 64;

    let mut request_line = String::new();
    let req_bytes = reader.read_line(&mut request_line).unwrap_or(0);
    if req_bytes == 0 || req_bytes > MAX_HTTP_LINE_BYTES {
        return;
    }

    // Consuma gli header HTTP e legge eventuale `Origin:` per limitare il CORS al loopback
    let mut cors_origin = String::from("http://127.0.0.1:5187");
    for _ in 0..MAX_HTTP_HEADERS {
        let mut hdr = String::new();
        match reader.read_line(&mut hdr) {
            Ok(0) | Err(_) => break,
            Ok(n) if n > MAX_HTTP_LINE_BYTES => return,
            Ok(_) if hdr == "\r\n" || hdr == "\n" => break,
            Ok(_) => {
                if let Some((name, val)) = hdr.split_once(':') {
                    if name.trim().eq_ignore_ascii_case("origin") && is_allowed_loopback_origin(val) {
                        cors_origin = val.trim().to_string();
                    }
                }
            }
        }
    }

    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("/");

    if method == "OPTIONS" {
        let resp = format!(
            "HTTP/1.1 204 No Content\r\n\
             Access-Control-Allow-Origin: {cors_origin}\r\n\
             Vary: Origin\r\n\
             Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
             Access-Control-Allow-Headers: Content-Type\r\n\
             Connection: close\r\n\r\n"
        );
        let _ = stream.write_all(resp.as_bytes());
        let _ = stream.flush();
        return;
    }

    if target.starts_with("/events") {
        let headers = format!(
            "HTTP/1.1 200 OK\r\n\
             Content-Type: text/event-stream; charset=utf-8\r\n\
             Cache-Control: no-cache\r\n\
             Connection: keep-alive\r\n\
             Access-Control-Allow-Origin: {cors_origin}\r\n\
             Vary: Origin\r\n\r\n\
             : connected rtl8187-live\n\n"
        );
        if stream.write_all(headers.as_bytes()).is_err() || stream.flush().is_err() {
            return;
        }
        // Rimuoviamo il read timeout sulla connessione persistente SSE
        let _ = stream.set_read_timeout(None);

        let rx = hub.subscribe();
        // Invia subito l'ultimo stato disponibile al client appena connesso
        if let Ok(initial_status) = control.status_json.lock() {
            let init_evt = format!("event: stats\ndata: {}\n\n", *initial_status);
            if stream.write_all(init_evt.as_bytes()).is_err() || stream.flush().is_err() {
                return;
            }
        }

        while control.running.load(Ordering::Relaxed) {
            match rx.recv_timeout(Duration::from_secs(2)) {
                Ok(chunk) => {
                    if stream.write_all(chunk.as_bytes()).is_err() || stream.flush().is_err() {
                        break;
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    // Heartbeat commento SSE ogni 2s per rilevare disconnessioni e tenere vivo il socket
                    if stream.write_all(b": keepalive\n\n").is_err() || stream.flush().is_err() {
                        break;
                    }
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
        return;
    }

    if target.starts_with("/api/status") {
        let body = control
            .status_json
            .lock()
            .map(|s| s.clone())
            .unwrap_or_else(|_| "{\"connected\":false}".to_string());
        write_http_json(&mut stream, "200 OK", &body, &cors_origin);
        return;
    }

    if target.starts_with("/api/channel") {
        let query = target.split_once('?').map(|(_, q)| q).unwrap_or("");
        let mut parsed_target: Option<u8> = None;

        for pair in query.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                if k == "mode" && v == "hop" {
                    parsed_target = Some(0);
                } else if k == "ch" {
                    if let Ok(n) = v.parse::<u8>() {
                        if n == 0 || (1..=13).contains(&n) {
                            parsed_target = Some(n);
                        }
                    }
                }
            }
        }

        match parsed_target {
            Some(ch) => {
                control.target_channel.store(ch, Ordering::Relaxed);
                let mode_str = if ch == 0 { "hop" } else { "fixed" };
                let body = format!(
                    "{{\"ok\":true,\"mode\":\"{mode_str}\",\"targetChannel\":{ch}}}"
                );
                write_http_json(&mut stream, "200 OK", &body, &cors_origin);
            }
            None => {
                write_http_json(
                    &mut stream,
                    "400 Bad Request",
                    "{\"ok\":false,\"error\":\"Usa ?mode=hop oppure ?ch=1..13\"}",
                    &cors_origin,
                );
            }
        }
        return;
    }

    write_http_json(
        &mut stream,
        "404 Not Found",
        "{\"ok\":false,\"error\":\"Endpoint non trovato. Usa /events, /api/status o /api/channel\"}",
        &cors_origin,
    );
}

fn spawn_http_server(bind_addr: String, control: Arc<LiveControl>, hub: Arc<SseHub>) {
    thread::spawn(move || {
        let listener = match TcpListener::bind(&bind_addr) {
            Ok(l) => l,
            Err(e) => {
                eprintln!("[Modulo 6] Errore bind HTTP {bind_addr}: {e}");
                control.running.store(false, Ordering::Relaxed);
                return;
            }
        };
        let _ = listener.set_nonblocking(true);

        while control.running.load(Ordering::Relaxed) {
            match listener.accept() {
                Ok((stream, _addr)) => {
                    let c = Arc::clone(&control);
                    let h = Arc::clone(&hub);
                    thread::spawn(move || handle_client(stream, c, h));
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(20));
                }
                Err(_) => break,
            }
        }
    });
}

fn build_stats_json(
    hw_rev: HwRev,
    mode: &str,
    active_channel: u8,
    total_frames: u64,
    fps: f32,
    mgmt: u64,
    ctrl: u64,
    data: u64,
    crc_err: u64,
    channel_counts: &[u64; 13],
    ap_map: &BTreeMap<[u8; 6], LiveApState>,
    uptime_sec: u64,
) -> String {
    let counts_json: Vec<String> = channel_counts.iter().map(|c| c.to_string()).collect();

    let mut aps: Vec<&LiveApState> = ap_map.values().collect();
    aps.sort_by(|a, b| b.rssi_dbm.cmp(&a.rssi_dbm).then(b.beacon_count.cmp(&a.beacon_count)));

    let aps_json: Vec<String> = aps
        .into_iter()
        .take(20)
        .map(|ap| {
            format!(
                "{{\"bssid\":\"{}\",\"ssid\":\"{}\",\"channel\":{},\"rssiDbm\":{},\"security\":\"{}\",\"beaconCount\":{}}}",
                format_mac(&ap.bssid),
                json_escape(&ap.ssid),
                ap.channel,
                ap.rssi_dbm,
                json_escape(ap.security),
                ap.beacon_count
            )
        })
        .collect();

    format!(
        "{{\"connected\":true,\"hwRev\":\"{}\",\"mode\":\"{}\",\"activeChannel\":{},\"freqMhz\":{},\"totalFrames\":{},\"fps\":{:.1},\"mgmt\":{},\"ctrl\":{},\"data\":{},\"crcErr\":{},\"channelCounts\":[{}],\"accessPoints\":[{}],\"uptimeSec\":{}}}",
        hw_rev.as_str(),
        mode,
        active_channel,
        channel_to_freq_mhz(active_channel),
        total_frames,
        fps,
        mgmt,
        ctrl,
        data,
        crc_err,
        counts_json.join(","),
        aps_json.join(","),
        uptime_sec
    )
}

/// Avvia il server live HTTP/SSE su `127.0.0.1:{port}` e trasmette in tempo reale i pacchetti
/// catturati dall'endpoint Bulk `0x83 IN` della NETGEAR WG111v3.
#[allow(clippy::too_many_arguments)]
pub fn run_live_server<T: UsbContext>(
    handle: &DeviceHandle<T>,
    asic_rev: u8,
    hw_rev: HwRev,
    txpwr_base_raw: u16,
    channels_cal: &[ChannelTxPower],
    port: u16,
    initial_channel: u8,
    dwell_ms: u64,
) -> rusb::Result<()> {
    let start_ch = if (1..=13).contains(&initial_channel) {
        initial_channel
    } else {
        1
    };
    let initial_mode = if initial_channel == 0 { "hop" } else { "fixed" };
    let initial_counts = [0u64; 13];
    let empty_aps = BTreeMap::new();
    let initial_json = build_stats_json(
        hw_rev,
        initial_mode,
        start_ch,
        0,
        0.0,
        0,
        0,
        0,
        0,
        &initial_counts,
        &empty_aps,
        0,
    );

    let control = Arc::new(LiveControl::new(initial_channel, initial_json));
    let hub = Arc::new(SseHub::new());
    let bind_addr = format!("127.0.0.1:{port}");
    spawn_http_server(bind_addr.clone(), Arc::clone(&control), Arc::clone(&hub));

    println!("\n=== [Modulo 6] Server Live SSE + Controllo Radio Real-Time ===");
    println!("Stream SSE       : http://{bind_addr}/events");
    println!("Stato JSON       : http://{bind_addr}/api/status");
    println!("Sintonia Live RF : http://{bind_addr}/api/channel?ch=6  (oppure ?mode=hop)");
    println!("Modalità iniziale: {initial_mode} (dwell {dwell_ms} ms) — premi Ctrl+C per terminare.\n");

    let mut active_channel = start_ch;
    let _ = set_channel(
        handle,
        asic_rev,
        hw_rev,
        txpwr_base_raw,
        channels_cal,
        active_channel,
    )?;

    let mut buf = [0u8; RTL8187_MAX_RX];
    let start_time = Instant::now();
    let mut last_hop = Instant::now();
    let mut last_stats_emit = Instant::now();
    let mut frames_in_window: u64 = 0;

    let mut total_frames: u64 = 0;
    let mut mgmt: u64 = 0;
    let mut ctrl: u64 = 0;
    let mut data: u64 = 0;
    let mut crc_err: u64 = 0;
    let mut channel_counts = [0u64; 13];
    let mut ap_map: BTreeMap<[u8; 6], LiveApState> = BTreeMap::new();

    while control.running.load(Ordering::Relaxed) {
        let req_target = control.target_channel.load(Ordering::Relaxed);
        let desired_channel = if req_target == 0 {
            if last_hop.elapsed() >= Duration::from_millis(dwell_ms) {
                last_hop = Instant::now();
                if active_channel >= 13 {
                    1
                } else {
                    active_channel + 1
                }
            } else {
                active_channel
            }
        } else {
            req_target.clamp(1, 13)
        };

        if desired_channel != active_channel {
            active_channel = desired_channel;
            set_channel(
                handle,
                asic_rev,
                hw_rev,
                txpwr_base_raw,
                channels_cal,
                active_channel,
            )?;
        }

        match handle.read_bulk(EP_BULK_RX, &mut buf, Duration::from_millis(80)) {
            Ok(n) => {
                let raw = &buf[..n];
                if let Some(hdr) = parse_rx_hdr(raw) {
                    if hdr.crc32_err {
                        crc_err += 1;
                    }
                    if hdr.frame_len >= 10 && hdr.frame_len + RTL8187B_RX_HDR_LEN <= n {
                        let frame = &raw[..hdr.frame_len];
                        if let Some(parsed) = parse_80211_frame(frame) {
                            total_frames += 1;
                            frames_in_window += 1;
                            channel_counts[(active_channel as usize) - 1] += 1;

                            match parsed.frame_type {
                                0 => mgmt += 1,
                                1 => ctrl += 1,
                                2 => data += 1,
                                _ => {}
                            }

                            if parsed.frame_type == 0 && (parsed.subtype == 8 || parsed.subtype == 5)
                            {
                                if let Some(bssid) = parsed.addr3 {
                                    let ssid_text = parsed
                                        .ssid
                                        .as_deref()
                                        .filter(|s| !s.is_empty())
                                        .unwrap_or("<Hidden>");
                                    let real_ch = parsed.ds_channel.unwrap_or(active_channel);
                                    let sec = parsed.security.unwrap_or("Open");

                                    let entry = ap_map.entry(bssid).or_insert_with(|| LiveApState {
                                        bssid,
                                        ssid: ssid_text.to_string(),
                                        channel: real_ch,
                                        rssi_dbm: hdr.signal_dbm,
                                        security: sec,
                                        beacon_count: 0,
                                    });
                                    entry.beacon_count += 1;
                                    if entry.ssid == "<Hidden>" && ssid_text != "<Hidden>" {
                                        entry.ssid = ssid_text.to_string();
                                    }
                                    entry.rssi_dbm = hdr.signal_dbm;
                                    if parsed.ds_channel.is_some() {
                                        entry.channel = real_ch;
                                    }
                                }
                            }

                            let addr1 = parsed
                                .addr1
                                .map(|m| format!("\"{}\"", format_mac(&m)))
                                .unwrap_or_else(|| "null".to_string());
                            let addr2 = parsed
                                .addr2
                                .map(|m| format!("\"{}\"", format_mac(&m)))
                                .unwrap_or_else(|| "null".to_string());
                            let addr3 = parsed
                                .addr3
                                .map(|m| format!("\"{}\"", format_mac(&m)))
                                .unwrap_or_else(|| "null".to_string());
                            let ssid_json = parsed
                                .ssid
                                .as_ref()
                                .map(|x| format!("\"{}\"", json_escape(x)))
                                .unwrap_or_else(|| "null".to_string());
                            let sec_json = parsed
                                .security
                                .map(|x| format!("\"{}\"", json_escape(x)))
                                .unwrap_or_else(|| "null".to_string());

                            let frame_json = format!(
                                "{{\"channel\":{},\"freqMhz\":{},\"typeName\":\"{}\",\"subtypeName\":\"{}\",\"signalDbm\":{},\"rateMbps\":{:.1},\"addr1\":{},\"addr2\":{},\"addr3\":{},\"ssid\":{},\"security\":{},\"frameLen\":{},\"macTimeUs\":{}}}",
                                active_channel,
                                channel_to_freq_mhz(active_channel),
                                parsed.type_name,
                                json_escape(parsed.subtype_name),
                                hdr.signal_dbm,
                                (hdr.rate_mbps_x10 as f32) / 10.0,
                                addr1,
                                addr2,
                                addr3,
                                ssid_json,
                                sec_json,
                                hdr.frame_len,
                                hdr.mac_time
                            );
                            hub.broadcast("frame", &frame_json);
                        }
                    }
                }
            }
            Err(rusb::Error::Timeout) => {}
            Err(e) => return Err(e),
        }

        let elapsed = last_stats_emit.elapsed();
        if elapsed >= Duration::from_millis(400) {
            let fps = (frames_in_window as f32) / elapsed.as_secs_f32().max(0.001);
            frames_in_window = 0;
            last_stats_emit = Instant::now();

            let mode_str = if req_target == 0 { "hop" } else { "fixed" };
            let stats_json = build_stats_json(
                hw_rev,
                mode_str,
                active_channel,
                total_frames,
                fps,
                mgmt,
                ctrl,
                data,
                crc_err,
                &channel_counts,
                &ap_map,
                start_time.elapsed().as_secs(),
            );
            if let Ok(mut guard) = control.status_json.lock() {
                *guard = stats_json.clone();
            }
            hub.broadcast("stats", &stats_json);
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{is_allowed_loopback_origin, json_escape};

    #[test]
    fn loopback_origin_validation_blocks_spoofing() {
        assert!(is_allowed_loopback_origin("http://127.0.0.1:5187"));
        assert!(is_allowed_loopback_origin("http://localhost:5187"));
        assert!(is_allowed_loopback_origin("http://127.0.0.1"));
        assert!(is_allowed_loopback_origin("http://localhost"));

        assert!(!is_allowed_loopback_origin("http://localhost:80@evil.com"));
        assert!(!is_allowed_loopback_origin("http://127.0.0.1:5187.evil.com"));
        assert!(!is_allowed_loopback_origin("http://evil.com"));
        assert!(!is_allowed_loopback_origin("https://127.0.0.1:5187"));
        assert!(!is_allowed_loopback_origin("http://127.0.0.1:99999"));
        assert!(!is_allowed_loopback_origin("http://127.0.0.1:0"));
        assert!(!is_allowed_loopback_origin("http://127.0.0.1:5187\r\nX-Inject: 1"));
    }

    #[test]
    fn json_escape_sanitizes_control_and_quotes() {
        assert_eq!(
            json_escape("Lab\"WiFi\\1\nline2\r"),
            "Lab\\\"WiFi\\\\1 line2 "
        );
    }
}
