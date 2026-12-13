//! Modulo 3 — Inizializzazione MAC RTL8187B, Monitor Mode (`RX_CONF`) e TSF Timer.
//!
//! Porting fedele e commentato di:
//! - `rtl8187_probe` (rilevamento `asic_rev` a `0xFFFE` e `hw_rev` a `0xFFE1`)
//! - `rtl8187_set_anaparam` & `rtl8187_cmd_reset`
//! - `rtl8187b_init_hw` + `rtl8187b_reg_table` (85 scritture paginate su `PGSELECT` `0..3`)
//! - `rtl8187_start` & `rtl8187_configure_filter` (`RX_CONF` `0xFF44`)
//! - `rtl8187_get_tsf` (`TSFT` `0xFF18..0xFF1F`)

use crate::rf_rtl8225::{rtl8225_rf_stop, rtl8225z2_b_rf_init};
use crate::usb_io::{
    read_reg_u32, read_reg_u8, write_reg_u16, write_reg_u16_idx, write_reg_u32,
    write_reg_u32_idx, write_reg_u8, write_reg_u8_idx, CSR_ACM_CONTROL, CSR_ANAPARAM,
    CSR_ANAPARAM2, CSR_ANAPARAM3A, CSR_CMD, CSR_CONFIG1, CSR_CONFIG3, CSR_CONFIG4, CSR_CW_CONF,
    CSR_EEPROM_CMD, CSR_HSSI_PARA, CSR_INT_MASK, CSR_INT_MIG, CSR_MSR, CSR_PGSELECT,
    CSR_RESP_RATE, CSR_RF_PINS_ENABLE, CSR_RF_PINS_OUTPUT, CSR_RF_PINS_SELECT,
    CSR_RF_TIMING, CSR_RX_CONF, CSR_TID_AC_MAP, CSR_TSFT_HI, CSR_TSFT_LO, CSR_TX_AGC_CTL,
    CSR_TX_CONF, CSR_WPA_CONF, RETRY_COUNT, RTL818X_CMD_RESET, RTL818X_CMD_RX_ENABLE,
    RTL818X_CMD_TX_ENABLE, RTL818X_CONFIG3_ANAPARAM_WRITE, RTL818X_CONFIG4_VCOOFF,
    RTL818X_CW_CONF_PERPACKET_RETRY,
    RTL818X_EEPROM_CMD_CONFIG, RTL818X_EEPROM_CMD_LOAD, RTL818X_EEPROM_CMD_NORMAL,
    RTL818X_MSR_ENEDCA, RTL818X_R8187B_B, RTL818X_R8187B_D, RTL818X_R8187B_E,
    RTL818X_RX_CONF_BROADCAST, RTL818X_RX_CONF_BSSID, RTL818X_RX_CONF_CTRL,
    RTL818X_RX_CONF_DATA, RTL818X_RX_CONF_MGMT, RTL818X_RX_CONF_MONITOR, RTL818X_RX_CONF_NICMAC,
    RTL818X_RX_CONF_ONLYERLPKT, RTL818X_RX_CONF_RX_AUTORESETPHY,
    RTL818X_TX_AGC_CTL_FEEDBACK_ANT, RTL818X_TX_AGC_CTL_PERPACKET_ANTSEL,
    RTL818X_TX_AGC_CTL_PERPACKET_GAIN, RTL818X_TX_CONF_DISREQQSIZE, RTL818X_TX_CONF_HW_SEQNUM,
};
use rusb::{DeviceHandle, UsbContext};
use std::thread;
use std::time::Duration;

/// Costanti analogiche `ANAPARAM*` per l'accensione dello stadio RF su `RTL8187B + RTL8225`.
const RTL8187B_RTL8225_ANAPARAM_ON: u32 = 0x4509_0658;
const RTL8187B_RTL8225_ANAPARAM2_ON: u32 = 0x727F_3F52;
const RTL8187B_RTL8225_ANAPARAM3_ON: u8 = 0x00;

const RTL8187B_RTL8225_ANAPARAM_OFF: u32 = 0x5548_0658;
const RTL8187B_RTL8225_ANAPARAM2_OFF: u32 = 0x7200_3F50;
const RTL8187B_RTL8225_ANAPARAM3_OFF: u8 = 0x00;

/// Revisioni di silicio del chipset `RTL8187B` lette da `0xFFE1`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HwRev {
    BvB,
    BvD,
    BvE,
}

