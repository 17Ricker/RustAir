//! Modulo 3 — Driver Radio & Baseband PHY per Realtek RTL8225z2 (`rtl8225.c`).
//!
//! Traduzione fedele in Rust user-space delle funzioni di calibrazione, tuning PLL
//! e controllo guadagno TX per il transceiver RF `RTL8225z2` montato su `RTL8187B`
//! (`rtl8225z2_b_rf_init`, `rtl8225z2_b_rf_set_tx_power`, `rtl8225_rf_set_channel`).
//!
//! Nota architetturale: la CPU/host non parla direttamente al chip RF su USB:
//! - I registri del demodulatore Baseband **OFDM / CCK** passano attraverso i 4 byte
//!   di `PHY[0..3]` (`0xFF7C..0xFF7F`) usando `rtl8187_write_phy`.
//! - I registri interni a 12 bit dell'integrato **RTL8225** (`0x00..0x0F`) passano via
//!   bus seriale a 3 fili pilotato o dal microcontrollore **8051 on-chip** (`wIndex = 0x8225`)
//!   oppure manualmente via **3-wire bit-banging** su `RFPinsOutput` (`0xFF80`).

use crate::eeprom::ChannelTxPower;
use crate::rtl8187b::HwRev;
use crate::usb_io::{
    read_reg_u16, read_reg_u32, read_reg_u8, write_reg_u16, write_reg_u32, write_reg_u8,
    write_rf_8051, CSR_PHY_BASE, CSR_RF_PINS_ENABLE, CSR_RF_PINS_OUTPUT, CSR_RF_PINS_SELECT,
    CSR_TX_ANTENNA, CSR_TX_CONF, CSR_TX_GAIN_CCK, CSR_TX_GAIN_OFDM, CSR_ATIM_WND,
    CSR_ATIMTR_INTERVAL, CSR_BEACON_INTERVAL, CSR_BEACON_INTERVAL_TIME, RTL818X_TX_CONF_LOOPBACK_MAC,
};
use rusb::{DeviceHandle, UsbContext};
use std::thread;
use std::time::Duration;

/// Parole PLL a 12 bit per il registro RF `0x07` sui canali 1..14 (2412..2484 MHz).
/// Sorgente kernel: `rtl8225.c` L366 (`rtl8225_chan[]`).
pub const RTL8225_CHAN: [u16; 14] = [
    0x085C, 0x08DC, 0x095C, 0x09DC, 0x0A5C, 0x0ADC, 0x0B5C,
    0x0BDC, 0x0C5C, 0x0CDC, 0x0D5C, 0x0DDC, 0x0E5C, 0x0F72,
];

/// Curva AGC a 128 livelli per RTL8225z2 (caricata in OFDM `0x0F` / `0x0E`).
const RTL8225Z2_AGC: [u8; 128] = [
    0x5e, 0x5e, 0x5e, 0x5e, 0x5d, 0x5b, 0x59, 0x57, 0x55, 0x53, 0x51, 0x4f,
    0x4d, 0x4b, 0x49, 0x47, 0x45, 0x43, 0x41, 0x3f, 0x3d, 0x3b, 0x39, 0x37,
    0x35, 0x33, 0x31, 0x2f, 0x2d, 0x2b, 0x29, 0x27, 0x25, 0x23, 0x21, 0x1f,
    0x1d, 0x1b, 0x19, 0x17, 0x15, 0x13, 0x11, 0x0f, 0x0d, 0x0b, 0x09, 0x07,
    0x05, 0x03, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01,
    0x01, 0x01, 0x01, 0x01, 0x19, 0x19, 0x19, 0x19, 0x19, 0x19, 0x19, 0x19,
    0x19, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x26, 0x27, 0x27, 0x28,
    0x28, 0x29, 0x2a, 0x2a, 0x2a, 0x2b, 0x2b, 0x2b, 0x2c, 0x2c, 0x2c, 0x2d,
    0x2d, 0x2d, 0x2d, 0x2e, 0x2e, 0x2e, 0x2e, 0x2f, 0x2f, 0x2f, 0x30, 0x30,
    0x31, 0x31, 0x31, 0x31, 0x31, 0x31, 0x31, 0x31, 0x31, 0x31, 0x31, 0x31,
    0x31, 0x31, 0x31, 0x31, 0x31, 0x31, 0x31, 0x31,
];

