//! Driver user-space didattico per NETGEAR WG111v3 (Realtek RTL8187B)
//!
//! Esegue in sequenza:
//! - Modulo 1: Enumerazione USB, ispezione dei 9 endpoint, lettura registri CSR `IDR0..IDR5`.
//! - Modulo 2: Rilevamento `93C46`/`93C56` via `RCR` (`0xFF44`), lettura bit-bang Microwire
//!             di tutte le 64 word della EEPROM (`0xFF50`), decodifica campi.
//! - Modulo 3: Inizializzazione MAC RTL8187B + Radio RTL8225z2, attivazione Monitor Mode (`0xFF44`),
//!             sweep canali 2,4 GHz (PLL `0x07`), verifica avanzamento TSF.
//! - Modulo 4: Streaming Bulk IN (`0x83`), decodifica `rtl8187b_rx_hdr` (20 B), parser 802.11
//!             (Beacon, Probe, Control, Data).
//! - Modulo 5: Incapsulamento Radiotap (`DLT_IEEE802_11_RADIO = 127`), scrittura `.pcap` standard,
//!             channel hopping 1–13 ed export JSON completo per la web app `academy/`.
//! - Modulo 6: Streaming live HTTP/SSE (`--live`) con sintonia radio dinamica dal browser.

mod eeprom;
mod live_server;
mod pcap_radiotap;
mod rf_rtl8225;
mod rtl8187b;
mod rx_80211;
mod usb_io;

use eeprom::{decode_eeprom, DecodedEeprom, Eeprom93cx6};
use live_server::run_live_server;
use pcap_radiotap::{capture_pcap_channel_hop, sniff_to_pcap, Mod5PcapReport};
use rf_rtl8225::{set_channel, ChannelTuneResult};
use rtl8187b::{
    detect_revisions, enable_monitor_mode, read_tsft_u64, rtl8187b_init_hw, rtl8187b_stop, HwRev,
};
use rx_80211::{capture_live_80211, Mod4CaptureReport};
use rusb::{Context, Direction, TransferType, UsbContext};
use std::fs;
use std::path::Path;
use std::thread;
use std::time::{Duration, Instant};
use usb_io::{read_reg_u8, CSR_CMD, CSR_MAC_BASE, CSR_MSR, PID_WG111V3, USB_TIMEOUT, VID_NETGEAR};

#[derive(Debug, Clone)]
struct EndpointInfo {
    address: u8,
    direction: &'static str,
    transfer_type: &'static str,
    max_packet_size: u16,
}

fn inspect_endpoints<T: UsbContext>(device: &rusb::Device<T>) -> rusb::Result<Vec<EndpointInfo>> {
    let config = device.active_config_descriptor()?;
    println!(
        "Configurazione attiva: #{} (bMaxPower raw={} -> {} mA effettivi, interfacce={})",
        config.number(),
        config.max_power(),
        config.max_power(),
        config.num_interfaces()
    );

    let mut list = Vec::new();
    for interface in config.interfaces() {
        for desc in interface.descriptors() {
            println!(
                "  Interfaccia {} (alt {}), classe=0x{:02X}, sottoclasse=0x{:02X}, protocollo=0x{:02X}, endpoints={}",
                desc.interface_number(),
                desc.setting_number(),
                desc.class_code(),
                desc.sub_class_code(),
                desc.protocol_code(),
                desc.num_endpoints()
            );

            for ep in desc.endpoint_descriptors() {
                let dir = match ep.direction() {
                    Direction::In => "IN",
                    Direction::Out => "OUT",
                };
                let kind = match ep.transfer_type() {
                    TransferType::Control => "Control",
                    TransferType::Isochronous => "Isochronous",
                    TransferType::Bulk => "Bulk",
                    TransferType::Interrupt => "Interrupt",
                };
                println!(
                    "    - Endpoint 0x{:02X} | {:3} | {:11} | max_packet={} B",
                    ep.address(),
                    dir,
                    kind,
                    ep.max_packet_size()
                );
                list.push(EndpointInfo {
                    address: ep.address(),
                    direction: dir,
                    transfer_type: kind,
                    max_packet_size: ep.max_packet_size(),
                });
            }
        }
    }
    Ok(list)
}

fn format_mac(mac: &[u8; 6]) -> String {
    format!(
        "{:02X}:{:02X}:{:02X}:{:02X}:{:02X}:{:02X}",
        mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]
    )
}

fn json_escape(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}

