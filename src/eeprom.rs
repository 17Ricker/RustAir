//! Modulo 2 — Driver Bit-Bang per EEPROM Seriale Microwire 93C46 / 93C56.
//!
//! Porting fedele e commentato di:
//! - `drivers/misc/eeprom/eeprom_93cx6.c` (protocollo seriale Microwire a 4 fili)
//! - `drivers/net/wireless/realtek/rtl818x/rtl8187/dev.c` (callback `rtl8187_eeprom_register_*`)
//!
//! La EEPROM non è mappata direttamente come indirizzi USB: i suoi 4 pin fisici
//! (`EEDO`, `EEDI`, `EESK`, `EECS`) sono collegati ai bit `0..3` del registro CSR
//! `EEPROM_CMD` (`0xFF50`). Questo modulo genera in software gli impulsi di clock
//! e i bit di comando per leggere tutte le 64 word a 16 bit (128 byte).

use crate::usb_io::{
    read_reg_u32, read_reg_u8, write_reg_u8, CSR_EEPROM_CMD, CSR_RCR, RTL818X_RCR_9356SEL,
};
use rusb::{DeviceHandle, UsbContext};
use std::thread;
use std::time::Duration;

/// Bit 0 (`0x01`): EEDO — Data Out (dalla EEPROM verso il chip / host)
pub const EEPROM_CMD_READ: u8 = 1 << 0;

/// Bit 1 (`0x02`): EEDI — Data In (dal chip / host verso la EEPROM)
pub const EEPROM_CMD_WRITE: u8 = 1 << 1;

/// Bit 2 (`0x04`): EESK — Serial Clock (fronte di salita campiona/spinge i bit)
pub const EEPROM_CMD_CK: u8 = 1 << 2;

/// Bit 3 (`0x08`): EECS — Chip Select (`1` attiva il chip EEPROM, `0` lo disattiva)
pub const EEPROM_CMD_CS: u8 = 1 << 3;

/// Bit [7:6] = `00` (`0x00`): Modalità operativa normale
pub const EEPROM_CMD_NORMAL: u8 = 0 << 6;

/// Bit [7:6] = `10` (`0x80`): Modalità programming/bit-banging per pilotare i pin manualmente
pub const EEPROM_CMD_PROGRAM: u8 = 2 << 6;

/// Opcode Microwire per l'operazione READ: start bit `1` + opcode `10` = `0b110` (`0x06`, 3 bit)
pub const PCI_EEPROM_READ_OPCODE: u16 = 0x06;
pub const PCI_EEPROM_WIDTH_OPCODE: u8 = 3;

/// Larghezza dell'indirizzo in bit per 93C46 (6 bit -> 64 word) vs 93C56 (8 bit -> 256 word)
pub const EEPROM_WIDTH_93C46: u8 = 6;
pub const EEPROM_WIDTH_93C56: u8 = 8;

/// Offset in word (16-bit) dentro la mappa EEPROM secondo `rtl8187.h`
pub const RTL8187_EEPROM_TXPWR_BASE: usize = 0x05;
pub const RTL8187_EEPROM_MAC_ADDR: usize = 0x07; // 3 word: 0x07..=0x09 (6 byte MAC)
pub const RTL8187_EEPROM_TXPWR_CHAN_1: usize = 0x16; // 3 word: canali 1..6 (2 ch per word)
pub const RTL8187_EEPROM_TXPWR_CHAN_6: usize = 0x1B; // Ch 11 nel byte basso (0x0A lo = Ch 12; 0x1C = Ch 13..14)
pub const RTL8187_EEPROM_TXPWR_CHAN_12_B: usize = 0x0A; // Byte basso = Ch 12 su RTL8187B
pub const RTL8187_EEPROM_TXPWR_CHAN_13_14_B: usize = 0x1C; // Word = Ch 13 (lo) + Ch 14 (hi) su RTL8187B
pub const RTL8187_EEPROM_SELECT_GPIO: usize = 0x3B;
pub const RTL8187_EEPROM_TXPWR_CHAN_4: usize = 0x3D; // 2 word: canali 7..10 (2 ch per word)

/// Pausa minima per rispettare il timing Microwire (10 µs come `udelay(10)` in `dev.c`)
const MICROWIRE_DELAY: Duration = Duration::from_micros(10);

