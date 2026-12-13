#![allow(dead_code)]

//! Modulo 5 — Incapsulamento Radiotap (`DLT_IEEE802_11_RADIO = 127`), Scrittura `.pcap` e Channel Hopper.
//!
//! Completa la pipeline di uno sniffer IEEE 802.11 user-space compatibile con `tcpdump` e Wireshark:
//! 1. **Global Header `libpcap` (24 byte)**: magic `0xA1B2C3D4`, versione `2.4`, `snaplen = 65535`,
//!    `linktype = 127` (`DLT_IEEE802_11_RADIO`).
//! 2. **Packet Record Header (16 byte)** per ogni pacchetto catturato (`ts_sec`, `ts_usec`, `incl_len`, `orig_len`).
//! 3. **Radiotap Header (24 byte)** con maschera `it_present = 0x0000_082F`
//!    (`TSFT`, `Flags`, `Rate`, `Channel`, `dBm Antenna Signal`, `Antenna`),
//!    rispettando rigorosamente le regole di **natural alignment** dello standard Radiotap.
//! 4. **Channel Hopper 1–13**: rotazione automatica su tutti i 13 canali europei a 2,4 GHz (`2412..2472 MHz`).

use crate::eeprom::ChannelTxPower;
use crate::rf_rtl8225::set_channel;
use crate::rtl8187b::HwRev;
use crate::rx_80211::{
    parse_80211_frame, parse_rx_hdr, Rtl8187bRxHdr, EP_BULK_RX, RTL8187B_RX_HDR_LEN,
    RTL8187_MAX_RX,
};
use rusb::{DeviceHandle, UsbContext};
use std::fmt::Write as _;
use std::fs::{self, File};
use std::io::{self, BufWriter, Write};
use std::path::Path;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Magic number libpcap Little-Endian con timestamp in microsecondi (`0xA1B2C3D4`).
pub const PCAP_MAGIC_LE: u32 = 0xA1B2_C3D4;
pub const PCAP_VERSION_MAJOR: u16 = 2;
pub const PCAP_VERSION_MINOR: u16 = 4;
pub const PCAP_SNAPLEN: u32 = 65535;

/// Link-layer header type standard per 802.11 + Radiotap (`LINKTYPE_IEEE802_11_RADIOTAP`).
pub const LINKTYPE_IEEE802_11_RADIOTAP: u32 = 127;

/// Lunghezza fissa del nostro header Radiotap (`8 B base + 8 B TSFT + 1 B Flags + 1 B Rate + 4 B Chan + 1 B Signal + 1 B Ant`).
pub const RADIOTAP_HDR_LEN: usize = 24;

/// Bitmask `it_present = 0x0000_082F` (TSFT | Flags | Rate | Channel | dBm Signal | Antenna).
pub const RADIOTAP_PRESENT_MASK: u32 = (1 << 0) | (1 << 1) | (1 << 2) | (1 << 3) | (1 << 5) | (1 << 11);

/// Flag Radiotap per il campo `Flags` (offset 16).
pub const RADIOTAP_F_SHORTPRE: u8 = 0x02;
pub const RADIOTAP_F_FCS: u8 = 0x10;
pub const RADIOTAP_F_BADFCS: u8 = 0x40;

/// Flag spettro/modulazione per il campo `Channel` (offset 20..22).
pub const RADIOTAP_CHAN_CCK: u16 = 0x0020;
pub const RADIOTAP_CHAN_OFDM: u16 = 0x0040;
pub const RADIOTAP_CHAN_2GHZ: u16 = 0x0080;

/// Costruisce i 24 byte del Global Header `libpcap`.
pub fn build_pcap_global_header() -> [u8; 24] {
    let mut out = [0u8; 24];
    out[0..4].copy_from_slice(&PCAP_MAGIC_LE.to_le_bytes());
    out[4..6].copy_from_slice(&PCAP_VERSION_MAJOR.to_le_bytes());
    out[6..8].copy_from_slice(&PCAP_VERSION_MINOR.to_le_bytes());
    // thiszone (0) e sigfigs (0) restano 0
    out[16..20].copy_from_slice(&PCAP_SNAPLEN.to_le_bytes());
    out[20..24].copy_from_slice(&LINKTYPE_IEEE802_11_RADIOTAP.to_le_bytes());
    out
}