#[derive(Debug, Clone)]
struct Mod3Telemetry {
    asic_rev: u8,
    hw_rev: HwRev,
    init_duration_ms: u64,
    cmd_reg: u8,
    msr_reg: u8,
    rx_conf: u32,
    tuned_channel: u8,
    channel_sweeps: Vec<ChannelTuneResult>,
    tsf_start_us: u64,
    tsf_end_us: u64,
    tsf_delta_us: u64,
}

#[allow(clippy::too_many_arguments)]
fn export_snapshot_json(
    bus: u8,
    address: u8,
    vid: u16,
    pid: u16,
    usb_version: &str,
    speed: &str,
    ep0_max_packet: u8,
    manufacturer: &str,
    product: &str,
    serial: &str,
    endpoints: &[EndpointInfo],
    csr_mac: &[u8; 6],
    rcr: u32,
    eeprom_type: &str,
    eeprom_addr_bits: u8,
    words: &[u16],
    decoded: &DecodedEeprom,
    mod3: &Mod3Telemetry,
    mod4: &Mod4CaptureReport,
    mod5: &Mod5PcapReport,
) {
    let target_path = Path::new("academy/src/data/hardware-snapshot.json");
    if let Some(parent) = target_path.parent() {
        if !parent.exists() {
            return;
        }
    }

    let ep_json: Vec<String> = endpoints
        .iter()
        .map(|ep| {
            format!(
                "    {{ \"address\": \"0x{:02X}\", \"addressNum\": {}, \"direction\": \"{}\", \"transferType\": \"{}\", \"maxPacketSize\": {} }}",
                ep.address, ep.address, ep.direction, ep.transfer_type, ep.max_packet_size
            )
        })
        .collect();

    let words_json: Vec<String> = words.iter().map(|w| w.to_string()).collect();

    let ch_json: Vec<String> = decoded
        .channels
        .iter()
        .map(|c| {
            format!(
                "      {{ \"channel\": {}, \"wordOffset\": {}, \"rawByte\": {}, \"cckNibble\": {}, \"ofdmNibble\": {} }}",
                c.channel, c.word_offset, c.raw_byte, c.cck_nibble, c.ofdm_nibble
            )
        })
        .collect();

    let sweep_json: Vec<String> = mod3
        .channel_sweeps
        .iter()
        .map(|s| {
            format!(
                "      {{ \"channel\": {}, \"freqMhz\": {}, \"pllWordHex\": \"0x{:04X}\", \"txGainCckHex\": \"0x{:02X}\", \"txGainOfdmHex\": \"0x{:02X}\" }}",
                s.channel, s.freq_mhz, s.pll_word, s.tx_gain_cck, s.tx_gain_ofdm
            )
        })
        .collect();

    let scan_ch_json: Vec<String> = mod4
        .scan_channels
        .iter()
        .map(|c| {
            format!(
                "      {{ \"channel\": {}, \"freqMhz\": {}, \"frames\": {}, \"mgmt\": {}, \"ctrl\": {}, \"data\": {}, \"crcErr\": {} }}",
                c.channel, c.freq_mhz, c.frames, c.mgmt, c.ctrl, c.data, c.crc_err
            )
        })
        .collect();

    let ap_json: Vec<String> = mod4
        .access_points
        .iter()
        .map(|ap| {
            format!(
                "      {{ \"bssid\": \"{}\", \"ssid\": \"{}\", \"channel\": {}, \"rssiDbm\": {}, \"rateMbps\": {:.1}, \"security\": \"{}\", \"beaconCount\": {} }}",
                format_mac(&ap.bssid),
                json_escape(&ap.ssid),
                ap.channel,
                ap.rssi_dbm,
                (ap.rate_mbps_x10 as f32) / 10.0,
                json_escape(ap.security),
                ap.beacon_count
            )
        })
        .collect();

    let sample_json: Vec<String> = mod4
        .samples
        .iter()
        .map(|s| {
            let addr1 = s.parsed.addr1.map(|m| format!("\"{}\"", format_mac(&m))).unwrap_or_else(|| "null".to_string());
            let addr2 = s.parsed.addr2.map(|m| format!("\"{}\"", format_mac(&m))).unwrap_or_else(|| "null".to_string());
            let addr3 = s.parsed.addr3.map(|m| format!("\"{}\"", format_mac(&m))).unwrap_or_else(|| "null".to_string());
            let ssid = s.parsed.ssid.as_ref().map(|x| format!("\"{}\"", json_escape(x))).unwrap_or_else(|| "null".to_string());
            let sec = s.parsed.security.map(|x| format!("\"{}\"", json_escape(x))).unwrap_or_else(|| "null".to_string());
            let seq = s.parsed.seq_num.map(|x| x.to_string()).unwrap_or_else(|| "null".to_string());
            format!(
                "      {{ \"captureChannel\": {}, \"freqMhz\": {}, \"frameLen\": {}, \"flagsHex\": \"0x{:08X}\", \"rateMbps\": {:.1}, \"macTimeUs\": {}, \"agc\": {}, \"signalDbm\": {}, \"antenna\": {}, \"sq\": {}, \"snr\": {}, \"crcErr\": {}, \"typeName\": \"{}\", \"subtypeName\": \"{}\", \"frameControlHex\": \"0x{:04X}\", \"toDs\": {}, \"fromDs\": {}, \"protected\": {}, \"durationUs\": {}, \"addr1\": {}, \"addr2\": {}, \"addr3\": {}, \"seqNum\": {}, \"ssid\": {}, \"security\": {}, \"frameHex\": \"{}\", \"trailerHex\": \"{}\" }}",
                s.capture_channel,
                s.freq_mhz,
                s.hdr.frame_len,
                s.hdr.flags,
                (s.hdr.rate_mbps_x10 as f32) / 10.0,
                s.hdr.mac_time,
                s.hdr.agc,
                s.hdr.signal_dbm,
                s.hdr.antenna,
                s.hdr.sq,
                s.hdr.snr_long2end,
                s.hdr.crc32_err,
                s.parsed.type_name,
                s.parsed.subtype_name,
                s.parsed.frame_control,
                s.parsed.to_ds,
                s.parsed.from_ds,
                s.parsed.protected,
                s.parsed.duration_id,
                addr1,
                addr2,
                addr3,
                seq,
                ssid,
                sec,
                s.frame_hex,
                s.trailer_hex
            )
        })
        .collect();

    let hop_json: Vec<String> = mod5
        .hop_channels
        .iter()
        .map(|h| {
            format!(
                "      {{ \"channel\": {}, \"freqMhz\": {}, \"packets\": {} }}",
                h.channel, h.freq_mhz, h.packets
            )
        })
        .collect();

    let pcap_samples_json: Vec<String> = mod5
        .samples
        .iter()
        .map(|s| {
            format!(
                "      {{ \"index\": {}, \"channel\": {}, \"freqMhz\": {}, \"totalLen\": {}, \"signalDbm\": {}, \"rateMbps\": {:.1}, \"macTimeUs\": {}, \"subtypeName\": \"{}\", \"summary\": \"{}\", \"pcapRecHex\": \"{}\", \"radiotapHex\": \"{}\" }}",
                s.index,
                s.channel,
                s.freq_mhz,
                s.total_len,
                s.signal_dbm,
                (s.rate_mbps_x10 as f32) / 10.0,
                s.mac_time_us,
                json_escape(s.subtype_name),
                json_escape(&s.summary),
                s.pcap_rec_hex,
                s.radiotap_hex
            )
        })
        .collect();

    let json = format!(
        r#"{{
  "capturedIn": "rtl8187-sandbox (Ubuntu ARM64 + QEMU usb-host)",
  "bus": {bus},
  "address": {address},
  "vid": "0x{vid:04X}",
  "pid": "0x{pid:04X}",
  "usbVersion": "{usb_ver}",
  "speed": "{speed_esc}",
  "ep0MaxPacket": {ep0_max_packet},
  "manufacturer": "{mfg_esc}",
  "product": "{prod_esc}",
  "serial": "{ser_esc}",
  "endpoints": [
{ep_list}
  ],
  "csrMacBytes": [{c0}, {c1}, {c2}, {c3}, {c4}, {c5}],
  "csrMac": "{csr_mac_str}",
  "rcr": {rcr},
  "rcrHex": "0x{rcr:08X}",
  "eepromType": "{eeprom_type}",
  "eepromAddrBits": {eeprom_addr_bits},
  "eepromWords": [{words_list}],
  "decoded": {{
    "idWord": "0x{id_word:04X}",
    "idWordValid": {id_valid},
    "vid": "0x{d_vid:04X}",
    "pid": "0x{d_pid:04X}",
    "channelPlan": {ch_plan},
    "eepromVersion": {ee_ver},
    "txpwrBaseRaw": "0x{tx_raw:04X}",
    "txpwrBaseCck": {tx_cck},
    "txpwrBaseOfdm": {tx_ofdm},
    "rfChipId": {rf_id},
    "mac": "{ee_mac_str}",
    "macBytes": [{e0}, {e1}, {e2}, {e3}, {e4}, {e5}],
    "selectGpio": "0x{sel_gpio:04X}",
    "channels": [
{ch_list}
    ]
  }},
  "mod3": {{
    "asicRev": {asic_rev},
    "hwRev": "{hw_rev}",
    "initDurationMs": {init_ms},
    "cmdRegHex": "0x{cmd_reg:02X}",
    "msrRegHex": "0x{msr_reg:02X}",
    "rxConf": {rx_conf},
    "rxConfHex": "0x{rx_conf:08X}",
    "tunedChannel": {tuned_ch},
    "channelSweeps": [
{sweep_list}
    ],
    "tsfStartUs": {tsf_start},
    "tsfEndUs": {tsf_end},
    "tsfDeltaUs": {tsf_delta}
  }},
  "mod4": {{
    "dwellMsPerChannel": {dwell_ms},
    "totalTransfers": {total_xfer},
    "totalFrames": {total_frames},
    "mgmtCount": {mgmt_cnt},
    "ctrlCount": {ctrl_cnt},
    "dataCount": {data_cnt},
    "crcErrCount": {crc_cnt},
    "scanChannels": [
{scan_ch_list}
    ],
    "accessPoints": [
{ap_list}
    ],
    "samples": [
{sample_list}
    ]
  }},
  "mod5": {{
    "outputPath": "{m5_path}",
    "linktype": {m5_linktype},
    "linktypeName": "{m5_linkname}",
    "dwellMsPerChannel": {m5_dwell},
    "packetsWritten": {m5_pkts},
    "totalBytes": {m5_bytes},
    "globalHeaderHex": "{m5_ghdr}",
    "hopChannels": [
{m5_hops}
    ],
    "samples": [
{m5_samples}
    ]
  }}
}}"#,
        usb_ver = json_escape(usb_version),
        speed_esc = json_escape(speed),
        mfg_esc = json_escape(manufacturer),
        prod_esc = json_escape(product),
        ser_esc = json_escape(serial),
        ep_list = ep_json.join(",\n"),
        c0 = csr_mac[0],
        c1 = csr_mac[1],
        c2 = csr_mac[2],
        c3 = csr_mac[3],
        c4 = csr_mac[4],
        c5 = csr_mac[5],
        csr_mac_str = format_mac(csr_mac),
        words_list = words_json.join(", "),
        id_word = decoded.id_word,
        id_valid = decoded.id_word == 0x8129,
        d_vid = decoded.vendor_id,
        d_pid = decoded.product_id,
        ch_plan = decoded.channel_plan,
        ee_ver = decoded.eeprom_version,
        tx_raw = decoded.txpwr_base_raw,
        tx_cck = decoded.txpwr_base_cck,
        tx_ofdm = decoded.txpwr_base_ofdm,
        rf_id = decoded.rf_chip_id,
        ee_mac_str = format_mac(&decoded.mac),
        e0 = decoded.mac[0],
        e1 = decoded.mac[1],
        e2 = decoded.mac[2],
        e3 = decoded.mac[3],
        e4 = decoded.mac[4],
        e5 = decoded.mac[5],
        sel_gpio = decoded.select_gpio,
        ch_list = ch_json.join(",\n"),
        asic_rev = mod3.asic_rev,
        hw_rev = mod3.hw_rev.as_str(),
        init_ms = mod3.init_duration_ms,
        cmd_reg = mod3.cmd_reg,
        msr_reg = mod3.msr_reg,
        rx_conf = mod3.rx_conf,
        tuned_ch = mod3.tuned_channel,
        sweep_list = sweep_json.join(",\n"),
        tsf_start = mod3.tsf_start_us,
        tsf_end = mod3.tsf_end_us,
        tsf_delta = mod3.tsf_delta_us,
        dwell_ms = mod4.dwell_ms_per_channel,
        total_xfer = mod4.total_transfers,
        total_frames = mod4.total_frames,
        mgmt_cnt = mod4.mgmt_count,
        ctrl_cnt = mod4.ctrl_count,
        data_cnt = mod4.data_count,
        crc_cnt = mod4.crc_err_count,
        scan_ch_list = scan_ch_json.join(",\n"),
        ap_list = ap_json.join(",\n"),
        sample_list = sample_json.join(",\n"),
        m5_path = json_escape(&mod5.output_path),
        m5_linktype = mod5.linktype,
        m5_linkname = mod5.linktype_name,
        m5_dwell = mod5.dwell_ms_per_channel,
        m5_pkts = mod5.packets_written,
        m5_bytes = mod5.total_bytes,
        m5_ghdr = mod5.global_header_hex,
        m5_hops = hop_json.join(",\n"),
        m5_samples = pcap_samples_json.join(",\n"),
    );

    match fs::write(target_path, json) {
        Ok(()) => println!("\n>>> Snapshot reale esportato in: {}", target_path.display()),
        Err(e) => eprintln!("\nAvviso: impossibile scrivere snapshot JSON: {e}"),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CliMode {
    Help,
    Pipeline,
    Sniff,
    Live,
}

#[derive(Debug, Clone)]
struct CliConfig {
    mode: CliMode,
    port: u16,
    channel: u8,
    dwell_ms: u64,
    duration_sec: u64,
    out_path: String,
}

fn parse_cli_args() -> CliConfig {
    let args: Vec<String> = std::env::args().collect();
    let mut cfg = CliConfig {
        mode: CliMode::Pipeline,
        port: 5188,
        channel: 0,
        dwell_ms: 350,
        duration_sec: 10,
        out_path: "captures/sniff.pcap".to_string(),
    };

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "-h" | "--help" => {
                cfg.mode = CliMode::Help;
                return cfg;
            }
            "--live" => cfg.mode = CliMode::Live,
            "--sniff" => {
                cfg.mode = CliMode::Sniff;
                cfg.dwell_ms = 300;
            }
            "--port" if i + 1 < args.len() => {
                cfg.port = args[i + 1].parse().unwrap_or(5188);
                i += 1;
            }
            "--channel" if i + 1 < args.len() => {
                let ch: u8 = args[i + 1].parse().unwrap_or(0);
                cfg.channel = if ch <= 13 { ch } else { 0 };
                i += 1;
            }
            "--dwell" if i + 1 < args.len() => {
                cfg.dwell_ms = args[i + 1].parse().unwrap_or(350).clamp(100, 5000);
                i += 1;
            }
            "--duration" if i + 1 < args.len() => {
                cfg.duration_sec = args[i + 1].parse().unwrap_or(10).clamp(1, 3600);
                i += 1;
            }
            "--out" if i + 1 < args.len() => {
                cfg.out_path = args[i + 1].clone();
                i += 1;
            }
            _ => {}
        }
        i += 1;
    }
    cfg
}