/// Stato interno delle 4 linee Microwire durante una transazione bit-bang.
pub struct Eeprom93cx6<'a, T: UsbContext> {
    handle: &'a DeviceHandle<T>,
    pub chip_type: &'static str,
    pub addr_bits: u8,
    pub rcr_raw: u32,
    reg_data_in: bool,
    reg_data_out: bool,
    reg_data_clock: bool,
    reg_chip_select: bool,
}

impl<'a, T: UsbContext> Eeprom93cx6<'a, T> {
    /// Rileva automaticamente `93C46` vs `93C56` leggendo il bit `RTL818X_RCR_9356SEL` (`1 << 6`)
    /// dal registro `RCR` (`0xFF44`), proprio come fa `rtl8187_probe()` in `dev.c`.
    pub fn detect_and_new(handle: &'a DeviceHandle<T>) -> rusb::Result<Self> {
        let rcr_raw = read_reg_u32(handle, CSR_RCR)?;
        let is_9356 = (rcr_raw & RTL818X_RCR_9356SEL) != 0;

        let (chip_type, addr_bits) = if is_9356 {
            ("93C56", EEPROM_WIDTH_93C56)
        } else {
            ("93C46", EEPROM_WIDTH_93C46)
        };

        Ok(Self {
            handle,
            chip_type,
            addr_bits,
            rcr_raw,
            reg_data_in: false,
            reg_data_out: false,
            reg_data_clock: false,
            reg_chip_select: false,
        })
    }

    /// Legge lo stato attuale dei pin dal registro `EEPROM_CMD` (`0xFF50`)
    /// (equivalente di `rtl8187_eeprom_register_read`).
    fn reg_read(&mut self) -> rusb::Result<()> {
        let reg = read_reg_u8(self.handle, CSR_EEPROM_CMD)?;
        self.reg_data_in = (reg & EEPROM_CMD_WRITE) != 0;
        self.reg_data_out = (reg & EEPROM_CMD_READ) != 0;
        self.reg_data_clock = (reg & EEPROM_CMD_CK) != 0;
        self.reg_chip_select = (reg & EEPROM_CMD_CS) != 0;
        Ok(())
    }

    /// Scrive lo stato dei 4 pin in `EEPROM_CMD` (`0xFF50`) in modalità `PROGRAM` (`0x80`)
    /// (equivalente di `rtl8187_eeprom_register_write`).
    fn reg_write(&self) -> rusb::Result<()> {
        let mut reg = EEPROM_CMD_PROGRAM;
        if self.reg_data_in {
            reg |= EEPROM_CMD_WRITE;
        }
        if self.reg_data_out {
            reg |= EEPROM_CMD_READ;
        }
        if self.reg_data_clock {
            reg |= EEPROM_CMD_CK;
        }
        if self.reg_chip_select {
            reg |= EEPROM_CMD_CS;
        }
        write_reg_u8(self.handle, CSR_EEPROM_CMD, reg)?;
        thread::sleep(MICROWIRE_DELAY);
        Ok(())
    }

    fn pulse_high(&mut self) -> rusb::Result<()> {
        self.reg_data_clock = true;
        self.reg_write()?;
        thread::sleep(MICROWIRE_DELAY);
        Ok(())
    }

    fn pulse_low(&mut self) -> rusb::Result<()> {
        self.reg_data_clock = false;
        self.reg_write()?;
        thread::sleep(MICROWIRE_DELAY);
        Ok(())
    }

    /// Inizia la sequenza Microwire: alza `CS` (`EECS = 1`) e invia un primo colpo di clock.
    fn startup(&mut self) -> rusb::Result<()> {
        self.reg_read()?;
        self.reg_data_in = false;
        self.reg_data_out = false;
        self.reg_data_clock = false;
        self.reg_chip_select = true;
        self.reg_write()?;

        self.pulse_high()?;
        self.pulse_low()?;
        Ok(())
    }

    /// Invia `count` bit in ordine MSB-first sulla linea `EEDI` (`reg_data_in`).
    fn write_bits(&mut self, data: u16, count: u8) -> rusb::Result<()> {
        self.reg_read()?;
        self.reg_data_in = false;
        self.reg_data_out = false;

        for i in (0..count).rev() {
            self.reg_data_in = (data & (1u16 << i)) != 0;
            self.reg_write()?;
            self.pulse_high()?;
            self.pulse_low()?;
        }

        self.reg_data_in = false;
        self.reg_write()?;
        Ok(())
    }