impl HwRev {
    pub fn as_str(&self) -> &'static str {
        match self {
            HwRev::BvB => "RTL8187BvB",
            HwRev::BvD => "RTL8187BvD",
            HwRev::BvE => "RTL8187BvE",
        }
    }
}

/// Tabella esatta delle 85 scritture su registri paginati `(offset_basso, valore, pagina_wIndex)`.
/// Sorgente kernel: `drivers/net/wireless/realtek/rtl818x/rtl8187/dev.c` (`rtl8187b_reg_table`).
pub const RTL8187B_REG_TABLE: &[(u8, u8, u8)] = &[
    (0xF0, 0x32, 0), (0xF1, 0x32, 0), (0xF2, 0x00, 0), (0xF3, 0x00, 0),
    (0xF4, 0x32, 0), (0xF5, 0x43, 0), (0xF6, 0x00, 0), (0xF7, 0x00, 0),
    (0xF8, 0x46, 0), (0xF9, 0xA4, 0), (0xFA, 0x00, 0), (0xFB, 0x00, 0),
    (0xFC, 0x96, 0), (0xFD, 0xA4, 0), (0xFE, 0x00, 0), (0xFF, 0x00, 0),

    (0x58, 0x4B, 1), (0x59, 0x00, 1), (0x5A, 0x4B, 1), (0x5B, 0x00, 1),
    (0x60, 0x4B, 1), (0x61, 0x09, 1), (0x62, 0x4B, 1), (0x63, 0x09, 1),
    (0xCE, 0x0F, 1), (0xCF, 0x00, 1), (0xF0, 0x4E, 1), (0xF1, 0x01, 1),
    (0xF2, 0x02, 1), (0xF3, 0x03, 1), (0xF4, 0x04, 1), (0xF5, 0x05, 1),
    (0xF6, 0x06, 0x01), (0xF7, 0x07, 1), (0xF8, 0x08, 1),

    (0x4E, 0x00, 2), (0x0C, 0x04, 2), (0x21, 0x61, 2), (0x22, 0x68, 2),
    (0x23, 0x6F, 2), (0x24, 0x76, 2), (0x25, 0x7D, 2), (0x26, 0x84, 2),
    (0x27, 0x8D, 2), (0x4D, 0x08, 2), (0x50, 0x05, 2), (0x51, 0xF5, 2),
    (0x52, 0x04, 2), (0x53, 0xA0, 2), (0x54, 0x1F, 2), (0x55, 0x23, 2),
    (0x56, 0x45, 2), (0x57, 0x67, 2), (0x58, 0x08, 2), (0x59, 0x08, 2),
    (0x5A, 0x08, 2), (0x5B, 0x08, 2), (0x60, 0x08, 2), (0x61, 0x08, 2),
    (0x62, 0x08, 2), (0x63, 0x08, 2), (0x64, 0xCF, 2),

    (0x5B, 0x40, 0), (0x84, 0x88, 0), (0x85, 0x24, 0), (0x88, 0x54, 0),
    (0x8B, 0xB8, 0), (0x8C, 0x07, 0), (0x8D, 0x00, 0), (0x94, 0x1B, 0),
    (0x95, 0x12, 0), (0x96, 0x00, 0), (0x97, 0x06, 0), (0x9D, 0x1A, 0),
    (0x9F, 0x10, 0), (0xB4, 0x22, 0), (0xBE, 0x80, 0), (0xDB, 0x00, 0),
    (0xEE, 0x00, 0), (0x4C, 0x00, 2),

    (0x9F, 0x00, 3), (0x8C, 0x01, 0), (0x8D, 0x10, 0), (0x8E, 0x08, 0),
    (0x8F, 0x00, 0),
];

/// Rileva `asic_rev` (`0xFFFE` su pagina 1) e `hw_rev` (`0xFFE1`), esattamente come `rtl8187_probe`.
pub fn detect_revisions<T: UsbContext>(handle: &DeviceHandle<T>) -> rusb::Result<(u8, HwRev)> {
    write_reg_u8(handle, CSR_EEPROM_CMD, RTL818X_EEPROM_CMD_CONFIG)?;
    let pg = read_reg_u8(handle, CSR_PGSELECT)? & !1;
    write_reg_u8(handle, CSR_PGSELECT, pg | 1)?;
    let asic_rev = read_reg_u8(handle, 0xFFFE)? & 0x03;
    write_reg_u8(handle, CSR_PGSELECT, pg)?;
    write_reg_u8(handle, CSR_EEPROM_CMD, RTL818X_EEPROM_CMD_NORMAL)?;

    let hw_rev = match read_reg_u8(handle, 0xFFE1)? {
        RTL818X_R8187B_B => HwRev::BvB,
        RTL818X_R8187B_D => HwRev::BvD,
        RTL818X_R8187B_E => HwRev::BvE,
        _ => HwRev::BvB,
    };
    Ok((asic_rev, hw_rev))
}