fn print_help() {
    println!(
        "rtl8187-macos-rs — Sniffer & Driver Didattico User-Space per NETGEAR WG111v3 (RTL8187B)\n\
         \n\
         USO:\n\
         \tcargo run [OPZIONI]\n\
         \n\
         MODALITÀ:\n\
         \t(nessun flag)     Esegue il percorso completo Moduli 1..5, esporta .pcap e hardware-snapshot.json\n\
         \t--sniff           Cattura standalone su file .pcap (con header Radiotap DLT 127) e spegnimento pulito\n\
         \t--live            Avvia il server HTTP/SSE su 127.0.0.1:PORT per la Dashboard Live (Modulo 6)\n\
         \t-h, --help        Mostra questo messaggio di aiuto\n\
         \n\
         OPZIONI:\n\
         \t--channel <0..13> 0 = channel hopping 1..13 (default), 1..13 = canale fisso\n\
         \t--dwell <ms>      Tempo di sosta per canale in hopping (100..5000 ms, default 350 / 300)\n\
         \t--duration <s>    Durata cattura in modalità --sniff (1..3600 s, default 10)\n\
         \t--out <percorso>  File .pcap di destinazione in modalità --sniff (default captures/sniff.pcap)\n\
         \t--port <u16>      Porta HTTP/SSE in modalità --live (default 5188)"
    );
}