/// Inizializzazione dei 60 registri baseband OFDM (`0x00..0x3B`).
const RTL8225Z2_OFDM: [u8; 60] = [
    0x10, 0x0d, 0x01, 0x00, 0x14, 0xfb, 0xfb, 0x60,
    0x00, 0x60, 0x00, 0x00, 0x00, 0x5c, 0x00, 0x00,
    0x40, 0x00, 0x40, 0x00, 0x00, 0x00, 0xa8, 0x26,
    0x32, 0x33, 0x07, 0xa5, 0x6f, 0x55, 0xc8, 0xb3,
    0x0a, 0xe1, 0x2C, 0x8a, 0x86, 0x83, 0x34, 0x0f,
    0x4f, 0x24, 0x6f, 0xc2, 0x6b, 0x40, 0x80, 0x00,
    0xc0, 0xc1, 0x58, 0xf1, 0x00, 0xe4, 0x90, 0x3e,
    0x6d, 0x3c, 0xfb, 0x07,
];

/// Tabella di calibrazione filtri TX CCK per canali 1..13 (4 banchi da 8 byte).
const RTL8225Z2_TX_POWER_CCK: [u8; 32] = [
    0x36, 0x35, 0x2e, 0x25, 0x1c, 0x12, 0x09, 0x04,
    0x30, 0x2f, 0x29, 0x21, 0x19, 0x10, 0x08, 0x03,
    0x2b, 0x2a, 0x25, 0x1e, 0x16, 0x0e, 0x07, 0x03,
    0x26, 0x25, 0x21, 0x1b, 0x14, 0x0d, 0x06, 0x03,
];

/// Tabella speciale TX CCK per canale 14 (maschera spettrale Giappone).
const RTL8225Z2_TX_POWER_CCK_CH14: [u8; 32] = [
    0x36, 0x35, 0x2e, 0x1b, 0x00, 0x00, 0x00, 0x00,
    0x30, 0x2f, 0x29, 0x15, 0x00, 0x00, 0x00, 0x00,
    0x30, 0x2f, 0x29, 0x15, 0x00, 0x00, 0x00, 0x00,
    0x30, 0x2f, 0x29, 0x15, 0x00, 0x00, 0x00, 0x00,
];

/// Tabella gain lineare (`0..=35`) per `TX_GAIN_CCK` e `TX_GAIN_OFDM`.
const RTL8225Z2_TX_GAIN_CCK_OFDM: [u8; 36] = [
    0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b,
    0x0c, 0x0d, 0x0e, 0x0f, 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17,
    0x18, 0x19, 0x1a, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f, 0x20, 0x21, 0x22, 0x23,
];

/// Tabella LNA / VGA RX gain a 95 step caricata nei registri RF `0x01`/`0x02`.
const RTL8225Z2_RXGAIN: [u16; 95] = [
    0x0400, 0x0401, 0x0402, 0x0403, 0x0404, 0x0405, 0x0408, 0x0409,
    0x040a, 0x040b, 0x0502, 0x0503, 0x0504, 0x0505, 0x0540, 0x0541,
    0x0542, 0x0543, 0x0544, 0x0545, 0x0580, 0x0581, 0x0582, 0x0583,
    0x0584, 0x0585, 0x0588, 0x0589, 0x058a, 0x058b, 0x0643, 0x0644,
    0x0645, 0x0680, 0x0681, 0x0682, 0x0683, 0x0684, 0x0685, 0x0688,
    0x0689, 0x068a, 0x068b, 0x068c, 0x0742, 0x0743, 0x0744, 0x0745,
    0x0780, 0x0781, 0x0782, 0x0783, 0x0784, 0x0785, 0x0788, 0x0789,
    0x078a, 0x078b, 0x078c, 0x078d, 0x0790, 0x0791, 0x0792, 0x0793,
    0x0794, 0x0795, 0x0798, 0x0799, 0x079a, 0x079b, 0x079c, 0x079d,
    0x07a0, 0x07a1, 0x07a2, 0x07a3, 0x07a4, 0x07a5, 0x07a8, 0x07a9,
    0x03aa, 0x03ab, 0x03ac, 0x03ad, 0x03b0, 0x03b1, 0x03b2, 0x03b3,
    0x03b4, 0x03b5, 0x03b8, 0x03b9, 0x03ba, 0x03bb, 0x03bb,
];