/// Costruisce i 24 byte dell'header Radiotap a partire dai metadati `Rtl8187bRxHdr` del silicio.
pub fn build_radiotap_header(hdr: &Rtl8187bRxHdr, freq_mhz: u16) -> [u8; RADIOTAP_HDR_LEN] {
    let mut rt = [0u8; RADIOTAP_HDR_LEN];

    // Base Radiotap Header (8 byte)
    rt[0] = 0; // it_version
    rt[1] = 0; // it_pad
    rt[2..4].copy_from_slice(&(RADIOTAP_HDR_LEN as u16).to_le_bytes()); // it_len = 24
    rt[4..8].copy_from_slice(&RADIOTAP_PRESENT_MASK.to_le_bytes()); // it_present = 0x0000082F

    // Bit 0: TSFT (u64 LE, natural align 8 -> offset 8)
    rt[8..16].copy_from_slice(&hdr.mac_time.to_le_bytes());

    // Bit 1: Flags (u8 -> offset 16). RTL8187B consegna i 4 byte FCS inclusi in frame_len.
    let mut rt_flags = RADIOTAP_F_FCS;
    if hdr.short_preamble {
        rt_flags |= RADIOTAP_F_SHORTPRE;
    }
    if hdr.crc32_err {
        rt_flags |= RADIOTAP_F_BADFCS;
    }
    rt[16] = rt_flags;

    // Bit 2: Rate in unità da 500 Kbps (u8 -> offset 17; es. 1.0 Mbps = 2, 54 Mbps = 108)
    let rate_500k = ((hdr.rate_mbps_x10 * 2) / 10).max(2) as u8;
    rt[17] = rate_500k;

    // Bit 3: Channel freq + flags (2 x u16 LE, natural align 2 -> offset 18..22)
    rt[18..20].copy_from_slice(&freq_mhz.to_le_bytes());
    let chan_flags = RADIOTAP_CHAN_2GHZ
        | if hdr.rate_idx < 4 {
            RADIOTAP_CHAN_CCK
        } else {
            RADIOTAP_CHAN_OFDM
        };
    rt[20..22].copy_from_slice(&chan_flags.to_le_bytes());

    // Bit 5: dBm Antenna Signal (i8 -> offset 22)
    rt[22] = (hdr.signal_dbm.clamp(-128, 127) as i8) as u8;

    // Bit 11: Antenna index (u8 -> offset 23)
    rt[23] = hdr.antenna;

    rt
}

/// Scrittore streaming di file `.pcap` standard `libpcap`.
pub struct PcapWriter {
    writer: BufWriter<File>,
    packets_written: u32,
    bytes_written: u64,
}

impl PcapWriter {
    /// Crea il file `.pcap` (e la eventuale directory padre) e scrive il Global Header a 24 byte.
    pub fn create(path: &Path) -> io::Result<Self> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)?;
            }
        }
        let file = File::create(path)?;
        let mut writer = BufWriter::new(file);
        let global_hdr = build_pcap_global_header();
        writer.write_all(&global_hdr)?;
        Ok(Self {
            writer,
            packets_written: 0,
            bytes_written: global_hdr.len() as u64,
        })
    }

    /// Appende un record completo (16 B Packet Header + 24 B Radiotap + `frame`) e ritorna il Packet Header.
    pub fn write_packet(
        &mut self,
        ts_sec: u32,
        ts_usec: u32,
        radiotap: &[u8; RADIOTAP_HDR_LEN],
        frame: &[u8],
    ) -> io::Result<[u8; 16]> {
        let total_len = (RADIOTAP_HDR_LEN + frame.len()) as u32;
        let mut rec_hdr = [0u8; 16];
        rec_hdr[0..4].copy_from_slice(&ts_sec.to_le_bytes());
        rec_hdr[4..8].copy_from_slice(&ts_usec.to_le_bytes());
        rec_hdr[8..12].copy_from_slice(&total_len.to_le_bytes()); // incl_len
        rec_hdr[12..16].copy_from_slice(&total_len.to_le_bytes()); // orig_len

        self.writer.write_all(&rec_hdr)?;
        self.writer.write_all(radiotap)?;
        self.writer.write_all(frame)?;

        self.packets_written += 1;
        self.bytes_written += (16 + total_len) as u64;
        Ok(rec_hdr)
    }

    /// Svuota il buffer su disco e restituisce `(numero_pacchetti, byte_totali)`.
    pub fn finish(mut self) -> io::Result<(u32, u64)> {
        self.writer.flush()?;
        Ok((self.packets_written, self.bytes_written))
    }
}

