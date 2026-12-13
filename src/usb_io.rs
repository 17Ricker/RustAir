#![allow(dead_code)]

//! Modulo I/O USB a basso livello per Realtek RTL8187B (`0x0846:0x4260`).
//!
//! Traduzione user-space delle macro e funzioni `rtl818x_ioread*_idx` /
//! `rtl818x_iowrite*_idx` definite in:
//! `drivers/net/wireless/realtek/rtl818x/rtl8187/rtl8187.h` e `rtl8225.c`.
//!
//! Ogni lettura/scrittura CSR usa un singolo **Control Transfer** su EP0 con
//! `bRequest = 0x05`, `wValue = indirizzo_registro (es. 0xFF44)`, e
//! `wIndex = page & 0x03` per selezionare una delle 4 pagine di registri.
//! Per la programmazione rapida del chip RF RTL8225 via microcontrollore 8051
//! integrato, `wIndex` assume invece il valore speciale `0x8225`.

use rusb::{DeviceHandle, UsbContext};
use std::time::Duration;

/// Vendor ID USB di NETGEAR, Inc.
pub const VID_NETGEAR: u16 = 0x0846;

/// Product ID USB della chiavetta NETGEAR WG111v3 (chipset Realtek RTL8187B).
pub const PID_WG111V3: u16 = 0x4260;

/// `bmRequestType` IN Vendor Device:
/// bit7=1 (Device-to-Host), bit[6:5]=10 (Vendor), bit[4:0]=00000 (Device) -> `0xC0`
pub const RTL8187_REQT_READ: u8 = 0xC0;

/// `bmRequestType` OUT Vendor Device:
/// bit7=0 (Host-to-Device), bit[6:5]=10 (Vendor), bit[4:0]=00000 (Device) -> `0x40`
pub const RTL8187_REQT_WRITE: u8 = 0x40;

/// `bRequest` standard usato da Realtek per leggere/scrivere i registri CSR via EP0.
pub const RTL8187_REQ_GET_REG: u8 = 0x05;
pub const RTL8187_REQ_SET_REG: u8 = 0x05;

/// `wIndex` speciale per inviare registri RF RTL8225 tramite l'8051 on-chip (`rtl8225_write_8051`).
pub const RTL8225_8051_WINDEX: u16 = 0x8225;

// --- Mappa registri CSR (`struct rtl818x_csr` a partire dalla base `0xFF00`) ---