/// Esito telemetrico di una sintonizzazione su canale 802.11b/g (2,4 GHz).
#[derive(Debug, Clone)]
pub struct ChannelTuneResult {
    pub channel: u8,
    pub freq_mhz: u16,
    pub pll_word: u16,
    pub tx_gain_cck: u8,
    pub tx_gain_ofdm: u8,
}

/// Calcola la frequenza centrale in MHz di un canale 802.11 nella banda ISM 2,4 GHz.
pub fn channel_to_freq_mhz(channel: u8) -> u16 {
    if channel == 14 {
        2484
    } else {
        2407 + (channel as u16) * 5
    }
}

/// Scrive un registro nel demodulatore baseband attraverso la finestra a 4 byte `PHY[0..3]` (`0xFF7C`).
/// Corrisponde a `rtl8187_write_phy` in `dev.c` L173-184.
pub fn write_phy<T: UsbContext>(
    handle: &DeviceHandle<T>,
    addr: u8,
    data: u32,
) -> rusb::Result<()> {
    let payload = (data << 8) | (addr as u32) | 0x80;
    write_reg_u8(handle, CSR_PHY_BASE + 3, ((payload >> 24) & 0xFF) as u8)?;
    write_reg_u8(handle, CSR_PHY_BASE + 2, ((payload >> 16) & 0xFF) as u8)?;
    write_reg_u8(handle, CSR_PHY_BASE + 1, ((payload >> 8) & 0xFF) as u8)?;
    write_reg_u8(handle, CSR_PHY_BASE, (payload & 0xFF) as u8)?;
    Ok(())
}

/// Scrive un registro PHY della sezione OFDM (`rtl8225.h` L29-33).
pub fn write_phy_ofdm<T: UsbContext>(
    handle: &DeviceHandle<T>,
    addr: u8,
    data: u32,
) -> rusb::Result<()> {
    write_phy(handle, addr, data)
}

/// Scrive un registro PHY della sezione CCK imponendo il bit `0x10000` (`rtl8225.h` L35-39).
pub fn write_phy_cck<T: UsbContext>(
    handle: &DeviceHandle<T>,
    addr: u8,
    data: u32,
) -> rusb::Result<()> {
    write_phy(handle, addr, data | 0x10000)
}

/// Invia una coppia `(addr, data_12bit)` all'RTL8225 via microcontrollore 8051 on-chip (`wIndex = 0x8225`).
/// Corrisponde a `rtl8225_write_8051` in `rtl8225.c` L158-195.
pub fn rtl8225_write_8051<T: UsbContext>(
    handle: &DeviceHandle<T>,
    addr: u8,
    data: u16,
) -> rusb::Result<()> {
    let mut reg80 = read_reg_u16(handle, CSR_RF_PINS_OUTPUT)?;
    let reg82 = read_reg_u16(handle, CSR_RF_PINS_ENABLE)?;
    let mut reg84 = read_reg_u16(handle, CSR_RF_PINS_SELECT)?;

    reg80 &= !(0x3 << 2);
    reg84 &= !0xF;

    write_reg_u16(handle, CSR_RF_PINS_ENABLE, reg82 | 0x0007)?;
    write_reg_u16(handle, CSR_RF_PINS_SELECT, reg84 | 0x0007)?;
    thread::sleep(Duration::from_micros(10));

    write_reg_u16(handle, CSR_RF_PINS_OUTPUT, reg80 | (1 << 2))?;
    thread::sleep(Duration::from_micros(2));
    write_reg_u16(handle, CSR_RF_PINS_OUTPUT, reg80)?;
    thread::sleep(Duration::from_micros(10));

    write_rf_8051(handle, addr, data)?;

    write_reg_u16(handle, CSR_RF_PINS_OUTPUT, reg80 | (1 << 2))?;
    thread::sleep(Duration::from_micros(10));
    write_reg_u16(handle, CSR_RF_PINS_OUTPUT, reg80 | (1 << 2))?;
    write_reg_u16(handle, CSR_RF_PINS_SELECT, reg84)?;
    Ok(())
}

