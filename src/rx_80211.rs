#![allow(dead_code)]

//! Modulo 4 — Streaming Bulk RX (`0x83 IN`), Descrittore `rtl8187b_rx_hdr` e Parser 802.11.
//!
//! Porting user-space e zero-copy di:
//! - `rtl8187_init_urbs` & `rtl8187_rx_cb` (`drivers/net/wireless/realtek/rtl818x/rtl8187/dev.c`)
//! - `struct rtl8187b_rx_hdr` (`rtl8187.h` L53-63)
//! - Decodifica del Frame Control IEEE 802.11 (Std 802.11 §9.2) e degli Information Elements TLV
//!   (SSID, DS Parameter Set, RSN/WPA2, Vendor WPA).
//!
//! Struttura di un trasferimento Bulk IN ricevuto su endpoint `0x83`:
//! `[ Frame IEEE 802.11 (frame_len byte, incl. FCS 4 B) | padding eventuale | rtl8187b_rx_hdr (20 B) ]`
//! Il descrittore hardware a 20 byte si trova sempre negli **ultimi 20 byte** del trasferimento USB.

use crate::eeprom::ChannelTxPower;
use crate::rf_rtl8225::{channel_to_freq_mhz, set_channel};
use crate::rtl8187b::HwRev;
use rusb::{DeviceHandle, UsbContext};
use std::collections::{BTreeMap, HashSet};
use std::time::{Duration, Instant};

/// Endpoint Bulk IN dell'RTL8187B dedicato alla ricezione pacchetti (`rtl8187_init_urbs`: pipe 3 IN).
pub const EP_BULK_RX: u8 = 0x83;

/// Dimensione massima del buffer USB di ricezione (`RTL8187_MAX_RX` in `rtl8187.h`).
pub const RTL8187_MAX_RX: usize = 0x9C4; // 2500 byte

/// Lunghezza fissa del trailer hardware accodato dall'RTL8187B (`sizeof(struct rtl8187b_rx_hdr)`).
pub const RTL8187B_RX_HDR_LEN: usize = 20;

/// Bit di stato dentro il campo `flags` (u32 LE) del trailer `rtl8187b_rx_hdr` (`rtl818x.h`).
pub const RTL818X_RX_DESC_FLAG_ICV_ERR: u32 = 1 << 12;
pub const RTL818X_RX_DESC_FLAG_CRC32_ERR: u32 = 1 << 13;
pub const RTL818X_RX_DESC_FLAG_SPLCP: u32 = 1 << 25;

/// Tabella dei 12 data rate 802.11b/g in decimi di Mbps (`dev.c` L84-97: `10 = 1.0 Mbps`, `540 = 54.0 Mbps`).
pub const RTL818X_RATES_MBPS_X10: [u16; 12] =
    [10, 20, 55, 110, 60, 90, 120, 180, 240, 360, 480, 540];

/// Descrittore hardware `rtl8187b_rx_hdr` estratto dagli ultimi 20 byte di ogni transfer USB RX.
#[derive(Debug, Clone)]
pub struct Rtl8187bRxHdr {
    pub flags: u32,
    pub frame_len: usize,
    pub rate_idx: u8,
    pub rate_mbps_x10: u16,
    pub crc32_err: bool,
    pub icv_err: bool,
    pub short_preamble: bool,
    pub mac_time: u64,
    pub sq: u8,
    pub rssi_raw: u8,
    pub antenna: u8,
    pub agc: u8,
    pub signal_dbm: i16,
    pub flags2: u8,
    pub snr_long2end: u16,
    pub pwdb_g12: i8,
    pub fot: u8,
}

/// Campi MAC IEEE 802.11 e Information Elements decodificati dal frame ricevuto.
#[derive(Debug, Clone)]
pub struct ParsedFrame80211 {
    pub frame_control: u16,
    pub frame_type: u8,
    pub type_name: &'static str,
    pub subtype: u8,
    pub subtype_name: &'static str,
    pub to_ds: bool,
    pub from_ds: bool,
    pub retry: bool,
    pub protected: bool,
    pub duration_id: u16,
    pub addr1: Option<[u8; 6]>,
    pub addr2: Option<[u8; 6]>,
    pub addr3: Option<[u8; 6]>,
    pub seq_num: Option<u16>,
    pub frag_num: Option<u8>,
    pub ssid: Option<String>,
    pub ds_channel: Option<u8>,
    pub security: Option<&'static str>,
}

/// Riepilogo di un Access Point rilevato via Beacon o Probe Response.
#[derive(Debug, Clone)]
pub struct AccessPointSummary {
    pub bssid: [u8; 6],
    pub ssid: String,
    pub channel: u8,
    pub rssi_dbm: i16,
    pub rate_mbps_x10: u16,
    pub security: &'static str,
    pub beacon_count: u32,
}