pub const CSR_MAC_BASE: u16 = 0xFF00; // IDR0..IDR5 (6 byte indirizzo MAC)
pub const CSR_MAR0: u16 = 0xFF08; // Multicast Address Register low (32-bit)
pub const CSR_MAR1: u16 = 0xFF0C; // Multicast Address Register high (32-bit)
pub const CSR_TSFT_LO: u16 = 0xFF18; // Timing Synchronization Function Timer [31:0] (µs)
pub const CSR_TSFT_HI: u16 = 0xFF1C; // Timing Synchronization Function Timer [63:32]
pub const CSR_BRSR: u16 = 0xFF2C; // Basic Rate Set Register (16-bit)
pub const CSR_RESP_RATE: u16 = 0xFF34; // Basic Rate Set su 8187B / ACK rate
pub const CSR_CMD: u16 = 0xFF37; // Command Register (TX_ENABLE, RX_ENABLE, RESET)
pub const CSR_INT_MASK: u16 = 0xFF3C; // Interrupt Mask (16-bit)
pub const CSR_TX_CONF: u16 = 0xFF40; // Transmit Configuration Register (32-bit)
pub const CSR_RX_CONF: u16 = 0xFF44; // Receive Configuration Register (32-bit)
pub const CSR_RCR: u16 = CSR_RX_CONF; // Alias usato nel Modulo 2
pub const CSR_EEPROM_CMD: u16 = 0xFF50; // EEPROM & Config Mode Command Register (8-bit)
pub const CSR_CONFIG1: u16 = 0xFF52; // Configuration Register 1
pub const CSR_ANAPARAM: u16 = 0xFF54; // Analog Parameter 1 (32-bit)
pub const CSR_MSR: u16 = 0xFF58; // Media Status Register (link mode & ENEDCA)
pub const CSR_CONFIG3: u16 = 0xFF59; // Configuration Register 3 (abilita scrittura ANAPARAM)
pub const CSR_CONFIG4: u16 = 0xFF5A; // Configuration Register 4 (POWEROFF / VCOOFF)
pub const CSR_PGSELECT: u16 = 0xFF5E; // Page Select Register (0..3 per registri estesi)
pub const CSR_ANAPARAM2: u16 = 0xFF60; // Analog Parameter 2 (32-bit)
pub const CSR_BEACON_INTERVAL: u16 = 0xFF70;
pub const CSR_ATIM_WND: u16 = 0xFF72;
pub const CSR_BEACON_INTERVAL_TIME: u16 = 0xFF74;
pub const CSR_ATIMTR_INTERVAL: u16 = 0xFF76;
pub const CSR_PHY_BASE: u16 = 0xFF7C; // Baseband PHY[0..3] (`0xFF7C..=0xFF7F`)
pub const CSR_RF_PINS_OUTPUT: u16 = 0xFF80; // `RFPinsOutput` (16-bit, bus 3-wire verso RF)
pub const CSR_RF_PINS_ENABLE: u16 = 0xFF82; // `RFPinsEnable` (16-bit, direction/output enable)
pub const CSR_RF_PINS_SELECT: u16 = 0xFF84; // `RFPinsSelect` (16-bit, mux SW vs HW)
pub const CSR_RF_PINS_INPUT: u16 = 0xFF86; // `RFPinsInput` (16-bit, lettura linea SD/SDO)
pub const CSR_RF_PARA: u16 = 0xFF88; // `RF_PARA` (32-bit)
pub const CSR_RF_TIMING: u16 = 0xFF8C; // `RF_TIMING` (32-bit)
pub const CSR_HSSI_PARA: u16 = 0xFF94; // Host Serial Interface Parameter (32-bit)
pub const CSR_TX_AGC_CTL: u16 = 0xFF9C; // Per-packet TX gain / antenna control
pub const CSR_TX_GAIN_CCK: u16 = 0xFF9D; // Guadagno TX modulazione CCK (802.11b)
pub const CSR_TX_GAIN_OFDM: u16 = 0xFF9E; // Guadagno TX modulazione OFDM (802.11g)
pub const CSR_TX_ANTENNA: u16 = 0xFF9F; // Selezione antenna TX
pub const CSR_WPA_CONF: u16 = 0xFFB0; // Hardware WEP/WPA security engine config
pub const CSR_CW_CONF: u16 = 0xFFBC; // Contention Window / Retry config
pub const CSR_ACM_CONTROL: u16 = 0xFFBF; // WMM Admission Control
pub const CSR_INT_MIG: u16 = 0xFFE2; // Interrupt Mitigation
pub const CSR_TID_AC_MAP: u16 = 0xFFE8; // QoS TID to AC mapping
pub const CSR_ANAPARAM3A: u16 = 0xFFEE; // Analog Parameter 3 (8-bit su RTL8187B)
pub const CSR_TALLY_SEL: u16 = 0xFFFC;

// --- Maschere bit di `CMD` (`0xFF37`) ---
pub const RTL818X_CMD_TX_ENABLE: u8 = 1 << 2;
pub const RTL818X_CMD_RX_ENABLE: u8 = 1 << 3;
pub const RTL818X_CMD_RESET: u8 = 1 << 4;

// --- Maschere bit di `EEPROM_CMD` (`0xFF50`) ---
pub const RTL818X_EEPROM_CMD_NORMAL: u8 = 0 << 6;
pub const RTL818X_EEPROM_CMD_LOAD: u8 = 1 << 6;
pub const RTL818X_EEPROM_CMD_PROGRAM: u8 = 2 << 6;
pub const RTL818X_EEPROM_CMD_CONFIG: u8 = 3 << 6;