/// Statistiche per singolo canale durante il channel hopping 1..13.
#[derive(Debug, Clone)]
pub struct HopChannelStat {
    pub channel: u8,
    pub freq_mhz: u16,
    pub packets: u32,
}

/// Campione binario reale scritto nel file `.pcap` (utile per la dissezione nell'Academy).
#[derive(Debug, Clone)]
pub struct PcapSampleRecord {
    pub index: u32,
    pub channel: u8,
    pub freq_mhz: u16,
    pub total_len: usize,
    pub signal_dbm: i16,
    pub rate_mbps_x10: u16,
    pub mac_time_us: u64,
    pub subtype_name: &'static str,
    pub summary: String,
    pub pcap_rec_hex: String,
    pub radiotap_hex: String,
}

/// Report completo dell'esportazione `.pcap` + Channel Hopper del Modulo 5.
#[derive(Debug, Clone)]
pub struct Mod5PcapReport {
    pub output_path: String,
    pub linktype: u32,
    pub linktype_name: &'static str,
    pub dwell_ms_per_channel: u64,
    pub packets_written: u32,
    pub total_bytes: u64,
    pub global_header_hex: String,
    pub hop_channels: Vec<HopChannelStat>,
    pub samples: Vec<PcapSampleRecord>,
}

fn format_mac_short(mac: &[u8; 6]) -> String {
    format!(
        "{:02X}:{:02X}:{:02X}:{:02X}:{:02X}:{:02X}",
        mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]
    )
}

fn hex_bytes(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 3);
    for (i, b) in bytes.iter().enumerate() {
        if i > 0 {
            s.push(' ');
        }
        let _ = write!(&mut s, "{:02X}", b);
    }
    s
}