/// Campione completo di un singolo frame catturato (utile per dissezione byte-level e snapshot UI).
#[derive(Debug, Clone)]
pub struct CapturedFrameSample {
    pub capture_channel: u8,
    pub freq_mhz: u16,
    pub hdr: Rtl8187bRxHdr,
    pub parsed: ParsedFrame80211,
    pub frame_hex: String,
    pub trailer_hex: String,
}

/// Statistiche aggregate per ciascun canale esplorato nello scan.
#[derive(Debug, Clone)]
pub struct ChannelCaptureStats {
    pub channel: u8,
    pub freq_mhz: u16,
    pub frames: u32,
    pub mgmt: u32,
    pub ctrl: u32,
    pub data: u32,
    pub crc_err: u32,
}

/// Report complessivo della sessione di cattura live su Endpoint `0x83`.
#[derive(Debug, Clone)]
pub struct Mod4CaptureReport {
    pub dwell_ms_per_channel: u64,
    pub scan_channels: Vec<ChannelCaptureStats>,
    pub total_transfers: u32,
    pub total_frames: u32,
    pub mgmt_count: u32,
    pub ctrl_count: u32,
    pub data_count: u32,
    pub crc_err_count: u32,
    pub access_points: Vec<AccessPointSummary>,
    pub samples: Vec<CapturedFrameSample>,
}

/// Decodifica gli ultimi 20 byte del trasferimento USB in `Rtl8187bRxHdr`.
pub fn parse_rx_hdr(raw: &[u8]) -> Option<Rtl8187bRxHdr> {
    if raw.len() < RTL8187B_RX_HDR_LEN {
        return None;
    }
    let t = &raw[raw.len() - RTL8187B_RX_HDR_LEN..];

    let flags = u32::from_le_bytes([t[0], t[1], t[2], t[3]]);
    let frame_len = (flags & 0x0FFF) as usize;
    let rate_idx = ((flags >> 20) & 0x0F) as u8;
    let rate_mbps_x10 = RTL818X_RATES_MBPS_X10
        .get(rate_idx as usize)
        .copied()
        .unwrap_or(10);

    let mac_time = u64::from_le_bytes([t[4], t[5], t[6], t[7], t[8], t[9], t[10], t[11]]);
    let sq = t[12];
    let rssi_raw = t[13];
    let antenna = (rssi_raw >> 7) & 1;
    let agc = t[14];
    // Formula empirica usata in `rtl8187/dev.c` L379: `signal = 14 - hdr->agc / 2`
    let signal_dbm = 14 - (agc as i16) / 2;
    let flags2 = t[15];
    let snr_long2end = u16::from_le_bytes([t[16], t[17]]);
    let pwdb_g12 = t[18] as i8;
    let fot = t[19];

    Some(Rtl8187bRxHdr {
        flags,
        frame_len,
        rate_idx,
        rate_mbps_x10,
        crc32_err: (flags & RTL818X_RX_DESC_FLAG_CRC32_ERR) != 0,
        icv_err: (flags & RTL818X_RX_DESC_FLAG_ICV_ERR) != 0,
        short_preamble: (flags & RTL818X_RX_DESC_FLAG_SPLCP) != 0,
        mac_time,
        sq,
        rssi_raw,
        antenna,
        agc,
        signal_dbm,
        flags2,
        snr_long2end,
        pwdb_g12,
        fot,
    })
}

fn subtype_label(frame_type: u8, subtype: u8) -> &'static str {
    match (frame_type, subtype) {
        (0, 0) => "Association Request",
        (0, 1) => "Association Response",
        (0, 4) => "Probe Request",
        (0, 5) => "Probe Response",
        (0, 8) => "Beacon",
        (0, 10) => "Disassociation",
        (0, 11) => "Authentication",
        (0, 12) => "Deauthentication",
        (0, 13) => "Action",
        (0, _) => "Mgmt (Other)",
        (1, 8) => "Block Ack Request",
        (1, 9) => "Block Ack",
        (1, 10) => "PS-Poll",
        (1, 11) => "RTS",
        (1, 12) => "CTS",
        (1, 13) => "ACK",
        (1, 14) => "CF-End",
        (1, _) => "Control (Other)",
        (2, 0) => "Data",
        (2, 4) => "Null Data",
        (2, 8) => "QoS Data",
        (2, 12) => "QoS Null",
        (2, _) => "Data (Other)",
        _ => "Extension",
    }
}