// --- Maschere bit di `CONFIG3` (`0xFF59`), `CONFIG4` (`0xFF5A`) e `CW_CONF` (`0xFFBC`) ---
pub const RTL818X_CONFIG3_ANAPARAM_WRITE: u8 = 1 << 6;
pub const RTL818X_CONFIG4_VCOOFF: u8 = 1 << 7;
pub const RTL818X_CW_CONF_PERPACKET_RETRY: u8 = 1 << 1;

// --- Maschere bit di `MSR` (`0xFF58`) e `TX_AGC_CTL` (`0xFF9C`) ---
pub const RTL818X_MSR_NO_LINK: u8 = 0 << 2;
pub const RTL818X_MSR_ENEDCA: u8 = 4 << 2;
pub const RTL818X_TX_AGC_CTL_PERPACKET_GAIN: u8 = 1 << 0;
pub const RTL818X_TX_AGC_CTL_PERPACKET_ANTSEL: u8 = 1 << 1;
pub const RTL818X_TX_AGC_CTL_FEEDBACK_ANT: u8 = 1 << 2;

// --- Maschere bit di `TX_CONF` (`0xFF40`) ---
pub const RTL818X_TX_CONF_LOOPBACK_MAC: u32 = 1 << 17;
pub const RTL818X_TX_CONF_DISREQQSIZE: u32 = 1 << 28;
pub const RTL818X_TX_CONF_HW_SEQNUM: u32 = 1 << 30;
pub const RETRY_COUNT: u32 = 7;

// --- Maschere bit di `RX_CONF` (`0xFF44`) ---
/// Bit 0 (`0x00000001`): `AAP` — Accept All Packets (promiscuous / monitor frames)
pub const RTL818X_RX_CONF_MONITOR: u32 = 1 << 0;
/// Bit 1 (`0x00000002`): `APM` — Accept Physical Match (frames destinati al nostro MAC)
pub const RTL818X_RX_CONF_NICMAC: u32 = 1 << 1;
/// Bit 2 (`0x00000004`): `AM` — Accept Multicast
pub const RTL818X_RX_CONF_MULTICAST: u32 = 1 << 2;
/// Bit 3 (`0x00000008`): `AB` — Accept Broadcast
pub const RTL818X_RX_CONF_BROADCAST: u32 = 1 << 3;
/// Bit 5 (`0x00000020`): `AICV/ACRC32` — Accetta anche pacchetti con FCS/CRC errato
pub const RTL818X_RX_CONF_FCS: u32 = 1 << 5;
/// Bit 6 (`0x00000040`): `9356SEL` — Seleziona 93C56 (1) invece di 93C46 (0)
pub const RTL818X_RCR_9356SEL: u32 = 1 << 6;
/// Bit 18 (`0x00040000`): Accetta 802.11 Data frames
pub const RTL818X_RX_CONF_DATA: u32 = 1 << 18;
/// Bit 19 (`0x00080000`): Accetta 802.11 Control frames (ACK, RTS, CTS, BlockAck)
pub const RTL818X_RX_CONF_CTRL: u32 = 1 << 19;
/// Bit 20 (`0x00100000`): Accetta 802.11 Management frames (Beacon, Probe, Auth, Assoc)
pub const RTL818X_RX_CONF_MGMT: u32 = 1 << 20;
/// Bit 21 (`0x00200000`): Filtra in base ad Addr3
pub const RTL818X_RX_CONF_ADDR3: u32 = 1 << 21;
/// Bit 22 (`0x00400000`): Power Management filtering
pub const RTL818X_RX_CONF_PM: u32 = 1 << 22;
/// Bit 23 (`0x00800000`): `CBSSID` — Check BSSID
pub const RTL818X_RX_CONF_BSSID: u32 = 1 << 23;
/// Bit 28 (`0x10000000`): Auto-reset PHY su errore RX
pub const RTL818X_RX_CONF_RX_AUTORESETPHY: u32 = 1 << 28;
/// Bit 31 (`0x80000000`): Accetta solo Early Packet / preamble valido
pub const RTL818X_RX_CONF_ONLYERLPKT: u32 = 1 << 31;