/// Esegue il Channel Hopping sui canali specificati (es. `1..=13`) salvando ogni frame valido in `.pcap`.
#[allow(clippy::too_many_arguments)]
pub fn capture_pcap_channel_hop<T: UsbContext>(
    handle: &DeviceHandle<T>,
    asic_rev: u8,
    hw_rev: HwRev,
    txpwr_base_raw: u16,
    channels_cal: &[ChannelTxPower],
    hop_channels: &[u8],
    dwell_ms: u64,
    out_path: &Path,
) -> rusb::Result<Mod5PcapReport> {
    let mut pcap = PcapWriter::create(out_path).map_err(|_| rusb::Error::Io)?;
    let mut buf = [0u8; RTL8187_MAX_RX];
    let mut hop_stats = Vec::with_capacity(hop_channels.len());
    let mut samples = Vec::new();
    let mut packet_seq: u32 = 0;

    for &ch in hop_channels {
        let tune = set_channel(handle, asic_rev, hw_rev, txpwr_base_raw, channels_cal, ch)?;
        let mut ch_packets: u32 = 0;
        let start = Instant::now();

        while start.elapsed() < Duration::from_millis(dwell_ms) {
            match handle.read_bulk(EP_BULK_RX, &mut buf, Duration::from_millis(90)) {
                Ok(n) => {
                    let raw = &buf[..n];
                    let Some(hdr) = parse_rx_hdr(raw) else {
                        continue;
                    };
                    if hdr.frame_len < 10 || hdr.frame_len + RTL8187B_RX_HDR_LEN > n {
                        continue;
                    }
                    let frame = &raw[..hdr.frame_len];
                    let rt_hdr = build_radiotap_header(&hdr, tune.freq_mhz);

                    let now = SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .unwrap_or_default();
                    let ts_sec = now.as_secs() as u32;
                    let ts_usec = now.subsec_micros();

                    let rec_hdr = pcap
                        .write_packet(ts_sec, ts_usec, &rt_hdr, frame)
                        .map_err(|_| rusb::Error::Io)?;

                    packet_seq += 1;
                    ch_packets += 1;

                    if samples.len() < 8 {
                        if let Some(parsed) = parse_80211_frame(frame) {
                            let summary = if let Some(ref ssid) = parsed.ssid {
                                let name = if ssid.is_empty() { "<Hidden>" } else { ssid.as_str() };
                                format!("{} ({})", parsed.subtype_name, name)
                            } else if let Some(ref a2) = parsed.addr2 {
                                format!("{} TA={}", parsed.subtype_name, format_mac_short(a2))
                            } else if let Some(ref a1) = parsed.addr1 {
                                format!("{} RA={}", parsed.subtype_name, format_mac_short(a1))
                            } else {
                                parsed.subtype_name.to_string()
                            };

                            samples.push(PcapSampleRecord {
                                index: packet_seq,
                                channel: ch,
                                freq_mhz: tune.freq_mhz,
                                total_len: RADIOTAP_HDR_LEN + frame.len(),
                                signal_dbm: hdr.signal_dbm,
                                rate_mbps_x10: hdr.rate_mbps_x10,
                                mac_time_us: hdr.mac_time,
                                subtype_name: parsed.subtype_name,
                                summary,
                                pcap_rec_hex: hex_bytes(&rec_hdr),
                                radiotap_hex: hex_bytes(&rt_hdr),
                            });
                        }
                    }
                }
                Err(rusb::Error::Timeout) => continue,
                Err(e) => return Err(e),
            }
        }

        hop_stats.push(HopChannelStat {
            channel: ch,
            freq_mhz: tune.freq_mhz,
            packets: ch_packets,
        });
    }

    let (packets_written, total_bytes) = pcap.finish().map_err(|_| rusb::Error::Io)?;

    Ok(Mod5PcapReport {
        output_path: out_path.display().to_string(),
        linktype: LINKTYPE_IEEE802_11_RADIOTAP,
        linktype_name: "DLT_IEEE802_11_RADIO",
        dwell_ms_per_channel: dwell_ms,
        packets_written,
        total_bytes,
        global_header_hex: hex_bytes(&build_pcap_global_header()),
        hop_channels: hop_stats,
        samples,
    })
}