fn main() {
    let cfg = parse_cli_args();
    match cfg.mode {
        CliMode::Help => {
            print_help();
            return;
        }
        CliMode::Live => {
            println!("=== RTL8187B User-Space Driver (Modulo 6 Live SSE) — NETGEAR WG111v3 ===\n");
        }
        CliMode::Sniff => {
            println!("=== RTL8187B User-Space Sniffer CLI — NETGEAR WG111v3 ===\n");
        }
        CliMode::Pipeline => {
            println!("=== RTL8187B User-Space Driver (Moduli 1..5) — NETGEAR WG111v3 ===\n");
        }
    }

    let context = Context::new().unwrap_or_else(|e| {
        eprintln!("Errore inizializzazione libusb: {e}");
        std::process::exit(1);
    });

    let devices = context.devices().expect("Impossibile enumerare i dispositivi USB");
    let device = devices
        .iter()
        .find(|dev| {
            dev.device_descriptor()
                .map(|d| d.vendor_id() == VID_NETGEAR && d.product_id() == PID_WG111V3)
                .unwrap_or(false)
        })
        .unwrap_or_else(|| {
            eprintln!("Dispositivo {:04x}:{:04x} non trovato sul bus USB.", VID_NETGEAR, PID_WG111V3);
            std::process::exit(1);
        });

    let dev_desc = device.device_descriptor().expect("Errore device descriptor");
    let usb_version = format!(
        "{}.{:02}",
        dev_desc.usb_version().major(),
        dev_desc.usb_version().minor()
    );
    let speed_str = format!("{:?}", device.speed());

    println!(
        "[Modulo 1] Trovata NETGEAR WG111v3 su Bus {:03} Address {:03} (USB {}, Speed: {})",
        device.bus_number(),
        device.address(),
        usb_version,
        speed_str
    );

    let endpoints = inspect_endpoints(&device).unwrap_or_else(|e| {
        eprintln!("Errore lettura endpoint: {e}");
        Vec::new()
    });

    let handle = device.open().unwrap_or_else(|e| {
        eprintln!("Impossibile aprire il dispositivo: {e}");
        std::process::exit(1);
    });

    let mut manufacturer = String::new();
    let mut product = String::new();
    let mut serial = String::new();
    if let Ok(langs) = handle.read_languages(USB_TIMEOUT) {
        if let Some(lang) = langs.first() {
            manufacturer = handle.read_manufacturer_string(*lang, &dev_desc, USB_TIMEOUT).unwrap_or_default();
            product = handle.read_product_string(*lang, &dev_desc, USB_TIMEOUT).unwrap_or_default();
            serial = handle.read_serial_number_string(*lang, &dev_desc, USB_TIMEOUT).unwrap_or_default();
            println!("\nStringhe USB: '{manufacturer}' | '{product}' | Seriale='{serial}'");
        }
    }

    let _ = handle.set_auto_detach_kernel_driver(true);
    handle.claim_interface(0).unwrap_or_else(|e| {
        eprintln!("Impossibile reclamare l'interfaccia 0: {e}");
        std::process::exit(1);
    });
    println!("Interfaccia 0 reclamata in user-space.\n");

    let mut csr_mac = [0u8; 6];
    for (i, byte) in csr_mac.iter_mut().enumerate() {
        *byte = read_reg_u8(&handle, CSR_MAC_BASE + i as u16).expect("Errore lettura IDR");
    }
    println!("[Modulo 1] CSR IDR0..IDR5 (0xFF00..=0xFF05): {}", format_mac(&csr_mac));

    // === MODULO 2: EEPROM 93C46 / 93C56 via Microwire Bit-Banging ===
    println!("\n=== [Modulo 2] Rilevamento e Dump EEPROM Microwire ===");
    let mut ee = Eeprom93cx6::detect_and_new(&handle).expect("Errore lettura RCR");
    println!(
        "RCR (0xFF44) = 0x{:08X} -> bit 6 (9356SEL) = {} -> Chip rilevato: {} ({}-bit address, 64 word)",
        ee.rcr_raw,
        (ee.rcr_raw >> 6) & 1,
        ee.chip_type,
        ee.addr_bits
    );

    let words = ee.dump_words(64).expect("Errore lettura EEPROM 93cx6");
    println!("\nDump completo 64 word (128 byte) da 0x00 a 0x3F:");
    for (row_idx, chunk) in words.chunks(8).enumerate() {
        let base_word = row_idx * 8;
        print!("  0x{:02X}: ", base_word);
        for w in chunk {
            print!("{:04X} ", w);
        }
        println!();
    }

    let decoded = decode_eeprom(&words);
    println!("\nCampi decodificati dalla EEPROM:");
    println!(
        "  ID Code Word (0x00): 0x{:04X} ({})",
        decoded.id_word,
        if decoded.id_word == 0x8129 { "VALIDA 8129h" } else { "ATTENZIONE: diversa da 8129h" }
    );
    println!("  VID:PID      (0x01..0x02): {:04X}:{:04X}", decoded.vendor_id, decoded.product_id);
    println!("  Channel Plan (0x03 low)  : 0x{:02X}", decoded.channel_plan);
    println!("  EEPROM Ver   (0x04 high) : 0x{:02X}", decoded.eeprom_version);
    println!(
        "  TX Power Base (0x05)     : 0x{:04X} (CCK={}, OFDM={})",
        decoded.txpwr_base_raw, decoded.txpwr_base_cck, decoded.txpwr_base_ofdm
    );
    println!("  RF Chip ID   (0x06 low)  : 0x{:02X}", decoded.rf_chip_id);
    println!("  EEPROM MAC   (0x07..0x09): {}", format_mac(&decoded.mac));
    println!("  Select GPIO  (0x3B)      : 0x{:04X}", decoded.select_gpio);
    println!(
        "  Verifica incrociata MAC (CSR == EEPROM): {}",
        if csr_mac == decoded.mac { "OK (identici!)" } else { "DIVERSI" }
    );

    println!("\nCalibrazione TX Power per canale (2,4 GHz):");
    for ch in &decoded.channels {
        println!(
            "  Ch {:2} (word 0x{:02X}): raw=0x{:02X} | CCK={:2} | OFDM={:2}",
            ch.channel, ch.word_offset, ch.raw_byte, ch.cck_nibble, ch.ofdm_nibble
        );
    }

    // === MODULO 3: Inizializzazione MAC/PHY/Radio RTL8225z2 & Monitor Mode ===
    println!("\n=== [Modulo 3] Init MAC/Baseband/RF RTL8225z2 & Monitor Mode ===");
    let (asic_rev, hw_rev) = detect_revisions(&handle).expect("Errore detect_revisions");
    println!(
        "Revisione silicio: {} | ASIC rev (0xFFFE pag.1) = {} (backend RF: {})",
        hw_rev.as_str(),
        asic_rev,
        if asic_rev != 0 { "8051 wIndex=0x8225" } else { "3-wire bitbang" }
    );

    let init_t0 = Instant::now();
    rtl8187b_init_hw(&handle, asic_rev).expect("Errore rtl8187b_init_hw");
    let init_duration_ms = init_t0.elapsed().as_millis() as u64;

    let cmd_reg = read_reg_u8(&handle, CSR_CMD).expect("Errore lettura CMD");
    let msr_reg = read_reg_u8(&handle, CSR_MSR).expect("Errore lettura MSR");
    let rx_conf = enable_monitor_mode(&handle).expect("Errore enable_monitor_mode");
    println!(
        "Init completato in {} ms | CMD (0xFF37)=0x{:02X} | MSR (0xFF58)=0x{:02X} | RX_CONF (0xFF44)=0x{:08X}",
        init_duration_ms, cmd_reg, msr_reg, rx_conf
    );

    println!("\nSweep sintonizzazione canali 802.11b/g (1 -> 6 -> 11):");
    let mut channel_sweeps = Vec::new();
    for ch in [1u8, 6u8, 11u8] {
        let tune = set_channel(
            &handle,
            asic_rev,
            hw_rev,
            decoded.txpwr_base_raw,
            &decoded.channels,
            ch,
        )
        .expect("Errore set_channel");
        println!(
            "  Ch {:2} ({} MHz) | PLL RF 0x07 = 0x{:04X} | TX_GAIN_CCK=0x{:02X} | TX_GAIN_OFDM=0x{:02X}",
            tune.channel, tune.freq_mhz, tune.pll_word, tune.tx_gain_cck, tune.tx_gain_ofdm
        );
        channel_sweeps.push(tune);
    }

    // Sintonizzazione finale sul canale 6 (2437 MHz)
    let final_tune = set_channel(
        &handle,
        asic_rev,
        hw_rev,
        decoded.txpwr_base_raw,
        &decoded.channels,
        6,
    )
    .expect("Errore set_channel(6)");

    let tsf_start_us = read_tsft_u64(&handle).expect("Errore lettura TSFT iniziale");
    thread::sleep(Duration::from_millis(50));
    let tsf_end_us = read_tsft_u64(&handle).expect("Errore lettura TSFT finale");
    let tsf_delta_us = tsf_end_us.saturating_sub(tsf_start_us);
    println!(
        "\nVerifica clock MAC TSFT (0xFF18..0xFF1F): start={} µs -> +50 ms -> end={} µs (delta=+{} µs)",
        tsf_start_us, tsf_end_us, tsf_delta_us
    );

    let mod3 = Mod3Telemetry {
        asic_rev,
        hw_rev,
        init_duration_ms,
        cmd_reg,
        msr_reg,
        rx_conf,
        tuned_channel: final_tune.channel,
        channel_sweeps,
        tsf_start_us,
        tsf_end_us,
        tsf_delta_us,
    };

    if cfg.mode == CliMode::Live {
        if let Err(err) = run_live_server(
            &handle,
            asic_rev,
            hw_rev,
            decoded.txpwr_base_raw,
            &decoded.channels,
            cfg.port,
            cfg.channel,
            cfg.dwell_ms,
        ) {
            eprintln!("\n[Modulo 6] Streaming interrotto ({err:?}). Verifica il collegamento USB della chiavetta.");
        }
        let _ = rtl8187b_stop(&handle, asic_rev);
        return;
    }

    if cfg.mode == CliMode::Sniff {
        let mode_label = if cfg.channel == 0 {
            format!("hopping 1..13 (dwell {} ms)", cfg.dwell_ms)
        } else {
            format!("canale fisso {}", cfg.channel)
        };
        println!(
            "\n=== [CLI Sniffer] Cattura per {}s ({}) -> {} ===",
            cfg.duration_sec, mode_label, cfg.out_path
        );
        let (pkts, bytes) = sniff_to_pcap(
            &handle,
            asic_rev,
            hw_rev,
            decoded.txpwr_base_raw,
            &decoded.channels,
            cfg.channel,
            cfg.dwell_ms,
            cfg.duration_sec,
            Path::new(&cfg.out_path),
        )
        .expect("Errore sniff_to_pcap");

        let _ = rtl8187b_stop(&handle, asic_rev);
        println!(
            "Cattura CLI completata: {} pacchetti ({} byte) scritti in {} | Radio spenta in sicurezza.",
            pkts, bytes, cfg.out_path
        );
        return;
    }

    // === MODULO 4: Streaming Bulk IN (0x83) & Parser IEEE 802.11 ===
    println!("\n=== [Modulo 4] Cattura Live Endpoint 0x83 IN & Parsing 802.11 ===");
    let mod4 = capture_live_80211(
        &handle,
        asic_rev,
        hw_rev,
        decoded.txpwr_base_raw,
        &decoded.channels,
        &[1, 6, 11],
        1200,
    )
    .expect("Errore capture_live_80211");

    println!(
        "Cattura completata (1200 ms/canale su Ch 1, 6, 11): {} transfer USB -> {} frame validi (Mgmt={}, Ctrl={}, Data={}, CRC_err={})",
        mod4.total_transfers, mod4.total_frames, mod4.mgmt_count, mod4.ctrl_count, mod4.data_count, mod4.crc_err_count
    );
    for cs in &mod4.scan_channels {
        println!(
            "  Ch {:2} ({} MHz): {} frame (Mgmt={}, Ctrl={}, Data={}, CRC_err={})",
            cs.channel, cs.freq_mhz, cs.frames, cs.mgmt, cs.ctrl, cs.data, cs.crc_err
        );
    }

    println!("\nAccess Point rilevati nell'etere a 2,4 GHz ({} unici):", mod4.access_points.len());
    for ap in mod4.access_points.iter().take(15) {
        println!(
            "  BSSID {} | Ch {:2} | RSSI {:4} dBm | {:13} | Beacons={:3} | SSID='{}'",
            format_mac(&ap.bssid),
            ap.channel,
            ap.rssi_dbm,
            ap.security,
            ap.beacon_count,
            ap.ssid
        );
    }

    // === MODULO 5: PCAP Writer, Header Radiotap (DLT 127) & Channel Hopping 1..13 ===
    println!("\n=== [Modulo 5] Export PCAP + Radiotap & Channel Hopping 1..13 ===");
    let pcap_path = Path::new("captures/wg111v3-live.pcap");
    let hop_list: [u8; 13] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];
    let mod5 = capture_pcap_channel_hop(
        &handle,
        asic_rev,
        hw_rev,
        decoded.txpwr_base_raw,
        &decoded.channels,
        &hop_list,
        300,
        pcap_path,
    )
    .expect("Errore capture_pcap_channel_hop");

    println!(
        "File PCAP scritto: {} | Linktype={} ({}) | Pacchetti={} | Dimensione={} byte",
        mod5.output_path, mod5.linktype, mod5.linktype_name, mod5.packets_written, mod5.total_bytes
    );
    print!("Distribuzione per canale (1..13):");
    for h in &mod5.hop_channels {
        print!(" Ch{}={}", h.channel, h.packets);
    }
    println!();

    export_snapshot_json(
        device.bus_number(),
        device.address(),
        dev_desc.vendor_id(),
        dev_desc.product_id(),
        &usb_version,
        &speed_str,
        dev_desc.max_packet_size(),
        &manufacturer,
        &product,
        &serial,
        &endpoints,
        &csr_mac,
        ee.rcr_raw,
        ee.chip_type,
        ee.addr_bits,
        &words,
        &decoded,
        &mod3,
        &mod4,
        &mod5,
    );

    if rtl8187b_stop(&handle, asic_rev).is_ok() {
        println!("Spegnimento ordinato radio RTL8225z2 & VCO completato.");
    }
}