/// Maschere revisioni hardware lette dal registro `0xFFE1` su RTL8187B (`rtl8187_probe`)
pub const RTL818X_R8187B_B: u8 = 0;
pub const RTL818X_R8187B_D: u8 = 1;
pub const RTL818X_R8187B_E: u8 = 2;

/// Timeout standard usato dal driver Linux (`500 ms`) per i control transfer USB.
pub const USB_TIMEOUT: Duration = Duration::from_millis(500);

/// Legge 1 byte (8-bit) dal registro CSR `addr` sulla pagina `idx & 0x03`.
pub fn read_reg_u8_idx<T: UsbContext>(
    handle: &DeviceHandle<T>,
    addr: u16,
    idx: u8,
) -> rusb::Result<u8> {
    let mut buf = [0u8; 1];
    let n = handle.read_control(
        RTL8187_REQT_READ,
        RTL8187_REQ_GET_REG,
        addr,
        (idx & 0x03) as u16,
        &mut buf,
        USB_TIMEOUT,
    )?;
    if n != 1 {
        return Err(rusb::Error::Pipe);
    }
    Ok(buf[0])
}

/// Legge 1 byte (8-bit) dal registro CSR `addr` sulla pagina 0 (`wIndex = 0`).
pub fn read_reg_u8<T: UsbContext>(handle: &DeviceHandle<T>, addr: u16) -> rusb::Result<u8> {
    read_reg_u8_idx(handle, addr, 0)
}

/// Legge 2 byte (16-bit Little-Endian) dal registro CSR `addr` sulla pagina `idx & 0x03`.
pub fn read_reg_u16_idx<T: UsbContext>(
    handle: &DeviceHandle<T>,
    addr: u16,
    idx: u8,
) -> rusb::Result<u16> {
    let mut buf = [0u8; 2];
    let n = handle.read_control(
        RTL8187_REQT_READ,
        RTL8187_REQ_GET_REG,
        addr,
        (idx & 0x03) as u16,
        &mut buf,
        USB_TIMEOUT,
    )?;
    if n != 2 {
        return Err(rusb::Error::Pipe);
    }
    Ok(u16::from_le_bytes(buf))
}

/// Legge 2 byte (16-bit Little-Endian) dal registro CSR `addr` sulla pagina 0 (`wIndex = 0`).
pub fn read_reg_u16<T: UsbContext>(handle: &DeviceHandle<T>, addr: u16) -> rusb::Result<u16> {
    read_reg_u16_idx(handle, addr, 0)
}

/// Legge 4 byte (32-bit Little-Endian) dal registro CSR `addr` sulla pagina `idx & 0x03`.
pub fn read_reg_u32_idx<T: UsbContext>(
    handle: &DeviceHandle<T>,
    addr: u16,
    idx: u8,
) -> rusb::Result<u32> {
    let mut buf = [0u8; 4];
    let n = handle.read_control(
        RTL8187_REQT_READ,
        RTL8187_REQ_GET_REG,
        addr,
        (idx & 0x03) as u16,
        &mut buf,
        USB_TIMEOUT,
    )?;
    if n != 4 {
        return Err(rusb::Error::Pipe);
    }
    Ok(u32::from_le_bytes(buf))
}

/// Legge 4 byte (32-bit Little-Endian) dal registro CSR `addr` sulla pagina 0 (`wIndex = 0`).
pub fn read_reg_u32<T: UsbContext>(handle: &DeviceHandle<T>, addr: u16) -> rusb::Result<u32> {
    read_reg_u32_idx(handle, addr, 0)
}