/// Scrive `ANAPARAM`, `ANAPARAM2`, `ANAPARAM3A` sbloccando `CONFIG3` in modalità `EEPROM_CMD_CONFIG`.
pub fn set_anaparam<T: UsbContext>(handle: &DeviceHandle<T>, rf_on: bool) -> rusb::Result<()> {
    let (anaparam, anaparam2, anaparam3) = if rf_on {
        (
            RTL8187B_RTL8225_ANAPARAM_ON,
            RTL8187B_RTL8225_ANAPARAM2_ON,
            RTL8187B_RTL8225_ANAPARAM3_ON,
        )
    } else {
        (
            RTL8187B_RTL8225_ANAPARAM_OFF,
            RTL8187B_RTL8225_ANAPARAM2_OFF,
            RTL8187B_RTL8225_ANAPARAM3_OFF,
        )
    };

    write_reg_u8(handle, CSR_EEPROM_CMD, RTL818X_EEPROM_CMD_CONFIG)?;
    let mut cfg3 = read_reg_u8(handle, CSR_CONFIG3)?;
    cfg3 |= RTL818X_CONFIG3_ANAPARAM_WRITE;
    write_reg_u8(handle, CSR_CONFIG3, cfg3)?;

    write_reg_u32(handle, CSR_ANAPARAM, anaparam)?;
    write_reg_u32(handle, CSR_ANAPARAM2, anaparam2)?;
    write_reg_u8(handle, CSR_ANAPARAM3A, anaparam3)?;

    cfg3 &= !RTL818X_CONFIG3_ANAPARAM_WRITE;
    write_reg_u8(handle, CSR_CONFIG3, cfg3)?;
    write_reg_u8(handle, CSR_EEPROM_CMD, RTL818X_EEPROM_CMD_NORMAL)?;
    Ok(())
}

/// Esegue il Soft Reset del MAC (`CMD` bit 4) seguito dal reload dei registri dalla EEPROM.
pub fn cmd_reset<T: UsbContext>(handle: &DeviceHandle<T>) -> rusb::Result<()> {
    let mut cmd = read_reg_u8(handle, CSR_CMD)?;
    cmd &= 1 << 1;
    cmd |= RTL818X_CMD_RESET;
    write_reg_u8(handle, CSR_CMD, cmd)?;

    let mut ok_reset = false;
    for _ in 0..10 {
        thread::sleep(Duration::from_millis(2));
        if (read_reg_u8(handle, CSR_CMD)? & RTL818X_CMD_RESET) == 0 {
            ok_reset = true;
            break;
        }
    }
    if !ok_reset {
        return Err(rusb::Error::Timeout);
    }

    write_reg_u8(handle, CSR_EEPROM_CMD, RTL818X_EEPROM_CMD_LOAD)?;
    let mut ok_eeprom = false;
    for _ in 0..10 {
        thread::sleep(Duration::from_millis(4));
        if (read_reg_u8(handle, CSR_EEPROM_CMD)? & RTL818X_EEPROM_CMD_CONFIG) == 0 {
            ok_eeprom = true;
            break;
        }
    }
    if !ok_eeprom {
        return Err(rusb::Error::Timeout);
    }
    Ok(())
}