    /// Legge `count` bit in ordine MSB-first dalla linea `EEDO` (`reg_data_out`).
    fn read_bits(&mut self, count: u8) -> rusb::Result<u16> {
        self.reg_read()?;
        self.reg_data_in = false;
        self.reg_data_out = false;

        let mut buf: u16 = 0;
        for i in (0..count).rev() {
            self.pulse_high()?;
            self.reg_read()?;
            self.reg_data_in = false;
            if self.reg_data_out {
                buf |= 1u16 << i;
            }
            self.pulse_low()?;
        }

        Ok(buf)
    }

    /// Termina la transazione abbassando `CS` (`EECS = 0`) con un impulso di clock finale.
    fn cleanup(&mut self) -> rusb::Result<()> {
        self.reg_read()?;
        self.reg_data_in = false;
        self.reg_chip_select = false;
        self.reg_write()?;

        self.pulse_high()?;
        self.pulse_low()?;
        Ok(())
    }

    /// Legge una singola word a 16 bit all'indirizzo `word` (`0..63` per 93C46)
    /// e ripristina `EEPROM_CMD_NORMAL` (`0x00`) alla fine.
    pub fn read_word(&mut self, word: u8) -> rusb::Result<u16> {
        self.startup()?;
        let command = (PCI_EEPROM_READ_OPCODE << self.addr_bits) | u16::from(word);
        self.write_bits(command, PCI_EEPROM_WIDTH_OPCODE + self.addr_bits)?;
        let data = self.read_bits(16)?;
        self.cleanup()?;

        // Ripristina la modalità normale sul controller EEPROM come fa dev.c
        write_reg_u8(self.handle, CSR_EEPROM_CMD, EEPROM_CMD_NORMAL)?;
        Ok(data)
    }

    /// Legge in sequenza `count` word (`0..count`) dalla EEPROM.
    pub fn dump_words(&mut self, count: usize) -> rusb::Result<Vec<u16>> {
        let mut words = Vec::with_capacity(count);
        for idx in 0..count {
            words.push(self.read_word(idx as u8)?);
        }
        Ok(words)
    }
}

/// Calibrazione potenza TX per singolo canale (1..14) estratta dalla EEPROM.
#[derive(Debug, Clone, Copy)]
pub struct ChannelTxPower {
    pub channel: u8,
    pub word_offset: usize,
    pub raw_byte: u8,
    pub cck_nibble: u8,
    pub ofdm_nibble: u8,
}

/// Struttura decodificata della EEPROM `93C46` di un RTL8187B.
#[derive(Debug, Clone)]
pub struct DecodedEeprom {
    pub id_word: u16,
    pub vendor_id: u16,
    pub product_id: u16,
    pub channel_plan: u8,
    pub eeprom_version: u8,
    pub txpwr_base_raw: u16,
    pub txpwr_base_cck: u8,
    pub txpwr_base_ofdm: u8,
    pub rf_chip_id: u8,
    pub mac: [u8; 6],
    pub select_gpio: u16,
    pub channels: Vec<ChannelTxPower>,
}