/// Scrive 1 byte (8-bit) nel registro CSR `addr` sulla pagina `idx & 0x03`.
pub fn write_reg_u8_idx<T: UsbContext>(
    handle: &DeviceHandle<T>,
    addr: u16,
    val: u8,
    idx: u8,
) -> rusb::Result<()> {
    let buf = [val];
    let n = handle.write_control(
        RTL8187_REQT_WRITE,
        RTL8187_REQ_SET_REG,
        addr,
        (idx & 0x03) as u16,
        &buf,
        USB_TIMEOUT,
    )?;
    if n != 1 {
        return Err(rusb::Error::Pipe);
    }
    Ok(())
}

/// Scrive 1 byte (8-bit) nel registro CSR `addr` sulla pagina 0 (`wIndex = 0`).
pub fn write_reg_u8<T: UsbContext>(
    handle: &DeviceHandle<T>,
    addr: u16,
    val: u8,
) -> rusb::Result<()> {
    write_reg_u8_idx(handle, addr, val, 0)
}

/// Scrive 2 byte (16-bit Little-Endian) nel registro CSR `addr` sulla pagina `idx & 0x03`.
pub fn write_reg_u16_idx<T: UsbContext>(
    handle: &DeviceHandle<T>,
    addr: u16,
    val: u16,
    idx: u8,
) -> rusb::Result<()> {
    let buf = val.to_le_bytes();
    let n = handle.write_control(
        RTL8187_REQT_WRITE,
        RTL8187_REQ_SET_REG,
        addr,
        (idx & 0x03) as u16,
        &buf,
        USB_TIMEOUT,
    )?;
    if n != 2 {
        return Err(rusb::Error::Pipe);
    }
    Ok(())
}

/// Scrive 2 byte (16-bit Little-Endian) nel registro CSR `addr` sulla pagina 0 (`wIndex = 0`).
pub fn write_reg_u16<T: UsbContext>(
    handle: &DeviceHandle<T>,
    addr: u16,
    val: u16,
) -> rusb::Result<()> {
    write_reg_u16_idx(handle, addr, val, 0)
}

/// Scrive 4 byte (32-bit Little-Endian) nel registro CSR `addr` sulla pagina `idx & 0x03`.
pub fn write_reg_u32_idx<T: UsbContext>(
    handle: &DeviceHandle<T>,
    addr: u16,
    val: u32,
    idx: u8,
) -> rusb::Result<()> {
    let buf = val.to_le_bytes();
    let n = handle.write_control(
        RTL8187_REQT_WRITE,
        RTL8187_REQ_SET_REG,
        addr,
        (idx & 0x03) as u16,
        &buf,
        USB_TIMEOUT,
    )?;
    if n != 4 {
        return Err(rusb::Error::Pipe);
    }
    Ok(())
}

/// Scrive 4 byte (32-bit Little-Endian) nel registro CSR `addr` sulla pagina 0 (`wIndex = 0`).
pub fn write_reg_u32<T: UsbContext>(
    handle: &DeviceHandle<T>,
    addr: u16,
    val: u32,
) -> rusb::Result<()> {
    write_reg_u32_idx(handle, addr, val, 0)
}

/// Scrive un registro a 12 bit sul chip RF RTL8225 tramite il bridge 8051 on-chip (`wIndex = 0x8225`).
pub fn write_rf_8051<T: UsbContext>(
    handle: &DeviceHandle<T>,
    addr: u8,
    data: u16,
) -> rusb::Result<()> {
    let buf = data.to_le_bytes();
    let n = handle.write_control(
        RTL8187_REQT_WRITE,
        RTL8187_REQ_SET_REG,
        addr as u16,
        RTL8225_8051_WINDEX,
        &buf,
        USB_TIMEOUT,
    )?;
    if n != 2 {
        return Err(rusb::Error::Pipe);
    }
    Ok(())
}