/// Sequenza completa di inizializzazione hardware dell'RTL8187B + RF RTL8225z2 (`dev.c` L780-892).
pub fn rtl8187b_init_hw<T: UsbContext>(handle: &DeviceHandle<T>, asic_rev: u8) -> rusb::Result<()> {
    set_anaparam(handle, true)?;

    // Sequenza riduzione consumi PLL 8187B (~30 mA)
    write_reg_u8(handle, 0xFF61, 0x10)?;
    let reg62 = read_reg_u8(handle, 0xFF62)?;
    write_reg_u8(handle, 0xFF62, reg62 & !(1 << 5))?;
    write_reg_u8(handle, 0xFF62, reg62 | (1 << 5))?;

    cmd_reset(handle)?;
    set_anaparam(handle, true)?;

    // Abilita tutti i 12 data rate base (1M..54M) in BRSR (`0xFF34` su 8187B) e ARFR (`0xFFE0` pag 1)
    write_reg_u16(handle, CSR_RESP_RATE, 0x0FFF)?;
    let cw = read_reg_u8(handle, CSR_CW_CONF)? | RTL818X_CW_CONF_PERPACKET_RETRY;
    write_reg_u8(handle, CSR_CW_CONF, cw)?;

    write_reg_u16_idx(handle, 0xFFE0, 0x0FFF, 1)?;
    write_reg_u8_idx(handle, 0xFFE2, 0x00, 1)?;
    write_reg_u16_idx(handle, 0xFFD4, 0xFFFF, 1)?;

    write_reg_u8(handle, CSR_EEPROM_CMD, RTL818X_EEPROM_CMD_CONFIG)?;
    let cfg1 = read_reg_u8(handle, CSR_CONFIG1)?;
    write_reg_u8(handle, CSR_CONFIG1, (cfg1 & 0x3F) | 0x80)?;
    write_reg_u8(handle, CSR_EEPROM_CMD, RTL818X_EEPROM_CMD_NORMAL)?;

    write_reg_u8(handle, CSR_WPA_CONF, 0)?;

    // Applica le 85 scritture della tabella mac/phy paginata (pagine 0..3)
    for &(low_addr, val, page) in RTL8187B_REG_TABLE {
        write_reg_u8_idx(handle, 0xFF00 | (low_addr as u16), val, page)?;
    }

    write_reg_u16(handle, CSR_TID_AC_MAP, 0xFA50)?;
    write_reg_u16(handle, CSR_INT_MIG, 0)?;

    write_reg_u32_idx(handle, 0xFFF0, 0, 1)?;
    write_reg_u32_idx(handle, 0xFFF4, 0, 1)?;
    write_reg_u8_idx(handle, 0xFFF8, 0, 1)?;

    write_reg_u32(handle, CSR_RF_TIMING, 0x0000_4001)?;
    write_reg_u16_idx(handle, 0xFF72, 0x569A, 2)?; // RFSW_CTRL

    write_reg_u16(handle, CSR_RF_PINS_OUTPUT, 0x0480)?;
    write_reg_u16(handle, CSR_RF_PINS_SELECT, 0x2488)?;
    write_reg_u16(handle, CSR_RF_PINS_ENABLE, 0x1FFF)?;
    thread::sleep(Duration::from_millis(100));

    // Inizializza il frontend radio RTL8225z2 + tabelle AGC/OFDM/CCK
    rtl8225z2_b_rf_init(handle, asic_rev)?;

    // Abilita motori TX + RX (`0x0C`) e maschera interrupt
    write_reg_u8(handle, CSR_CMD, RTL818X_CMD_TX_ENABLE | RTL818X_CMD_RX_ENABLE)?;
    write_reg_u16(handle, CSR_INT_MASK, 0xFFFF)?;

    // Sequenza di calibrazione analogica finale (`0xFE40..0xFE42` e pagina 3 `RFSW`)
    write_reg_u8(handle, 0xFE41, 0xF4)?;
    write_reg_u8(handle, 0xFE40, 0x00)?;
    write_reg_u8(handle, 0xFE42, 0x00)?;
    write_reg_u8(handle, 0xFE42, 0x01)?;
    write_reg_u8(handle, 0xFE40, 0x0F)?;
    write_reg_u8(handle, 0xFE42, 0x00)?;
    write_reg_u8(handle, 0xFE42, 0x01)?;

    let reg_db = read_reg_u8(handle, 0xFFDB)?;
    write_reg_u8(handle, 0xFFDB, reg_db | (1 << 2))?;
    write_reg_u16_idx(handle, 0xFF72, 0x59FA, 3)?;
    write_reg_u16_idx(handle, 0xFF74, 0x59D2, 3)?;
    write_reg_u16_idx(handle, 0xFF76, 0x59D2, 3)?;
    write_reg_u16_idx(handle, 0xFF78, 0x19FA, 3)?;
    write_reg_u16_idx(handle, 0xFF7A, 0x19FA, 3)?;
    write_reg_u16_idx(handle, 0xFF7C, 0x00D0, 3)?;
    write_reg_u8(handle, 0xFF61, 0x00)?;
    write_reg_u8_idx(handle, 0xFF80, 0x0F, 1)?;
    write_reg_u8_idx(handle, 0xFF83, 0x03, 1)?;
    write_reg_u8(handle, 0xFFDA, 0x10)?;
    write_reg_u8_idx(handle, 0xFF4D, 0x08, 2)?;

    write_reg_u32(handle, CSR_HSSI_PARA, 0x0600_321B)?;
    write_reg_u16_idx(handle, 0xFFEC, 0x0800, 1)?;

    write_reg_u8(handle, CSR_ACM_CONTROL, 0)?;
    write_reg_u8(handle, CSR_MSR, RTL818X_MSR_ENEDCA)?;
    Ok(())
}