/// Fallback software bit-bang su bus seriale 3-wire (`RFPinsOutput`) per ASIC rev 0 (`rtl8225.c` L115-156).
pub fn rtl8225_write_bitbang<T: UsbContext>(
    handle: &DeviceHandle<T>,
    addr: u8,
    data: u16,
) -> rusb::Result<()> {
    let bangdata: u32 = ((data as u32) << 4) | ((addr as u32) & 0xF);
    let reg80 = read_reg_u16(handle, CSR_RF_PINS_OUTPUT)? & 0xFFF3;
    let reg82 = read_reg_u16(handle, CSR_RF_PINS_ENABLE)?;

    write_reg_u16(handle, CSR_RF_PINS_ENABLE, reg82 | 0x0007)?;
    let reg84 = read_reg_u16(handle, CSR_RF_PINS_SELECT)?;
    write_reg_u16(handle, CSR_RF_PINS_SELECT, reg84 | 0x0007)?;
    thread::sleep(Duration::from_micros(10));

    write_reg_u16(handle, CSR_RF_PINS_OUTPUT, reg80 | (1 << 2))?;
    thread::sleep(Duration::from_micros(2));
    write_reg_u16(handle, CSR_RF_PINS_OUTPUT, reg80)?;
    thread::sleep(Duration::from_micros(10));

    for i in (0..16).rev() {
        let bit = ((bangdata >> i) & 1) as u16;
        let reg = reg80 | bit;

        if (i & 1) != 0 {
            write_reg_u16(handle, CSR_RF_PINS_OUTPUT, reg)?;
        }
        write_reg_u16(handle, CSR_RF_PINS_OUTPUT, reg | (1 << 1))?;
        write_reg_u16(handle, CSR_RF_PINS_OUTPUT, reg | (1 << 1))?;
        if (i & 1) == 0 {
            write_reg_u16(handle, CSR_RF_PINS_OUTPUT, reg)?;
        }
    }

    write_reg_u16(handle, CSR_RF_PINS_OUTPUT, reg80 | (1 << 2))?;
    thread::sleep(Duration::from_micros(10));
    write_reg_u16(handle, CSR_RF_PINS_OUTPUT, reg80 | (1 << 2))?;
    write_reg_u16(handle, CSR_RF_PINS_SELECT, reg84)?;
    Ok(())
}

/// Seleziona il backend hardware (`8051` per `asic_rev != 0`, `bitbang` altrimenti) e scrive sull'RTL8225.
pub fn rtl8225_write<T: UsbContext>(
    handle: &DeviceHandle<T>,
    asic_rev: u8,
    addr: u8,
    data: u16,
) -> rusb::Result<()> {
    if asic_rev != 0 {
        rtl8225_write_8051(handle, addr, data)
    } else {
        rtl8225_write_bitbang(handle, addr, data)
    }
}