/// Modalità CLI standalone `--sniff`: cattura continua su canale fisso (`1..=13`) o hopping (`0`)
/// per `duration_sec` secondi, scrivendo in streaming il file `.pcap` con header Radiotap.
#[allow(clippy::too_many_arguments)]
pub fn sniff_to_pcap<T: UsbContext>(
    handle: &DeviceHandle<T>,
    asic_rev: u8,
    hw_rev: HwRev,
    txpwr_base_raw: u16,
    channels_cal: &[ChannelTxPower],
    fixed_channel: u8,
    dwell_ms: u64,
    duration_sec: u64,
    out_path: &Path,
) -> rusb::Result<(u32, u64)> {
    let mut pcap = PcapWriter::create(out_path).map_err(|_| rusb::Error::Io)?;
    let mut active_ch = if (1..=13).contains(&fixed_channel) {
        fixed_channel
    } else {
        1
    };
    let mut tune = set_channel(handle, asic_rev, hw_rev, txpwr_base_raw, channels_cal, active_ch)?;

    let mut buf = [0u8; RTL8187_MAX_RX];
    let total_start = Instant::now();
    let total_dur = Duration::from_secs(duration_sec.max(1));
    let mut last_hop = Instant::now();

    while total_start.elapsed() < total_dur {
        if fixed_channel == 0 && last_hop.elapsed() >= Duration::from_millis(dwell_ms) {
            last_hop = Instant::now();
            active_ch = if active_ch >= 13 { 1 } else { active_ch + 1 };
            tune = set_channel(handle, asic_rev, hw_rev, txpwr_base_raw, channels_cal, active_ch)?;
        }

        match handle.read_bulk(EP_BULK_RX, &mut buf, Duration::from_millis(90)) {
            Ok(n) => {
                let raw = &buf[..n];
                let Some(hdr) = parse_rx_hdr(raw) else {
                    continue;
                };
                if hdr.frame_len < 10 || hdr.frame_len + RTL8187B_RX_HDR_LEN > n {
                    continue;
                }
                let frame = &raw[..hdr.frame_len];
                let rt_hdr = build_radiotap_header(&hdr, tune.freq_mhz);
                let now = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default();
                let _ = pcap
                    .write_packet(now.as_secs() as u32, now.subsec_micros(), &rt_hdr, frame)
                    .map_err(|_| rusb::Error::Io)?;
            }
            Err(rusb::Error::Timeout) => continue,
            Err(e) => return Err(e),
        }
    }

    pcap.finish().map_err(|_| rusb::Error::Io)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pcap_global_header_is_valid_libpcap_radiotap() {
        let gh = build_pcap_global_header();
        assert_eq!(gh.len(), 24);
        assert_eq!(u32::from_le_bytes([gh[0], gh[1], gh[2], gh[3]]), 0xA1B2_C3D4);
        assert_eq!(u16::from_le_bytes([gh[4], gh[5]]), 2);
        assert_eq!(u16::from_le_bytes([gh[6], gh[7]]), 4);
        assert_eq!(u32::from_le_bytes([gh[16], gh[17], gh[18], gh[19]]), 65535);
        assert_eq!(u32::from_le_bytes([gh[20], gh[21], gh[22], gh[23]]), 127);
    }

    #[test]
    fn radiotap_header_layout_and_alignment() {
        let hdr = Rtl8187bRxHdr {
            flags: 0,
            frame_len: 120,
            rate_idx: 4, // OFDM 6 Mbps
            rate_mbps_x10: 60,
            crc32_err: false,
            icv_err: false,
            short_preamble: true,
            mac_time: 0x1122_3344_5566_7788,
            sq: 10,
            rssi_raw: 0x80,
            antenna: 1,
            agc: 90,
            signal_dbm: -31,
            flags2: 0,
            snr_long2end: 0,
            pwdb_g12: 0,
            fot: 0,
        };
        let rt = build_radiotap_header(&hdr, 2437);
        assert_eq!(rt.len(), 24);
        assert_eq!(rt[0], 0);
        assert_eq!(u16::from_le_bytes([rt[2], rt[3]]), 24);
        assert_eq!(u32::from_le_bytes([rt[4], rt[5], rt[6], rt[7]]), 0x0000_082F);
        assert_eq!(
            u64::from_le_bytes([rt[8], rt[9], rt[10], rt[11], rt[12], rt[13], rt[14], rt[15]]),
            0x1122_3344_5566_7788
        );
        assert_eq!(rt[16], RADIOTAP_F_FCS | RADIOTAP_F_SHORTPRE);
        assert_eq!(rt[17], 12); // 6.0 Mbps = 12 * 500 kbps
        assert_eq!(u16::from_le_bytes([rt[18], rt[19]]), 2437);
        assert_eq!(u16::from_le_bytes([rt[20], rt[21]]), RADIOTAP_CHAN_2GHZ | RADIOTAP_CHAN_OFDM);
        assert_eq!(rt[22] as i8, -31);
        assert_eq!(rt[23], 1);
    }
}