fn read_mac_at(buf: &[u8], offset: usize) -> Option<[u8; 6]> {
    if buf.len() < offset + 6 {
        return None;
    }
    Some([
        buf[offset],
        buf[offset + 1],
        buf[offset + 2],
        buf[offset + 3],
        buf[offset + 4],
        buf[offset + 5],
    ])
}

/// Parsifica l'header MAC IEEE 802.11 e gli Information Elements (TLV) senza allocazioni intermedie.
pub fn parse_80211_frame(frame: &[u8]) -> Option<ParsedFrame80211> {
    if frame.len() < 10 {
        return None;
    }

    let frame_control = u16::from_le_bytes([frame[0], frame[1]]);
    let frame_type = ((frame_control >> 2) & 0x03) as u8;
    let subtype = ((frame_control >> 4) & 0x0F) as u8;
    let to_ds = ((frame_control >> 8) & 1) != 0;
    let from_ds = ((frame_control >> 9) & 1) != 0;
    let retry = ((frame_control >> 11) & 1) != 0;
    let protected = ((frame_control >> 14) & 1) != 0;

    let type_name = match frame_type {
        0 => "Management",
        1 => "Control",
        2 => "Data",
        _ => "Extension",
    };
    let subtype_name = subtype_label(frame_type, subtype);
    let duration_id = u16::from_le_bytes([frame[2], frame[3]]);

    let addr1 = read_mac_at(frame, 4);
    let addr2 = read_mac_at(frame, 10);
    let addr3 = read_mac_at(frame, 16);

    let (seq_num, frag_num) = if frame.len() >= 24 && frame_type != 1 {
        let seq_ctrl = u16::from_le_bytes([frame[22], frame[23]]);
        (Some(seq_ctrl >> 4), Some((seq_ctrl & 0x0F) as u8))
    } else {
        (None, None)
    };

    let mut ssid = None;
    let mut ds_channel = None;
    let mut security = None;

    // Esclude i 4 byte finali di FCS prima di scorrere gli Information Elements TLV
    let body_end = frame.len().saturating_sub(4);

    if frame_type == 0 && (subtype == 8 || subtype == 5) && body_end >= 36 {
        let capability = u16::from_le_bytes([frame[34], frame[35]]);
        let mut has_rsn = false;
        let mut has_wpa = false;

        let mut pos = 36;
        while pos + 2 <= body_end {
            let tag = frame[pos];
            let len = frame[pos + 1] as usize;
            pos += 2;
            if pos + len > body_end {
                break;
            }
            let val = &frame[pos..pos + len];
            match tag {
                0 => {
                    let s = String::from_utf8_lossy(val)
                        .trim_matches('\0')
                        .to_string();
                    ssid = Some(s);
                }
                3 if len == 1 => {
                    ds_channel = Some(val[0]);
                }
                48 => {
                    has_rsn = true;
                }
                221 if len >= 4 && val[0..4] == [0x00, 0x50, 0xF2, 0x01] => {
                    has_wpa = true;
                }
                _ => {}
            }
            pos += len;
        }

        security = Some(if has_rsn && has_wpa {
            "WPA/WPA2"
        } else if has_rsn {
            "WPA2/RSN"
        } else if has_wpa {
            "WPA"
        } else if (capability & 0x0010) != 0 {
            "WEP/Protected"
        } else {
            "Open"
        });
    } else if frame_type == 0 && subtype == 4 && body_end >= 24 {
        // Probe Request: IEs subito dopo i 24 byte di MAC header
        let mut pos = 24;
        while pos + 2 <= body_end {
            let tag = frame[pos];
            let len = frame[pos + 1] as usize;
            pos += 2;
            if pos + len > body_end {
                break;
            }
            if tag == 0 {
                let s = String::from_utf8_lossy(&frame[pos..pos + len])
                    .trim_matches('\0')
                    .to_string();
                ssid = Some(s);
            } else if tag == 3 && len == 1 {
                ds_channel = Some(frame[pos]);
            }
            pos += len;
        }
    }

    Some(ParsedFrame80211 {
        frame_control,
        frame_type,
        type_name,
        subtype,
        subtype_name,
        to_ds,
        from_ds,
        retry,
        protected,
        duration_id,
        addr1,
        addr2,
        addr3,
        seq_num,
        frag_num,
        ssid,
        ds_channel,
        security,
    })
}

fn to_hex_string(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 3);
    for (i, b) in bytes.iter().enumerate() {
        if i > 0 {
            out.push(' ');
        }
        use std::fmt::Write;
        let _ = write!(&mut out, "{:02X}", b);
    }
    out
}