/// Sequenza completa di inizializzazione radio & baseband per `RTL8187B + RTL8225z2`.
/// Corrisponde esattamente a `rtl8225z2_b_rf_init` (`rtl8225.c` L922-979).
pub fn rtl8225z2_b_rf_init<T: UsbContext>(
    handle: &DeviceHandle<T>,
    asic_rev: u8,
) -> rusb::Result<()> {
    const INIT_REGS: [(u8, u16); 16] = [
        (0x0, 0x0B7),
        (0x1, 0xEE0),
        (0x2, 0x44D),
        (0x3, 0x441),
        (0x4, 0x8C3),
        (0x5, 0xC72),
        (0x6, 0x0E6),
        (0x7, 0x82A),
        (0x8, 0x03F),
        (0x9, 0x335),
        (0xA, 0x9D4),
        (0xB, 0x7BB),
        (0xC, 0x850),
        (0xD, 0xCDF),
        (0xE, 0x02B),
        (0xF, 0x114),
    ];

    for (addr, val) in INIT_REGS {
        rtl8225_write(handle, asic_rev, addr, val)?;
    }

    rtl8225_write(handle, asic_rev, 0x0, 0x1B7)?;

    for (i, &gain) in RTL8225Z2_RXGAIN.iter().enumerate() {
        rtl8225_write(handle, asic_rev, 0x1, (i + 1) as u16)?;
        rtl8225_write(handle, asic_rev, 0x2, gain)?;
    }

    rtl8225_write(handle, asic_rev, 0x3, 0x080)?;
    rtl8225_write(handle, asic_rev, 0x5, 0x004)?;
    rtl8225_write(handle, asic_rev, 0x0, 0x0B7)?;
    rtl8225_write(handle, asic_rev, 0x2, 0xC4D)?;
    rtl8225_write(handle, asic_rev, 0x2, 0x44D)?;
    rtl8225_write(handle, asic_rev, 0x0, 0x2BF)?;

    write_reg_u8(handle, CSR_TX_GAIN_CCK, 0x03)?;
    write_reg_u8(handle, CSR_TX_GAIN_OFDM, 0x07)?;
    write_reg_u8(handle, CSR_TX_ANTENNA, 0x03)?;

    write_phy_ofdm(handle, 0x80, 0x12)?;
    for (i, &agc_val) in RTL8225Z2_AGC.iter().enumerate() {
        write_phy_ofdm(handle, 0x0F, agc_val as u32)?;
        write_phy_ofdm(handle, 0x0E, (0x80 + i) as u32)?;
        write_phy_ofdm(handle, 0x0E, 0)?;
    }
    write_phy_ofdm(handle, 0x80, 0x10)?;

    for (i, &ofdm_val) in RTL8225Z2_OFDM.iter().enumerate() {
        write_phy_ofdm(handle, i as u8, ofdm_val as u32)?;
    }

    write_phy_ofdm(handle, 0x97, 0x46)?;
    write_phy_ofdm(handle, 0xA4, 0xB6)?;
    write_phy_ofdm(handle, 0x85, 0xFC)?;
    write_phy_cck(handle, 0xC1, 0x88)?;

    Ok(())
}

/// Applica la calibrazione di potenza TX CCK/OFDM specifica del canale e della revisione silicio.
/// Corrisponde a `rtl8225z2_b_rf_set_tx_power` (`rtl8225.c` L674-748).
pub fn rtl8225z2_b_rf_set_tx_power<T: UsbContext>(
    handle: &DeviceHandle<T>,
    hw_rev: HwRev,
    txpwr_base_raw: u16,
    channels: &[ChannelTxPower],
    channel: u8,
) -> rusb::Result<(u8, u8)> {
    let ch_info = &channels[(channel as usize) - 1];
    let mut cck_power = ch_info.cck_nibble;
    let mut ofdm_power = ch_info.ofdm_nibble;

    cck_power += if hw_rev == HwRev::BvB { 0 } else { 7 };
    cck_power += (txpwr_base_raw & 0x0F) as u8;
    cck_power = cck_power.min(35);

    if ofdm_power > 15 {
        ofdm_power = if hw_rev == HwRev::BvB { 17 } else { 25 };
    } else {
        ofdm_power += if hw_rev == HwRev::BvB { 2 } else { 10 };
    }
    ofdm_power += ((txpwr_base_raw >> 4) & 0x0F) as u8;
    ofdm_power = ofdm_power.min(35);

    let table = if channel == 14 {
        &RTL8225Z2_TX_POWER_CCK_CH14
    } else {
        &RTL8225Z2_TX_POWER_CCK
    };

    let offset = if hw_rev == HwRev::BvB {
        if cck_power <= 6 {
            0
        } else if cck_power <= 11 {
            8
        } else {
            16
        }
    } else if cck_power <= 5 {
        0
    } else if cck_power <= 11 {
        8
    } else if cck_power <= 17 {
        16
    } else {
        24
    };

    for i in 0..8 {
        write_phy_cck(handle, 0x44 + (i as u8), table[offset + i] as u32)?;
    }

    let tx_gain_cck = RTL8225Z2_TX_GAIN_CCK_OFDM[cck_power as usize] << 1;
    write_reg_u8(handle, CSR_TX_GAIN_CCK, tx_gain_cck)?;
    thread::sleep(Duration::from_millis(1));

    let tx_gain_ofdm = RTL8225Z2_TX_GAIN_CCK_OFDM[ofdm_power as usize] << 1;
    write_reg_u8(handle, CSR_TX_GAIN_OFDM, tx_gain_ofdm)?;

    if hw_rev == HwRev::BvB {
        let val = if ofdm_power <= 11 { 0x60 } else { 0x5C };
        write_phy_ofdm(handle, 0x87, val)?;
        write_phy_ofdm(handle, 0x89, val)?;
    } else {
        let val = if ofdm_power <= 11 {
            0x5C
        } else if ofdm_power <= 17 {
            0x54
        } else {
            0x50
        };
        write_phy_ofdm(handle, 0x87, val)?;
        write_phy_ofdm(handle, 0x89, val)?;
    }
    thread::sleep(Duration::from_millis(1));

    // Readback di verifica dal registro reale su silicio
    let actual_cck = read_reg_u8(handle, CSR_TX_GAIN_CCK)?;
    let actual_ofdm = read_reg_u8(handle, CSR_TX_GAIN_OFDM)?;
    Ok((actual_cck, actual_ofdm))
}