/// Decodifica il dump di 64 word secondo la mappa hardware RTL8187B (`rtl8187.h` / `dev.c`).
pub fn decode_eeprom(words: &[u16]) -> DecodedEeprom {
    let get = |idx: usize| -> u16 { *words.get(idx).unwrap_or(&0) };

    let id_word = get(0x00);
    let vendor_id = get(0x01);
    let product_id = get(0x02);
    let channel_plan = (get(0x03) & 0x00FF) as u8;
    let eeprom_version = (get(0x04) >> 8) as u8;

    let txpwr_base_raw = get(RTL8187_EEPROM_TXPWR_BASE);
    let txpwr_base_cck = (txpwr_base_raw & 0x0F) as u8;
    let txpwr_base_ofdm = ((txpwr_base_raw >> 4) & 0x0F) as u8;

    let rf_chip_id = (get(0x06) & 0x00FF) as u8;

    let mut mac = [0u8; 6];
    for w in 0..3 {
        let bytes = get(RTL8187_EEPROM_MAC_ADDR + w).to_le_bytes();
        mac[w * 2] = bytes[0];
        mac[w * 2 + 1] = bytes[1];
    }

    let select_gpio = get(RTL8187_EEPROM_SELECT_GPIO);

    // Mappa esatta per RTL8187B usata in `rtl8187/dev.c` (`rtl8187_probe`, L1522-1614):
    // - Ch  1..6 : word 0x16..0x18 (2 byte ciascuna)
    // - Ch  7..10: word 0x3D..0x3E (`TXPWR_CHAN_4`, 2 byte ciascuna)
    // - Ch 11    : byte basso di word 0x1B (`TXPWR_CHAN_6`)
    // - Ch 12    : byte basso di word 0x0A
    // - Ch 13..14: word 0x1C (lo = Ch 13, hi = Ch 14)
    let mut channels = Vec::with_capacity(14);
    let mut ch_num: u8 = 1;
    let push_byte = |list: &mut Vec<ChannelTxPower>, ch: &mut u8, word_offset: usize, raw: u8| {
        list.push(ChannelTxPower {
            channel: *ch,
            word_offset,
            raw_byte: raw,
            cck_nibble: raw & 0x0F,
            ofdm_nibble: (raw >> 4) & 0x0F,
        });
        *ch += 1;
    };
    let push_pair = |list: &mut Vec<ChannelTxPower>, ch: &mut u8, word_offset: usize| {
        let [lo, hi] = get(word_offset).to_le_bytes();
        push_byte(list, ch, word_offset, lo);
        push_byte(list, ch, word_offset, hi);
    };

    for i in 0..3 {
        push_pair(&mut channels, &mut ch_num, RTL8187_EEPROM_TXPWR_CHAN_1 + i);
    }
    for i in 0..2 {
        push_pair(&mut channels, &mut ch_num, RTL8187_EEPROM_TXPWR_CHAN_4 + i);
    }
    push_byte(
        &mut channels,
        &mut ch_num,
        RTL8187_EEPROM_TXPWR_CHAN_6,
        get(RTL8187_EEPROM_TXPWR_CHAN_6).to_le_bytes()[0],
    );
    push_byte(
        &mut channels,
        &mut ch_num,
        RTL8187_EEPROM_TXPWR_CHAN_12_B,
        get(RTL8187_EEPROM_TXPWR_CHAN_12_B).to_le_bytes()[0],
    );
    push_pair(&mut channels, &mut ch_num, RTL8187_EEPROM_TXPWR_CHAN_13_14_B);

    DecodedEeprom {
        id_word,
        vendor_id,
        product_id,
        channel_plan,
        eeprom_version,
        txpwr_base_raw,
        txpwr_base_cck,
        txpwr_base_ofdm,
        rf_chip_id,
        mac,
        select_gpio,
        channels,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decode_eeprom_rtl8187b_layout() {
        let mut words = [0u16; 64];
        words[0x00] = 0x8129;
        words[0x01] = 0x4608; // 0x0846 byte-swapped
        words[0x02] = 0x6042; // 0x4260 byte-swapped
        words[0x03] = 0x0002;
        words[0x07] = 0x1E02;
        words[0x08] = 0x002A;
        words[0x09] = 0x0100;
        words[0x0A] = 0x0C9A; // Ch 12 in low byte
        for i in 0..3 {
            words[0x16 + i] = 0x9A9A; // Ch 1..6
        }
        words[0x1B] = 0x009A; // Ch 11 in low byte
        words[0x1C] = 0x9A9A; // Ch 13..14
        words[0x3D] = 0x9A9A; // Ch 7..8
        words[0x3E] = 0x9A9A; // Ch 9..10

        let decoded = decode_eeprom(&words);
        assert_eq!(decoded.id_word, 0x8129);
        assert_eq!(decoded.mac, [0x02, 0x1E, 0x2A, 0x00, 0x00, 0x01]);
        assert_eq!(decoded.channels.len(), 14);
        for (idx, ch) in decoded.channels.iter().enumerate() {
            assert_eq!(ch.channel, (idx + 1) as u8);
            assert_eq!(ch.raw_byte, 0x9A);
            assert_eq!(ch.cck_nibble, 10);
            assert_eq!(ch.ofdm_nibble, 9);
        }
        assert_eq!(decoded.channels[10].word_offset, 0x1B);
        assert_eq!(decoded.channels[11].word_offset, 0x0A);
    }
}