/// Esegue una cattura passiva live sull'endpoint Bulk `0x83 IN` scorrendo i canali indicati.
#[allow(clippy::too_many_arguments)]
pub fn capture_live_80211<T: UsbContext>(
    handle: &DeviceHandle<T>,
    asic_rev: u8,
    hw_rev: HwRev,
    txpwr_base_raw: u16,
    channels_cal: &[ChannelTxPower],
    scan_channels: &[u8],
    dwell_ms: u64,
) -> rusb::Result<Mod4CaptureReport> {
    let mut buf = [0u8; RTL8187_MAX_RX];
    let mut channel_stats = Vec::with_capacity(scan_channels.len());
    let mut total_transfers: u32 = 0;
    let mut total_frames: u32 = 0;
    let mut mgmt_count: u32 = 0;
    let mut ctrl_count: u32 = 0;
    let mut data_count: u32 = 0;
    let mut crc_err_count: u32 = 0;

    let mut ap_map: BTreeMap<[u8; 6], AccessPointSummary> = BTreeMap::new();
    let mut samples: Vec<CapturedFrameSample> = Vec::new();
    let mut seen_beacon_bssids: HashSet<[u8; 6]> = HashSet::new();
    let mut ctrl_samples = 0usize;
    let mut data_samples = 0usize;
    let mut probe_samples = 0usize;

    for &ch in scan_channels {
        let tune = set_channel(handle, asic_rev, hw_rev, txpwr_base_raw, channels_cal, ch)?;
        let mut stats = ChannelCaptureStats {
            channel: ch,
            freq_mhz: tune.freq_mhz,
            frames: 0,
            mgmt: 0,
            ctrl: 0,
            data: 0,
            crc_err: 0,
        };

        let start = Instant::now();
        while start.elapsed() < Duration::from_millis(dwell_ms) {
            match handle.read_bulk(EP_BULK_RX, &mut buf, Duration::from_millis(120)) {
                Ok(n) => {
                    total_transfers += 1;
                    let raw = &buf[..n];
                    let Some(hdr) = parse_rx_hdr(raw) else {
                        continue;
                    };

                    if hdr.crc32_err {
                        crc_err_count += 1;
                        stats.crc_err += 1;
                    }

                    // Verifica sicurezza bounds prima di tagliare il frame payload
                    if hdr.frame_len < 10 || hdr.frame_len + RTL8187B_RX_HDR_LEN > n {
                        continue;
                    }

                    let frame_bytes = &raw[..hdr.frame_len];
                    let Some(parsed) = parse_80211_frame(frame_bytes) else {
                        continue;
                    };

                    total_frames += 1;
                    stats.frames += 1;
                    match parsed.frame_type {
                        0 => {
                            mgmt_count += 1;
                            stats.mgmt += 1;
                        }
                        1 => {
                            ctrl_count += 1;
                            stats.ctrl += 1;
                        }
                        2 => {
                            data_count += 1;
                            stats.data += 1;
                        }
                        _ => {}
                    }

                    // Aggiorna tabella Access Point su Beacon (subtype 8) e Probe Response (subtype 5)
                    if parsed.frame_type == 0 && (parsed.subtype == 8 || parsed.subtype == 5) {
                        if let Some(bssid) = parsed.addr3 {
                            let ssid_text = parsed
                                .ssid
                                .as_deref()
                                .filter(|s| !s.is_empty())
                                .unwrap_or("<Hidden>");
                            let real_ch = parsed.ds_channel.unwrap_or(ch);
                            let sec = parsed.security.unwrap_or("Open");

                            let entry = ap_map.entry(bssid).or_insert_with(|| AccessPointSummary {
                                bssid,
                                ssid: ssid_text.to_string(),
                                channel: real_ch,
                                rssi_dbm: hdr.signal_dbm,
                                rate_mbps_x10: hdr.rate_mbps_x10,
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

                    // Seleziona fino a 16 campioni diversificati per lo snapshot UI
                    if samples.len() < 16 {
                        let keep = match parsed.frame_type {
                            0 if parsed.subtype == 8 || parsed.subtype == 5 => {
                                if let Some(bssid) = parsed.addr3 {
                                    seen_beacon_bssids.insert(bssid)
                                } else {
                                    false
                                }
                            }
                            0 if parsed.subtype == 4 && probe_samples < 2 => {
                                probe_samples += 1;
                                true
                            }
                            1 if ctrl_samples < 3 => {
                                ctrl_samples += 1;
                                true
                            }
                            2 if data_samples < 3 => {
                                data_samples += 1;
                                true
                            }
                            _ => false,
                        };

                        if keep {
                            let preview_len = frame_bytes.len().min(96);
                            let trailer_slice = &raw[n - RTL8187B_RX_HDR_LEN..n];
                            samples.push(CapturedFrameSample {
                                capture_channel: ch,
                                freq_mhz: channel_to_freq_mhz(ch),
                                hdr,
                                parsed,
                                frame_hex: to_hex_string(&frame_bytes[..preview_len]),
                                trailer_hex: to_hex_string(trailer_slice),
                            });
                        }
                    }
                }
                Err(rusb::Error::Timeout) => continue,
                Err(e) => return Err(e),
            }
        }

        channel_stats.push(stats);
    }

    let mut access_points: Vec<AccessPointSummary> = ap_map.into_values().collect();
    access_points.sort_by(|a, b| b.rssi_dbm.cmp(&a.rssi_dbm).then(b.beacon_count.cmp(&a.beacon_count)));

    Ok(Mod4CaptureReport {
        dwell_ms_per_channel: dwell_ms,
        scan_channels: channel_stats,
        total_transfers,
        total_frames,
        mgmt_count,
        ctrl_count,
        data_count,
        crc_err_count,
        access_points,
        samples,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_rx_hdr_decodes_len_rate_rssi_and_tsft() {
        assert!(parse_rx_hdr(&[0u8; 19]).is_none());

        let mut buf = vec![0xAAu8; 64];
        let trailer_start = buf.len() - RTL8187B_RX_HDR_LEN;
        let flags: u32 = 44 | (4 << 20) | RTL818X_RX_DESC_FLAG_SPLCP; // len=44, rate=6Mbps, shortpre
        buf[trailer_start..trailer_start + 4].copy_from_slice(&flags.to_le_bytes());
        buf[trailer_start + 4..trailer_start + 12].copy_from_slice(&987_654u64.to_le_bytes());
        buf[trailer_start + 13] = 0x80; // antenna 1
        buf[trailer_start + 14] = 80; // signal_dbm = 14 - 80/2 = -26

        let hdr = parse_rx_hdr(&buf).expect("trailer valido");
        assert_eq!(hdr.frame_len, 44);
        assert_eq!(hdr.rate_idx, 4);
        assert_eq!(hdr.rate_mbps_x10, 60);
        assert_eq!(hdr.mac_time, 987_654);
        assert_eq!(hdr.antenna, 1);
        assert_eq!(hdr.signal_dbm, -26);
        assert!(hdr.short_preamble);
        assert!(!hdr.crc32_err);
    }

    #[test]
    fn parse_80211_beacon_and_control_ack() {
        // Beacon minimo: 24 B header + 12 B fixed params + Tag0 SSID + Tag3 DS + Tag48 RSN + 4 B FCS
        let mut beacon = vec![0u8; 36];
        beacon[0..2].copy_from_slice(&0x0080u16.to_le_bytes()); // Type 0 Subtype 8 (Beacon)
        beacon[4..10].copy_from_slice(&[0xFF; 6]);
        beacon[10..16].copy_from_slice(&[0x02, 0xAA, 0xBB, 0xCC, 0xDD, 0x01]);
        beacon[16..22].copy_from_slice(&[0x02, 0xAA, 0xBB, 0xCC, 0xDD, 0x01]);
        beacon[34..36].copy_from_slice(&0x0011u16.to_le_bytes()); // ESS + Privacy
        beacon.extend_from_slice(&[0, 7, b'T', b'e', b's', b't', b'L', b'a', b'b']); // Tag 0
        beacon.extend_from_slice(&[3, 1, 6]); // Tag 3 Ch 6
        beacon.extend_from_slice(&[48, 2, 1, 0]); // Tag 48 RSN
        beacon.extend_from_slice(&[0xDE, 0xAD, 0xBE, 0xEF]); // 4 B FCS esclusi

        let parsed = parse_80211_frame(&beacon).expect("beacon valido");
        assert_eq!(parsed.frame_type, 0);
        assert_eq!(parsed.subtype_name, "Beacon");
        assert_eq!(parsed.ssid.as_deref(), Some("TestLab"));
        assert_eq!(parsed.ds_channel, Some(6));
        assert_eq!(parsed.security, Some("WPA2/RSN"));

        // Control ACK: 10 B + 4 B FCS
        let mut ack = vec![0u8; 14];
        ack[0..2].copy_from_slice(&0x00D4u16.to_le_bytes()); // Type 1 Subtype 13 (ACK)
        let parsed_ack = parse_80211_frame(&ack).expect("ack valido");
        assert_eq!(parsed_ack.frame_type, 1);
        assert_eq!(parsed_ack.subtype_name, "ACK");
        assert!(parsed_ack.seq_num.is_none());
    }
}