/// Configura i registri `RX_CONF` (`0xFF44`), `TX_AGC_CTL` e `TX_CONF` in Monitor Mode passivo.
/// Ritorna il valore riletto dall'hardware su `RX_CONF`.
pub fn enable_monitor_mode<T: UsbContext>(handle: &DeviceHandle<T>) -> rusb::Result<u32> {
    let rx_conf = RTL818X_RX_CONF_MONITOR
        | RTL818X_RX_CONF_NICMAC
        | RTL818X_RX_CONF_BROADCAST
        | RTL818X_RX_CONF_DATA
        | RTL818X_RX_CONF_CTRL
        | RTL818X_RX_CONF_MGMT
        | RTL818X_RX_CONF_BSSID
        | (7 << 13) // RX FIFO threshold NONE
        | (7 << 10) // MAX RX DMA
        | RTL818X_RX_CONF_RX_AUTORESETPHY
        | RTL818X_RX_CONF_ONLYERLPKT;

    write_reg_u32(handle, CSR_RX_CONF, rx_conf)?;

    let mut tx_agc = read_reg_u8(handle, CSR_TX_AGC_CTL)?;
    tx_agc &= !(RTL818X_TX_AGC_CTL_PERPACKET_GAIN
        | RTL818X_TX_AGC_CTL_PERPACKET_ANTSEL
        | RTL818X_TX_AGC_CTL_FEEDBACK_ANT);
    write_reg_u8(handle, CSR_TX_AGC_CTL, tx_agc)?;

    let tx_conf = RTL818X_TX_CONF_HW_SEQNUM
        | RTL818X_TX_CONF_DISREQQSIZE
        | (RETRY_COUNT << 8)
        | RETRY_COUNT
        | (7 << 21);
    write_reg_u32(handle, CSR_TX_CONF, tx_conf)?;

    read_reg_u32(handle, CSR_RX_CONF)
}

/// Legge il timer hardware TSF (Timing Synchronization Function) a 64 bit in microsecondi (`0xFF18..0xFF1F`).
pub fn read_tsft_u64<T: UsbContext>(handle: &DeviceHandle<T>) -> rusb::Result<u64> {
    let lo = read_reg_u32(handle, CSR_TSFT_LO)? as u64;
    let hi = read_reg_u32(handle, CSR_TSFT_HI)? as u64;
    Ok((hi << 32) | lo)
}

/// Spegne ordinatamente motori RX/TX, transceiver RTL8225z2, stadi analogici e VCO.
/// Corrisponde a `rtl8187_stop` in `dev.c` L1033-1054.
pub fn rtl8187b_stop<T: UsbContext>(handle: &DeviceHandle<T>, asic_rev: u8) -> rusb::Result<()> {
    write_reg_u16(handle, CSR_INT_MASK, 0)?;

    let mut cmd = read_reg_u8(handle, CSR_CMD)?;
    cmd &= !(RTL818X_CMD_TX_ENABLE | RTL818X_CMD_RX_ENABLE);
    write_reg_u8(handle, CSR_CMD, cmd)?;

    rtl8225_rf_stop(handle, asic_rev)?;
    set_anaparam(handle, false)?;

    write_reg_u8(handle, CSR_EEPROM_CMD, RTL818X_EEPROM_CMD_CONFIG)?;
    let cfg4 = read_reg_u8(handle, CSR_CONFIG4)?;
    write_reg_u8(handle, CSR_CONFIG4, cfg4 | RTL818X_CONFIG4_VCOOFF)?;
    write_reg_u8(handle, CSR_EEPROM_CMD, RTL818X_EEPROM_CMD_NORMAL)?;
    Ok(())
}