/// Sintonizza la radio sul canale 802.11 desiderato (`1..=14`) proteggendo il MAC con `LOOPBACK_MAC`.
/// Corrisponde a `rtl8187_config` (`dev.c` L1166-1190) + `rtl8225_rf_set_channel` (`rtl8225.c` L986-1002).
pub fn set_channel<T: UsbContext>(
    handle: &DeviceHandle<T>,
    asic_rev: u8,
    hw_rev: HwRev,
    txpwr_base_raw: u16,
    channels: &[ChannelTxPower],
    channel: u8,
) -> rusb::Result<ChannelTuneResult> {
    assert!((1..=14).contains(&channel), "Canale Wi-Fi fuori range (1..=14): {channel}");
    let pll_word = RTL8225_CHAN[(channel as usize) - 1];

    // 1. Mette temporaneamente il MAC in loopback per evitare TX spurie mentre il PLL si aggancia
    let saved_tx_conf = read_reg_u32(handle, CSR_TX_CONF)?;
    write_reg_u32(handle, CSR_TX_CONF, saved_tx_conf | RTL818X_TX_CONF_LOOPBACK_MAC)?;

    // 2. Aggiorna i guadagni TX specifici per quel canale dalla EEPROM
    let (tx_gain_cck, tx_gain_ofdm) =
        rtl8225z2_b_rf_set_tx_power(handle, hw_rev, txpwr_base_raw, channels, channel)?;

    // 3. Programma il sintetizzatore di frequenza PLL nel registro RF 0x07
    rtl8225_write(handle, asic_rev, 0x07, pll_word)?;
    thread::sleep(Duration::from_millis(20));

    // 4. Ripristina TX_CONF e i timer beacon/ATIM standard
    write_reg_u32(handle, CSR_TX_CONF, saved_tx_conf)?;
    write_reg_u16(handle, CSR_ATIM_WND, 2)?;
    write_reg_u16(handle, CSR_ATIMTR_INTERVAL, 100)?;
    write_reg_u16(handle, CSR_BEACON_INTERVAL, 100)?;
    write_reg_u16(handle, CSR_BEACON_INTERVAL_TIME, 100)?;

    Ok(ChannelTuneResult {
        channel,
        freq_mhz: channel_to_freq_mhz(channel),
        pll_word,
        tx_gain_cck,
        tx_gain_ofdm,
    })
}

/// Spegne lo stadio transceiver `RTL8225` (`rtl8225_rf_stop` in `rtl8225.c` L981-984).
pub fn rtl8225_rf_stop<T: UsbContext>(handle: &DeviceHandle<T>, asic_rev: u8) -> rusb::Result<()> {
    rtl8225_write(handle, asic_rev, 0x04, 0x1F)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn channel_frequencies_match_ieee_80211_band() {
        assert_eq!(channel_to_freq_mhz(1), 2412);
        assert_eq!(channel_to_freq_mhz(6), 2437);
        assert_eq!(channel_to_freq_mhz(11), 2462);
        assert_eq!(channel_to_freq_mhz(13), 2472);
        assert_eq!(channel_to_freq_mhz(14), 2484);
    }

    #[test]
    fn rtl8225_pll_table_matches_kernel() {
        assert_eq!(RTL8225_CHAN.len(), 14);
        assert_eq!(RTL8225_CHAN[0], 0x085C);
        assert_eq!(RTL8225_CHAN[5], 0x0ADC);
        assert_eq!(RTL8225_CHAN[10], 0x0D5C);
        assert_eq!(RTL8225_CHAN[13], 0x0F72);
    }
}
