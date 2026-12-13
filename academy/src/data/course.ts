import snapshotJson from "./hardware-snapshot.json";
import usbIoRaw from "../../../src/usb_io.rs?raw";
import eepromRaw from "../../../src/eeprom.rs?raw";
import mainRsRaw from "../../../src/main.rs?raw";
import rtl8187bRaw from "../../../src/rtl8187b.rs?raw";
import rfRtl8225Raw from "../../../src/rf_rtl8225.rs?raw";
import rx80211Raw from "../../../src/rx_80211.rs?raw";
import pcapRadiotapRaw from "../../../src/pcap_radiotap.rs?raw";
import liveServerRaw from "../../../src/live_server.rs?raw";
import limaSandboxRaw from "../../../sandbox/lima-sandbox.yaml?raw";
import usbSandboxPyRaw from "../../../scripts/usb_sandbox.py?raw";
import type { HardwareSnapshot, ModuleDef } from "./types";

export const SNAPSHOT = snapshotJson as HardwareSnapshot;

// Controlli di integrità sui dati reali letti dall'hardware WG111v3
console.assert(
  SNAPSHOT.eepromWords.length === 0 || SNAPSHOT.eepromWords.length === 64,
  "La EEPROM 93C46 deve contenere 64 word da 16 bit"
);
console.assert(
  SNAPSHOT.csrMac === SNAPSHOT.decoded.mac,
  "Il MAC letto nei registri CSR (0xFF00..0xFF05) deve coincidere con la EEPROM"
);

export function describeEepromWord(index: number, word: number): {
  category: string;
  label: string;
  detail: string;
} {
  const lo = word & 0xff;
  const hi = (word >> 8) & 0xff;
  const ascii = [hi, lo]
    .map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : "."))
    .join("");

  if (index === 0x00) {
    return {
      category: "signature",
      label: "ID Code Word (Firma EEPROM)",
      detail:
        word === 0x8129
          ? "Valore 0x8129 valido: il silicio RTL8187B riconosce la EEPROM al boot e carica automaticamente VID, PID e MAC."
          : `Valore 0x${word.toString(16).toUpperCase().padStart(4, "0")}.`,
    };
  }
  if (index === 0x01) {
    const swapped = ((lo << 8) | hi).toString(16).toUpperCase().padStart(4, "0");
    return {
      category: "vidpid",
      label: "USB Vendor ID (VID)",
      detail: `Word 0x${word.toString(16).toUpperCase().padStart(4, "0")} -> byte-swapped 0x${swapped} (NETGEAR, Inc.).`,
    };
  }
  if (index === 0x02) {
    const swapped = ((lo << 8) | hi).toString(16).toUpperCase().padStart(4, "0");
    return {
      category: "vidpid",
      label: "USB Product ID (PID)",
      detail: `Word 0x${word.toString(16).toUpperCase().padStart(4, "0")} -> byte-swapped 0x${swapped} (WG111v3).`,
    };
  }
  if (index === 0x03) {
    return {
      category: "rf",
      label: "Channel Plan (Regione RF)",
      detail: `Byte basso 0x${lo.toString(16).toUpperCase().padStart(2, "0")}: mappa dei canali regolatori 2,4 GHz consentiti.`,
    };
  }
  if (index === 0x04) {
    return {
      category: "rf",
      label: "EEPROM Version",
      detail: `Byte alto 0x${hi.toString(16).toUpperCase().padStart(2, "0")}: revisione mappa parametri Realtek.`,
    };
  }
  if (index === 0x05) {
    return {
      category: "rf",
      label: "RTL8187_EEPROM_TXPWR_BASE",
      detail: `Base TX Power: CCK nibble=${lo & 0x0f}, OFDM nibble=${(lo >> 4) & 0x0f}.`,
    };
  }
  if (index === 0x06) {
    return {
      category: "rf",
      label: "RF Chip ID",
      detail: `Byte basso 0x${lo.toString(16).toUpperCase().padStart(2, "0")}: identifica il frontend radio 2,4 GHz (RTL8225).`,
    };
  }
  if (index >= 0x07 && index <= 0x09) {
    const pairIdx = index - 0x07;
    return {
      category: "mac",
      label: `MAC Address (byte ${pairIdx * 2}..${pairIdx * 2 + 1})`,
      detail: `Little-Endian bytes [0x${lo.toString(16).toUpperCase().padStart(2, "0")}, 0x${hi.toString(16).toUpperCase().padStart(2, "0")}] caricati in IDR${pairIdx * 2}..IDR${pairIdx * 2 + 1}.`,
    };
  }
  if (index === 0x0a) {
    return {
      category: "channels",
      label: "TX Power Canale 12 (solo RTL8187B)",
      detail: `Ch 12: byte basso 0x${lo.toString(16).toUpperCase().padStart(2, "0")} (CCK=${lo & 0xf}, OFDM=${(lo >> 4) & 0xf}). Il byte alto non è usato per la calibrazione.`,
    };
  }
  if (index >= 0x16 && index <= 0x18) {
    const firstCh = 1 + (index - 0x16) * 2;
    return {
      category: "channels",
      label: `TX Power Canali ${firstCh}–${firstCh + 1}`,
      detail: `Ch ${firstCh}: raw 0x${lo.toString(16).toUpperCase().padStart(2, "0")} (CCK=${lo & 0xf}, OFDM=${(lo >> 4) & 0xf}) · Ch ${firstCh + 1}: raw 0x${hi.toString(16).toUpperCase().padStart(2, "0")} (CCK=${hi & 0xf}, OFDM=${(hi >> 4) & 0xf}).`,
    };
  }
  if (index === 0x1b) {
    return {
      category: "channels",
      label: "TX Power Canale 11 (RTL8187B)",
      detail: `Ch 11: byte basso 0x${lo.toString(16).toUpperCase().padStart(2, "0")} (CCK=${lo & 0xf}, OFDM=${(lo >> 4) & 0xf}). Su RTL8187B il byte alto 0x${hi.toString(16).toUpperCase().padStart(2, "0")} viene ignorato.`,
    };
  }
  if (index === 0x1c) {
    const firstCh = 13;
    return {
      category: "channels",
      label: `TX Power Canali ${firstCh}–${firstCh + 1}`,
      detail: `Ch ${firstCh}: raw 0x${lo.toString(16).toUpperCase().padStart(2, "0")} (CCK=${lo & 0xf}, OFDM=${(lo >> 4) & 0xf}) · Ch ${firstCh + 1}: raw 0x${hi.toString(16).toUpperCase().padStart(2, "0")} (CCK=${hi & 0xf}, OFDM=${(hi >> 4) & 0xf}).`,
    };
  }
  if (index >= 0x1d && index <= 0x30) {
    return {
      category: "strings",
      label: "USB String Descriptor (ASCII)",
      detail: `Caratteri ASCII memorizzati nella EEPROM: "${ascii}" (Manufacturer / Product string).`,
    };
  }
  if (index === 0x3b) {
    return {
      category: "rf",
      label: "RTL8187_EEPROM_SELECT_GPIO",
      detail: "Configurazione GPIO hardware (RF kill / LED).",
    };
  }
  if (index >= 0x3d && index <= 0x3e) {
    const firstCh = 7 + (index - 0x3d) * 2;
    return {
      category: "channels",
      label: `TX Power Canali ${firstCh}–${firstCh + 1}`,
      detail: `Ch ${firstCh}: raw 0x${lo.toString(16).toUpperCase().padStart(2, "0")} (CCK=${lo & 0xf}, OFDM=${(lo >> 4) & 0xf}) · Ch ${firstCh + 1}: raw 0x${hi.toString(16).toUpperCase().padStart(2, "0")} (CCK=${hi & 0xf}, OFDM=${(hi >> 4) & 0xf}).`,
    };
  }
  return {
    category: "other",
    label: "Tabella calibrazione / Riservato",
    detail: `Byte Little-Endian [0x${lo.toString(16).toUpperCase().padStart(2, "0")}, 0x${hi.toString(16).toUpperCase().padStart(2, "0")}] (ASCII "${ascii}").`,
  };
}

export const MODULES: ModuleDef[] = [
  {
    id: "overview",
    shortTitle: "Panoramica",
    title: "Percorso Driver RTL8187B",
    subtitle:
      "Telemetria dal vivo della NETGEAR WG111v3 in rtl8187-sandbox e stato del corso interattivo in 7 moduli.",
    status: "done",
    statusLabel: "Hardware attivo",
    summary: "Cruscotto hardware reale e mappa completa dei 7 moduli del progetto.",
    keywords: ["panoramica", "wg111v3", "rtl8187b", "0846:4260", "telemetria", "eeprom"],
    lessons: [],
  },
  {
    id: "modulo-0",
    shortTitle: "Modulo 0 · Fondamenti",
    title: "Fondamenti da zero: User-Space, USB 2.0 e Rust",
    subtitle:
      "Architettura privilegi CPU, descrittori USB, anatomia RTL8187B e primitive Rust per parlare con l'hardware.",
    status: "done",
    statusLabel: "Completato",
    summary:
      "Kernel vs user-space, USB 2.0 Host-Centric, Setup Packet EP0, trucco 0xFF00 e basi di Rust hardware.",
    keywords: [
      "kernel",
      "user-space",
      "usb 2.0",
      "control transfer",
      "bulk transfer",
      "0xc0",
      "0x40",
      "little-endian",
      "bitwise",
      "raii",
    ],
    lessons: [
      {
        title: "1. Kernel Space vs User-Space su macOS e nella Sandbox",
        paragraphs: [
          "Un programma applicativo gira in user-space (livello CPU EL0 su ARM64): non può toccare direttamente la memoria fisica o i controller USB senza passare dalle API del sistema operativo. Un driver kernel gira in EL1 con accesso totale, ma un singolo errore di puntatore causa un Kernel Panic.",
          "La NETGEAR WG111v3 dichiara sull'interfaccia 0 la classe 0xFF (Vendor Specific). Poiché macOS moderno non possiede kext per l'RTL8187B e nella nostra sandbox Linux abbiamo messo in blacklist il modulo kernel rtl8187, l'interfaccia resta libera e reclamabile da un normale processo Rust tramite libusb / rusb.",
        ],
        bullets: [
          "Zero kernel extension (kext) e zero riavvii: se il codice Rust va in errore, termina solo il processo.",
          "Portabilità reale: la stessa libreria rusb/libusb compila identica sia dentro la sandbox Linux sia su Apple Silicon.",
        ],
      },
      {
        title: "2. Protocollo USB 2.0: bus Host-Centric ed Endpoint",
        paragraphs: [
          "L'USB è un bus comandato esclusivamente dall'host: una periferica non può mai trasmettere di propria iniziativa. Il controller host interroga il bus a microframe di 125 microsecondi (480 Mbps High-Speed).",
          "Ogni trasferimento indirizza un Endpoint: buffer hardware dentro l'RTL8187B. Il bit 7 (0x80) dell'indirizzo indica la direzione vista dall'Host: IN (Device -> Host) oppure OUT (Host -> Device). L'Endpoint 0 (EP0) è bidirezionale e gestisce i Control Transfer.",
        ],
        bullets: [
          "Control Transfer (EP0): Setup Packet di 8 byte (bmRequestType, bRequest, wValue, wIndex, wLength) per leggere o scrivere registri.",
          "Bulk Transfer (EP 0x83, 0x04..0x0C): streaming veloce con CRC e ritrasmissione hardware per i frame Wi-Fi.",
        ],
      },
      {
        title: "3. Dentro l'RTL8187B e il trucco Linux 0xFF00",
        paragraphs: [
          "Il chip integra PHY/SIE USB 2.0, un microcontrollore 8051 in Mask ROM non riscrivibile, il processore MAC/Baseband 802.11b/g, il transceiver RF RTL8225 a 2,4 GHz e una EEPROM seriale 93C46 esterna.",
          "Nei driver PCI i registri CSR sono in memoria fisica; su USB il driver Linux rtl8187/dev.c imposta priv->map = (struct rtl818x_csr *)0xFF00 e traduce ogni lettura/scrittura in un Control Transfer su EP0 con bRequest = 0x05 e wValue = indirizzo registro.",
        ],
        codeSnippet: {
          caption: "Traduzione da accesso registro C (rtl8187.h) a Control Transfer USB",
          code: `// Linux kernel: drivers/net/wireless/realtek/rtl818x/rtl8187/rtl8187.h
#define RTL8187_REQT_READ   0xC0  // IN (0x80) | Vendor (0x40) | Device (0x00)
#define RTL8187_REQ_GET_REG 0x05

usb_control_msg(udev, usb_rcvctrlpipe(udev, 0),
                RTL8187_REQ_GET_REG, RTL8187_REQT_READ,
                (unsigned long)addr, idx & 0x03, &val, sizeof(val), HZ / 2);`,
        },
      },
      {
        title: "4. Rust per l'Hardware: tipi esatti, Endianness e Bitwise",
        paragraphs: [
          "Quando parliamo con registri e bus binari, ogni bit conta. Rust fornisce interi a larghezza fissa (u8, u16, u32) e metodi espliciti per convertire byte Little-Endian (u16::from_le_bytes, u32::from_le_bytes) usati da ARM64, USB, RTL8187B e frame 802.11.",
          "Gli operatori bitwise (& maschera, | accende bit, << sposta, ! inverte) permettono di isolare singoli flag come il bit 6 di RCR o pilotare i 4 pin fisici della EEPROM, mentre il tratto Drop rilascia automaticamente l'interfaccia USB alla chiusura.",
        ],
      },
    ],
    quiz: [
      {
        id: "m0-q1",
        question: "Cosa indica il valore bmRequestType = 0xC0 in un USB Control Transfer?",
        options: [
          "Trasferimento Standard dal Device all'Host su un Endpoint Bulk",
          "Trasferimento Vendor IN (Device -> Host) indirizzato al Device",
          "Trasferimento Vendor OUT (Host -> Device) indirizzato all'Interfaccia 0",
          "Trasferimento Interrupt per leggere la tastiera HID",
        ],
        correctIndex: 1,
        explanation:
          "0xC0 = 0b1100_0000: bit 7 = 1 (IN: Device -> Host), bit 6..5 = 10 (Vendor request), bit 4..0 = 00000 (Destinatario: Device).",
      },
      {
        id: "m0-q2",
        question: "Perché sul tuo Mac e nella sandbox possiamo reclamare l'interfaccia 0 della WG111v3 senza scrivere un kext?",
        options: [
          "Perché la WG111v3 usa classe 0xFF (Vendor Specific) e nessun driver kernel la blocca",
          "Perché libusb disabilita automaticamente SIP su macOS",
          "Perché i dispositivi Wi-Fi usano la classe standard USB HID 0x03",
          "Perché l'endpoint EP0 bypassa sempre il kernel",
        ],
        correctIndex: 0,
        explanation:
          "Senza un driver kernel attaccato all'interfaccia Vendor Specific (0xFF), il sistema operativo lascia il controllo disponibile in user-space a libusb/rusb.",
      },
      {
        id: "m0-q3",
        question: "In Little-Endian, come viene rappresentato il valore a 16 bit 0x0846 in un array di 2 byte?",
        options: ["[0x08, 0x46]", "[0x46, 0x08]", "[0x80, 0x64]", "[0x00, 0x46]"],
        correctIndex: 1,
        explanation:
          "In Little-Endian il byte meno significativo (0x46) viene memorizzato per primo all'indirizzo più basso, seguito dal byte più significativo (0x08).",
      },
    ],
  },
  {
    id: "modulo-1",
    shortTitle: "Modulo 1 · Sandbox & CSR",
    title: "Sandbox QEMU, Passthrough QMP e Registri CSR",
    subtitle:
      "Collegamento fisico Periferica -> Sandbox, ispezione dei 9 endpoint reali e lettura di IDR0..IDR5 (0xFF00..0xFF05).",
    status: "done",
    statusLabel: "Verificato su HW",
    summary:
      "Isolamento Lima/QEMU via usb-host QMP, blacklist rtl8187, udev MODE=0666 e primi Control Transfer.",
    keywords: [
      "lima",
      "qemu",
      "qmp",
      "usb-host",
      "xhci",
      "udev",
      "blacklist",
      "endpoint",
      "0x83",
      "0xff00",
      "idr0",
    ],
    lessons: [
      {
        title: "1. Perché Lima + QEMU (vmType: qemu) per il collegamento Periferica -> Sandbox",
        paragraphs: [
          "Apple Virtualization.framework (vz) non supporta il passthrough generico di dispositivi USB 0xFF. Il backend QEMU di Lima invece emula un controller USB 3/2 xHCI (-device qemu-xhci,id=usb-bus) ed espone il socket Unix QMP (~/.lima/rtl8187-sandbox/qmp.sock).",
          "Lo script scripts/usb_sandbox.py invia su quel socket il comando JSON device_add (driver usb-host, vendorid 2118, productid 16992) collegando a caldo la WG111v3 fisica dentro Ubuntu ARM64 come Device 002 su Bus 001.",
        ],
      },
      {
        title: "2. Isolamento del MacBook e puro User-Space nella Sandbox",
        paragraphs: [
          "In sandbox/lima-sandbox.yaml montiamo solo la cartella del progetto (/workspace/rtl8187-macos-rs), lasciando la tua Home del MacBook completamente isolata. Gli artefatti di compilazione Cargo restano nel disco virtuale (/var/tmp/rtl8187-target).",
          "Dentro la sandbox, /etc/modprobe.d/blacklist-rtl8187.conf impedisce al kernel Linux di caricare il driver rtl8187, mentre la regola udev 99-rtl8187-userspace.rules assegna permessi 0666 al nodo USB 0846:4260 per compilare ed eseguire senza sudo.",
        ],
      },
      {
        title: "3. I 9 Endpoint reali e la lettura di IDR0..IDR5",
        paragraphs: [
          "Ispezionando l'interfaccia 0 via rusb abbiamo confermato 9 endpoint Bulk da 512 byte: due endpoint IN (0x83 principale per i pacchetti Wi-Fi RX, 0x89 secondario) e sette endpoint OUT (0x04..0x07, 0x0A..0x0C) per le diverse code di trasmissione QoS/management.",
          "Leggendo poi i 6 byte 0xFF00..=0xFF05 con read_reg_u8 (bRequest=0x05, bmRequestType=0xC0), il chip ha risposto esattamente con 02:1E:2A:00:00:01.",
        ],
      },
    ],
    codeSources: [
      {
        id: "usb_io",
        label: "src/usb_io.rs",
        path: "src/usb_io.rs",
        description: "Wrapper USB Control Transfer (u8, u16, u32) e costanti registri CSR RTL8187B.",
        content: usbIoRaw,
      },
      {
        id: "lima",
        label: "sandbox/lima-sandbox.yaml",
        path: "sandbox/lima-sandbox.yaml",
        description: "Definizione VM QEMU isolata, blacklist kernel rtl8187, regola udev e toolchain.",
        content: limaSandboxRaw,
      },
      {
        id: "qmp",
        label: "scripts/usb_sandbox.py",
        path: "scripts/usb_sandbox.py",
        description: "Client Python QMP per attach/detach della WG111v3 sulla porta virtuale usb-bus.0.",
        content: usbSandboxPyRaw,
      },
    ],
    quiz: [
      {
        id: "m1-q1",
        question: "Perché nello script QMP usb_sandbox.py passiamo vendorid=2118 e productid=16992 anziché stringhe esadecimali '0x0846'?",
        options: [
          "Perché JSON standard non supporta letterali esadecimali e QOM/QMP si aspetta interi uint32 in base 10",
          "Perché QEMU converte automaticamente tutti i numeri in ottale",
          "Perché 2118 è il numero di porta USB fisica del MacBook",
          "Perché libusb accetta solo PID multipli di 16",
        ],
        correctIndex: 0,
        explanation:
          "0x0846 = 2118 e 0x4260 = 16992 in base 10: a livello di protocollo JSON su QMP socket, le proprietà numeriche di device_add vanno inviate come numeri interi JSON.",
      },
      {
        id: "m1-q2",
        question: "Quale endpoint Bulk della WG111v3 trasporta i frame 802.11 ricevuti dall'antenna verso l'host?",
        options: ["0x04 OUT", "0x83 IN", "0x0A OUT", "0x00 EP0"],
        correctIndex: 1,
        explanation:
          "Il bit 7 attivo (0x80) indica direzione IN (Device -> Host): l'endpoint 0x83 (Bulk IN, 512 B) è la pipe principale RX dell'RTL8187B.",
      },
      {
        id: "m1-q3",
        question: "Cosa verifica la lettura dei registri CSR 0xFF00..=0xFF05 (IDR0..IDR5)?",
        options: [
          "Che il microcontrollore ha caricato dalla EEPROM il MAC 02:1E:2A:00:00:01 e che i Control Transfer funzionano",
          "La potenza del segnale RSSI dell'ultimo pacchetto ricevuto",
          "Il canale Wi-Fi impostato su rtl8225",
          "La versione del kernel Ubuntu nella sandbox",
        ],
        correctIndex: 0,
        explanation:
          "All'accensione l'RTL8187B copia il MAC dalla EEPROM 93C46 nei registri IDR0..IDR5 (0xFF00..0xFF05): leggerli conferma il canale EP0.",
      },
    ],
  },
  {
    id: "modulo-2",
    shortTitle: "Modulo 2 · EEPROM 93C46",
    title: "Bit-Banging EEPROM 93C46 via EEPROM_CMD",
    subtitle:
      "Protocollo seriale Microwire a 4 fili su 0xFF50, rilevamento via RCR (0xFF44) e dump completo dei 128 byte reali.",
    status: "done",
    statusLabel: "Verificato su HW",
    summary:
      "Rilevamento 93C46 vs 93C56 da RCR_9356SEL, clock software EECS/EESK/EEDI/EEDO e decodifica mappa WG111v3.",
    keywords: [
      "eeprom",
      "93c46",
      "93c56",
      "microwire",
      "bit-bang",
      "eeprom_cmd",
      "0xff50",
      "0xff44",
      "rcr",
      "0x8129",
      "txpwr",
    ],
    lessons: [
      {
        title: "1. Perché la EEPROM non è mappata a indirizzi USB diretti",
        paragraphs: [
          "Sulla scheda della WG111v3 è saldato un minuscolo integrato di memoria non volatile seriale 93C46 da 1 Kbit (organizzato in 64 word da 16 bit = 128 byte). Questo chip memorizza firma 0x8129, VID/PID, stringhe USB, MAC permanente e calibrazioni RF.",
          "Il controller RTL8187B collega i 4 pin fisici della EEPROM ai bit 0..3 del registro CSR EEPROM_CMD (0xFF50). Quando impostiamo i bit [7:6] su PROGRAM (0x80), possiamo muovere manualmente i fili elettrici da software: questa tecnica si chiama bit-banging.",
        ],
        bullets: [
          "Bit 0 (0x01) EEDO — Data Out: legge il bit inviato dalla EEPROM verso il nostro driver.",
          "Bit 1 (0x02) EEDI — Data In: invia opcode (110) e indirizzo (6 bit) verso la EEPROM.",
          "Bit 2 (0x04) EESK — Serial Clock: ogni fronte alto/basso fa avanzare il registro a scorrimento interno.",
          "Bit 3 (0x08) EECS — Chip Select: alto (1) per tutta la durata della lettura, poi basso (0) in cleanup.",
        ],
      },
      {
        title: "2. Rilevamento automatico 93C46 vs 93C56 via RCR (0xFF44)",
        paragraphs: [
          "Prima di iniziare a leggere, dobbiamo sapere quanti bit è largo l'indirizzo nella EEPROM: 6 bit per la 93C46 (64 word) oppure 8 bit per la 93C56 (256 word). Sbagliare ampiezza farebbe leggere dati spostati di 2 bit!",
          "Proprio come fa rtl8187_probe() in dev.c, leggiamo il registro 32-bit Little-Endian RCR all'indirizzo 0xFF44 e controlliamo il bit 6 (RTL818X_RCR_9356SEL = 1 << 6). Sulla tua WG111v3 RCR vale 0x00000001 -> bit 6 = 0 -> chip confermato 93C46 a 6 bit.",
        ],
      },
      {
        title: "3. Anatomia di una transazione Microwire READ (27 cicli)",
        paragraphs: [
          "La lettura di una word a 16 bit dall'indirizzo w (0..63) segue rigorosamente i 4 passaggi portati da drivers/misc/eeprom/eeprom_93cx6.c:",
          "1) Startup: alza CS=1 e invia un impulso di clock (CK=1 poi CK=0). 2) Write bits (9 bit MSB-first): costruisce command = (0b110 << 6) | w (Start bit 1 + Opcode 10 + 6 bit indirizzo) e sposta ogni bit su EEDI accompagnato da CK=1 -> CK=0. 3) Read bits (16 bit MSB-first): per 16 volte alza CK=1, campiona EEDO, abbassa CK=0. 4) Cleanup: abbassa CS=0, impulso finale e ripristina EEPROM_CMD_NORMAL (0x00).",
        ],
      },
      {
        title: "4. Cosa abbiamo scoperto nel dump reale della tua WG111v3",
        paragraphs: [
          "Il silicio ha restituito la firma 0x8129 alla word 0x00, VID/PID 4608/6042 (0x0846:0x4260 byte-swapped) alle word 0x01..0x02, RF Chip ID 0x06 alla word 0x06, MAC 02:1E:2A:00:00:01 identico a IDR0..IDR5 alle word 0x07..0x09, e persino i descrittori ASCII originali delle stringhe USB ('Manufacturer_NETGEAR' e 'NETGEAR WG111v3') nelle word 0x1D..0x30!",
          "La calibrazione TX Power dei 14 canali 2,4 GHz su RTL8187B è sparsa: Ch 1–6 nelle word 0x16..0x18, Ch 7–10 in 0x3D..0x3E, Ch 11 nel byte basso di 0x1B, Ch 12 nel byte basso di 0x0A e Ch 13–14 in 0x1C (rtl8187_probe, dev.c). Con la mappa corretta, introdotta nel Modulo 3, tutti i 14 canali della tua WG111v3 valgono 0x9A = CCK 10 / OFDM 9.",
        ],
      },
    ],
    codeSources: [
      {
        id: "eeprom_rs",
        label: "src/eeprom.rs",
        path: "src/eeprom.rs",
        description: "Porting completo in Rust di eeprom_93cx6.c e della decodifica mappa EEPROM RTL8187B.",
        content: eepromRaw,
      },
      {
        id: "main_rs",
        label: "src/main.rs",
        path: "src/main.rs",
        description: "Orchestratore Moduli 1, 2 e 3 con verifica incrociata MAC, init radio ed export JSON reale.",
        content: mainRsRaw,
      },
    ],
    cToRustNote: {
      cTitle: "Kernel Linux: eeprom_93cx6.c + rtl8187/dev.c",
      cCode: `static void rtl8187_eeprom_register_write(struct eeprom_93cx6 *eeprom)
{
    struct rtl8187_priv *priv = dev->priv;
    u8 reg = RTL818X_EEPROM_CMD_PROGRAM;
    if (eeprom->reg_data_in)   reg |= RTL818X_EEPROM_CMD_WRITE;
    if (eeprom->reg_data_out)  reg |= RTL818X_EEPROM_CMD_READ;
    if (eeprom->reg_data_clock) reg |= RTL818X_EEPROM_CMD_CK;
    if (eeprom->reg_chip_select) reg |= RTL818X_EEPROM_CMD_CS;
    rtl818x_iowrite8(priv, &priv->map->EEPROM_CMD, reg);
    udelay(10);
}`,
      rustTitle: "Rust User-Space: src/eeprom.rs",
      rustNote:
        "In Rust incapsuliamo stato e DeviceHandle nello struct Eeprom93cx6<'a, T>: niente puntatori void* non tipizzati (eeprom->data), error propagation automatica con Result<?> e ripristino sicuro della modalità NORMAL al termine di read_word().",
    },
    quiz: [
      {
        id: "m2-q1",
        question: "Quale bit del registro RCR (0xFF44) distingue una EEPROM 93C46 da una 93C56?",
        options: [
          "Bit 0 (0x01)",
          "Bit 6 (RTL818X_RCR_9356SEL = 1 << 6)",
          "Bit 7 (0x80)",
          "Bit 31 (MSB)",
        ],
        correctIndex: 1,
        explanation:
          "Il bit 6 (1 << 6 = 0x40) di RCR seleziona 93C56 quando vale 1 e 93C46 (6-bit address, 64 word) quando vale 0. Sulla WG111v3 RCR = 0x00000001, quindi bit 6 = 0.",
      },
      {
        id: "m2-q2",
        question: "Quanti bit trasmettiamo su EEDI per inviare l'opcode READ + indirizzo a una 93C46?",
        options: [
          "8 bit (2 bit opcode + 6 bit indirizzo)",
          "9 bit (3 bit: Start 1 + Opcode 10 + 6 bit indirizzo)",
          "16 bit fissi",
          "11 bit (3 bit opcode + 8 bit indirizzo)",
        ],
        correctIndex: 1,
        explanation:
          "PCI_EEPROM_READ_OPCODE = 0b110 (3 bit: start bit 1 + READ 10) spostato a sinistra di 6 bit (ampiezza 93C46) e combinato con l'indirizzo 0..63 = 9 bit totali.",
      },
      {
        id: "m2-q3",
        question: "Perché scriviamo il prefisso EEPROM_CMD_PROGRAM (0x80 = 2 << 6) nel registro 0xFF50?",
        options: [
          "Per cancellare la memoria flash della chiavetta",
          "Per mettere il controller EEPROM in modalità bit-banging manuale prima di pilotare CS, CK e DI",
          "Per aumentare la potenza dell'antenna a 2,4 GHz",
          "Per attivare il Monitor Mode",
        ],
        correctIndex: 1,
        explanation:
          "I bit [7:6] di EEPROM_CMD selezionano la modalità operativa del blocco EEPROM: 10b (0x80) abilita la programmazione/bit-bang manuale dei pin, 00b (0x00) ripristina il funzionamento normale.",
      },
      {
        id: "m2-q4",
        question: "Cosa dimostra il fatto che le word 0x07..0x09 della EEPROM coincidano con IDR0..IDR5 letti nel Modulo 1?",
        options: [
          "Che l'RTL8187B esegue un auto-load corretto dalla 93C46 al reset e che il nostro bit-banging MSB-first è privo di errori di sfasamento",
          "Che la EEPROM viene riscritta da Linux ad ogni avvio",
          "Che il MAC address è salvato nel controller xHCI di QEMU",
          "Che la word 0x00 contiene sempre l'ultimo ottetto del MAC",
        ],
        correctIndex: 0,
        explanation:
          "Se avessimo sbagliato l'ordine dei bit (MSB vs LSB) o l'ampiezza dell'indirizzo (6 vs 8 bit), avremmo letto valori corrotti anziché il MAC esatto 02:1E:2A:00:00:01 e la firma 0x8129.",
      },
    ],
  },
  {
    id: "modulo-3",
    shortTitle: "Modulo 3 · Init & RF",
    title: "Init MAC, Monitor Mode RX_CONF e Radio RTL8225z2",
    subtitle:
      "Porting di rtl8187b_init_hw, filtro RX_CONF in Monitor Mode e sintonia PLL dei canali 1–14 sul transceiver 2,4 GHz, verificati sulla WG111v3.",
    status: "done",
    statusLabel: "Verificato su HW",
    summary:
      "Accensione analogica, reset MAC, 85 scritture paginate, init RTL8225z2, RX_CONF in Monitor Mode, PLL canali 1–14 e TSF.",
    keywords: [
      "rtl8187b_init_hw",
      "rtl8225",
      "rtl8225z2",
      "monitor mode",
      "rx_conf",
      "rcr",
      "0xff44",
      "0xff37",
      "anaparam",
      "pgselect",
      "pll",
      "tsft",
      "canali",
      "2.4 ghz",
    ],
    lessons: [
      {
        title: "1. Dal chip spento al MAC acceso: ANAPARAM, reset e registri paginati",
        paragraphs: [
          "Fino al Modulo 2 abbiamo solo letto: MAC, RCR, EEPROM. Il chip però era ancora 'a riposo': la parte analogica (amplificatori, oscillatori, convertitori) non era alimentata e i motori di ricezione e trasmissione erano spenti. Il Modulo 3 porta in user-space la funzione del kernel rtl8187b_init_hw(), cioè la sequenza esatta che Linux esegue quando fai 'ip link set wlan0 up'.",
          "Primo passo: i registri ANAPARAM (0xFF54), ANAPARAM2 (0xFF60) e ANAPARAM3A (0xFFEE) contengono parametri analogici magici forniti da Realtek (0x45090658, 0x727F3F52, 0x00). Sono protetti da scrittura: bisogna prima mettere EEPROM_CMD (0xFF50) in modalità CONFIG (0xC0), poi alzare il bit ANAPARAM_WRITE (bit 6) di CONFIG3 (0xFF59), scrivere, e richiudere tutto. È lo stesso schema 'sblocca, scrivi, blocca' che troverai in moltissimo hardware reale.",
          "Secondo passo: il soft reset. Scriviamo il bit RESET (bit 4, 0x10) nel registro CMD (0xFF37) e aspettiamo che l'hardware lo riabbassi da solo (polling ogni 2 ms, massimo 10 tentativi). Poi chiediamo al chip di ricaricare i propri registri dalla EEPROM con EEPROM_CMD = LOAD (0x40) e aspettiamo che i bit [7:6] tornino a 00.",
          "Terzo passo: la tabella rtl8187b_reg_table, 85 coppie (registro, valore, pagina). L'RTL8187B ha più registri di quanti ne entrino nella finestra 0xFF00..0xFFFF, quindi li organizza in 4 pagine. Via USB la pagina si sceglie con il campo wIndex del Control Transfer (wIndex = pagina & 0x03): lo stesso indirizzo 0xFF58 vuol dire una cosa a pagina 0 e un'altra a pagina 1. Per questo usb_io.rs ora espone le varianti _idx di ogni lettura e scrittura.",
        ],
        bullets: [
          "CMD (0xFF37): bit 2 TX_ENABLE, bit 3 RX_ENABLE, bit 4 RESET. Alla fine dell'init leggiamo 0x0C = RX e TX accesi.",
          "MSR (0xFF58): scriviamo ENEDCA (4 << 2 = 0x10), richiesto dall'RTL8187B per non bloccare la coda di trasmissione.",
          "PGSELECT (0xFF5E): bit 0 seleziona la pagina 1; lo usiamo in detect_revisions() per leggere asic_rev a 0xFFFE.",
          "0xFFE1: revisione del silicio. Sulla tua chiavetta vale 2, cioè RTL8187BvE.",
        ],
        codeSnippet: {
          caption: "src/rtl8187b.rs: un singolo accesso paginato",
          code: `for &(low_addr, val, page) in RTL8187B_REG_TABLE {
    // wValue = 0xFF00 | low_addr, wIndex = page & 0x03
    write_reg_u8_idx(handle, 0xFF00 | (low_addr as u16), val, page)?;
}`,
        },
      },
      {
        title: "2. Parlare con la radio: PHY baseband e RTL8225z2 sul bus a 3 fili",
        paragraphs: [
          "Dentro la chiavetta ci sono due chip distinti: l'RTL8187B (USB + MAC + baseband, cioè la parte digitale che modula e demodula) e l'RTL8225z2, il transceiver radio vero e proprio che genera e riceve le onde a 2,4 GHz. Il nostro host non vede direttamente l'RTL8225: ci parliamo attraverso l'RTL8187B in due modi diversi.",
          "I registri del demodulatore baseband (sezione OFDM per 802.11g, sezione CCK per 802.11b) si scrivono con la finestra a 4 byte PHY[0..3] (0xFF7C..0xFF7F). La funzione write_phy() impacchetta (dato << 8) | indirizzo | 0x80 e scrive i 4 byte dal più alto al più basso: la scrittura di PHY[0] fa partire la transazione. Per la sezione CCK si aggiunge il bit 0x10000.",
          "I 16 registri interni dell'RTL8225 (indirizzi 0x0..0xF, dati da 12 bit) passano invece su un bus seriale a 3 fili (dati, clock, enable) collegato ai pin RFPinsOutput (0xFF80). Se asic_rev è diverso da 0, il microcontrollore 8051 integrato fa il lavoro per noi quando inviamo un Control Transfer con wIndex = 0x8225. Se asic_rev vale 0, come sulla tua WG111v3, dobbiamo generare noi ogni fronte di clock: è bit-banging, esattamente come per la EEPROM nel Modulo 2, ma con 16 bit (dato a 12 bit + indirizzo a 4 bit).",
          "rtl8225z2_b_rf_init() scrive i 16 registri di configurazione, carica 95 valori di guadagno RX (LNA/VGA), 128 livelli della curva AGC (controllo automatico del guadagno) e 60 registri OFDM. Con il bit-banging su USB sono migliaia di Control Transfer: per questo l'inizializzazione misurata richiede circa 3,2 secondi.",
        ],
        codeSnippet: {
          caption: "src/rf_rtl8225.rs: un bit sul bus a 3 fili",
          code: `for i in (0..16).rev() {
    let reg = reg80 | ((bangdata >> i) & 1) as u16; // bit 0 = dato
    if (i & 1) != 0 { write_reg_u16(h, CSR_RF_PINS_OUTPUT, reg)?; }
    write_reg_u16(h, CSR_RF_PINS_OUTPUT, reg | (1 << 1))?; // clock alto
    write_reg_u16(h, CSR_RF_PINS_OUTPUT, reg | (1 << 1))?;
    if (i & 1) == 0 { write_reg_u16(h, CSR_RF_PINS_OUTPUT, reg)?; }
}`,
        },
      },
      {
        title: "3. Monitor Mode: il filtro hardware RX_CONF (0xFF44)",
        paragraphs: [
          "Una scheda Wi-Fi normale scarta in hardware quasi tutto quello che sente: tiene solo i frame destinati al proprio MAC, i broadcast e i multicast della propria rete. Il filtro è il registro a 32 bit RX_CONF, lo stesso che nel Modulo 2 chiamavamo RCR per leggere il bit 9356SEL.",
          "Per fare uno sniffer accendiamo il bit 0 (MONITOR, detto anche AAP, Accept All Packets): da quel momento la scheda consegna anche i frame indirizzati ad altri. Accendiamo inoltre i tre tipi di frame 802.11: MGMT (bit 20, Beacon, Probe, Auth), CTRL (bit 19, ACK, RTS, CTS) e DATA (bit 18). I bit 10..15 sono due campi da 3 bit (soglia FIFO e dimensione massima DMA) che il driver Linux imposta a 111b.",
          "Il nostro driver scrive 0x909CFC0B e rilegge dal silicio 0x909CF40B. La differenza è il bit 11: l'hardware lo restituisce a 0. Questo è normale nei registri reali: alcuni bit sono riservati o di sola scrittura, e rileggere sempre quello che si è scritto è la buona abitudine che ci permette di accorgercene. Tutti i bit di filtro che ci interessano (0, 1, 3, 18, 19, 20, 23, 28, 31) sono confermati.",
          "Il Monitor Mode non trasmette nulla: è puramente passivo. Nel Modulo 4 leggeremo i frame accettati da questo filtro dall'endpoint Bulk 0x83.",
        ],
      },
      {
        title: "4. Scegliere il canale: PLL, potenza TX e orologio TSF",
        paragraphs: [
          "La banda a 2,4 GHz è divisa in 14 canali distanti 5 MHz (canale 1 = 2412 MHz, canale 13 = 2472 MHz, canale 14 = 2484 MHz). Ogni trasmissione occupa circa 22 MHz, quindi i canali vicini si sovrappongono: in Europa gli unici tre indipendenti sono 1, 6 e 11.",
          "Cambiare canale significa riprogrammare il sintetizzatore di frequenza PLL dell'RTL8225, scrivendo una parola a 12 bit nel registro RF 0x07 presa dalla tabella rtl8225_chan (0x085C per il canale 1, 0x0ADC per il 6, 0x0D5C per l'11). Prima di farlo, come rtl8187_config(), mettiamo il MAC in loopback (bit 17 di TX_CONF) per evitare trasmissioni spurie mentre il PLL si aggancia, poi ripristiniamo il valore originale.",
          "Ad ogni cambio di canale ricalcoliamo anche i guadagni TX partendo dalla calibrazione EEPROM del Modulo 2. Qui il Modulo 3 ha corretto un errore del Modulo 2: su RTL8187B la mappa dei canali è diversa da quella dell'RTL8187 originale (Ch 11 nella word 0x1B, Ch 12 nella word 0x0A, Ch 13–14 nella 0x1C). Con la mappa giusta tutti i 14 canali valgono 0x9A, e su revisione BvE il calcolo dà TX_GAIN_CCK = 0x22 e TX_GAIN_OFDM = 0x26, confermati dalla rilettura dei registri 0xFF9D e 0xFF9E.",
          "Infine verifichiamo che il chip sia vivo leggendo il TSF Timer (0xFF18..0xFF1F), un contatore a 64 bit che avanza di 1 ogni microsecondo e che serve a sincronizzare le reti 802.11. Lo leggiamo, aspettiamo 50 ms, lo rileggiamo: la differenza misurata è di circa 50.000–56.000 µs (i millisecondi in più sono la latenza dei Control Transfer USB nella VM). Il clock interno del MAC sta girando.",
        ],
      },
    ],
    codeSources: [
      {
        id: "rtl8187b_rs",
        label: "src/rtl8187b.rs",
        path: "src/rtl8187b.rs",
        description: "Porting di rtl8187b_init_hw, set_anaparam, cmd_reset, reg_table a 85 voci, Monitor Mode e lettura TSF.",
        content: rtl8187bRaw,
      },
      {
        id: "rf_rtl8225_rs",
        label: "src/rf_rtl8225.rs",
        path: "src/rf_rtl8225.rs",
        description: "Porting di rtl8225.c: PHY OFDM/CCK, bus a 3 fili (8051 e bitbang), init RTL8225z2, potenza TX e PLL canali.",
        content: rfRtl8225Raw,
      },
      {
        id: "usb_io_rs_m3",
        label: "src/usb_io.rs",
        path: "src/usb_io.rs",
        description: "Accessi CSR a 8/16/32 bit su pagine 0..3 (wIndex), scrittura RF via 8051 e mappa completa dei registri.",
        content: usbIoRaw,
      },
      {
        id: "main_rs_m3",
        label: "src/main.rs",
        path: "src/main.rs",
        description: "Orchestratore Moduli 1, 2 e 3 con sweep canali 1/6/11, misura TSF ed export del blocco mod3.",
        content: mainRsRaw,
      },
    ],
    cToRustNote: {
      cTitle: "Kernel Linux: rtl8187/dev.c (rtl8187_config)",
      cCode: `static int rtl8187_config(struct ieee80211_hw *dev, ...)
{
    mutex_lock(&priv->conf_mutex);
    reg = rtl818x_ioread32(priv, &priv->map->TX_CONF);
    rtl818x_iowrite32(priv, &priv->map->TX_CONF,
                      reg | RTL818X_TX_CONF_LOOPBACK_MAC);
    priv->rf->set_chan(dev, conf);
    msleep(10);
    rtl818x_iowrite32(priv, &priv->map->TX_CONF, reg);
    ...
    mutex_unlock(&priv->conf_mutex);
}`,
      rustTitle: "Rust User-Space: src/rf_rtl8225.rs (set_channel)",
      rustNote:
        "Nel kernel la tabella delle operazioni RF è un insieme di puntatori a funzione (priv->rf->set_chan) e gli errori USB vengono ignorati. In Rust set_channel() è una funzione normale che riceve hw_rev, asic_rev e la calibrazione EEPROM come parametri tipizzati (HwRev è un enum, non un intero), propaga ogni errore USB con ? e restituisce un ChannelTuneResult con i guadagni riletti dal silicio.",
    },
    quiz: [
      {
        id: "m3-q1",
        question: "Perché prima di scrivere ANAPARAM (0xFF54) il driver mette EEPROM_CMD in CONFIG e alza il bit 6 di CONFIG3?",
        options: [
          "Perché i registri analogici sono protetti da scrittura e vanno sbloccati esplicitamente",
          "Perché ANAPARAM si trova fisicamente dentro la EEPROM 93C46",
          "Per attivare il Monitor Mode",
          "Per selezionare la pagina 3 dei registri",
        ],
        correctIndex: 0,
        explanation:
          "CONFIG (0xC0) in EEPROM_CMD abilita la scrittura dei registri di configurazione e ANAPARAM_WRITE (bit 6 di CONFIG3) sblocca ANAPARAM/ANAPARAM2. Dopo la scrittura entrambi vengono richiusi.",
      },
      {
        id: "m3-q2",
        question: "Come seleziona il driver una delle 4 pagine di registri dell'RTL8187B via USB?",
        options: [
          "Cambiando l'endpoint Bulk usato",
          "Con il campo wIndex del Control Transfer (pagina & 0x03)",
          "Usando bRequest = 0x06 al posto di 0x05",
          "Scrivendo l'indirizzo con il bit 15 a 1",
        ],
        correctIndex: 1,
        explanation:
          "rtl818x_iowrite8_idx() mette l'indirizzo in wValue e la pagina in wIndex. Il valore speciale wIndex = 0x8225 è riservato alle scritture RF tramite l'8051.",
      },
      {
        id: "m3-q3",
        question: "Quale bit di RX_CONF (0xFF44) fa ricevere anche i frame destinati ad altri dispositivi?",
        options: ["Bit 3 BROADCAST", "Bit 6 9356SEL", "Bit 0 MONITOR (AAP)", "Bit 23 BSSID"],
        correctIndex: 2,
        explanation:
          "MONITOR (1 << 0) disattiva il filtro sull'indirizzo di destinazione. BSSID (bit 23) è l'opposto: con MONITOR spento limita la ricezione alla propria rete.",
      },
      {
        id: "m3-q4",
        question: "Cosa scrive il driver nel registro RF 0x07 dell'RTL8225 per sintonizzarsi sul canale 6?",
        options: [
          "Il valore 6",
          "La frequenza 2437 in binario",
          "La parola PLL 0x0ADC presa da rtl8225_chan[5]",
          "Il byte di calibrazione EEPROM 0x9A",
        ],
        correctIndex: 2,
        explanation:
          "Il sintetizzatore riceve una parola di configurazione PLL, non il numero di canale. La tabella rtl8225_chan ha 14 voci: indice 5 (canale 6) = 0x0ADC.",
      },
    ],
  },
  {
    id: "modulo-4",
    shortTitle: "Modulo 4 · Bulk RX & 802.11",
    title: "Streaming Bulk 0x83, Descrittore RX e Frame 802.11",
    subtitle:
      "Letture continue su Endpoint 0x83 IN, decodifica dei 20 byte rtl8187b_rx_hdr e parsing zero-copy di Beacon, Probe, Control e Data.",
    status: "done",
    statusLabel: "Verificato su HW",
    summary:
      "Cattura live dall'etere 2,4 GHz su WG111v3, calcolo RSSI da AGC (14 - agc/2) ed estrazione SSID / RSN dai TLV.",
    keywords: [
      "bulk",
      "0x83",
      "rtl8187b_rx_hdr",
      "802.11",
      "beacon",
      "probe request",
      "rssi",
      "agc",
      "frame control",
      "tlv",
      "ssid",
      "wpa2",
    ],
    lessons: [
      {
        title: "1. Dall'endpoint di controllo EP0 allo streaming Bulk IN (0x83)",
        paragraphs: [
          "Nei Moduli 1, 2 e 3 abbiamo usato esclusivamente Control Transfer su EP0 (0x05 GET/SET_REG): piccoli messaggi sincroni per leggere e scrivere registri di configurazione. I veri pacchetti Wi-Fi catturati dall'antenna viaggiano invece sull'endpoint Bulk IN 0x83, con max_packet_size = 512 byte in USB 2.0 High-Speed.",
          "Nel kernel Linux, rtl8187_init_urbs() alloca una coda di 32 buffer (URB) lunghi RTL8187_MAX_RX = 0x9C4 (2500 byte) — sufficienti a contenere qualsiasi frame 802.11 (fino a 2346 byte) più i metadati aggiunti dal silicio. Nel nostro driver didattico user-space eseguiamo read_bulk() in loop per una finestra temporale (dwell time = 1200 ms) sui canali 1, 6 e 11 dopo aver invocato set_channel().",
          "Quando nessun pacchetto è in arrivo entro 120 ms, libusb restituisce rusb::Error::Timeout: non è un guasto, ma il normale segnale per controllare se è ora di cambiare canale o proseguire la cattura.",
        ],
        bullets: [
          "EP_BULK_RX = 0x83: bit 7 = 1 indica direzione IN (Device -> Host), pipe Bulk #3 dell'RTL8187B.",
          "RTL8187_MAX_RX = 2500 B: ogni chiamata read_bulk ritorna un singolo pacchetto fisico già assemblato dall'hardware.",
          "Sulla chiavetta WG111v3 in Monitor Mode abbiamo catturato oltre 150 frame validi in 3,6 secondi su Ch 1, 6, 11.",
        ],
      },
      {
        title: "2. Anatomia del trailer hardware rtl8187b_rx_hdr (20 byte in coda)",
        paragraphs: [
          "Attenzione al primo grande 'colpo di scena' hardware dell'RTL8187B: a differenza di altri chip che mettono i propri metadati prima del frame, l'RTL8187B accoda la struct rtl8187b_rx_hdr (20 byte esatti) alla FINE del buffer USB ricevuto.",
          "I primi 4 byte del trailer formano flags (u32 Little-Endian): i bit [11:0] (flags & 0x0FFF) indicano la lunghezza esatta in byte del frame IEEE 802.11 all'inizio del buffer (compresi i 4 byte finali di checksum FCS). I bit [23:20] danno l'indice di velocità (0..11, da 1.0 Mbps a 54.0 Mbps), mentre il bit 13 (CRC32_ERR) e il bit 12 (ICV_ERR) segnalano pacchetti corrotti.",
          "Seguono mac_time (u64 Little-Endian, timestamp TSF in microsecondi al momento dell'arrivo), sq (Signal Quality), rssi (il cui bit 7 indica quale antenna ha ricevuto il pacchetto), e agc (Automatic Gain Control). Come documentato nei commenti di dev.c L366-380, la potenza RSSI in dBm si ricava dall'AGC con la formula signal_dbm = 14 - agc / 2: più l'amplificatore AGC deve abbassare il guadagno per non saturare, più il segnale vicino è forte (es. -23 dBm per il router di casa).",
        ],
        codeSnippet: {
          caption: "src/rx_80211.rs: decodifica degli ultimi 20 byte del transfer",
          code: `let t = &raw[raw.len() - RTL8187B_RX_HDR_LEN..];
let flags = u32::from_le_bytes([t[0], t[1], t[2], t[3]]);
let frame_len = (flags & 0x0FFF) as usize;
let rate_idx = ((flags >> 20) & 0x0F) as u8;
let mac_time = u64::from_le_bytes([t[4], t[5], t[6], t[7], t[8], t[9], t[10], t[11]]);
let agc = t[14];
let signal_dbm = 14 - (agc as i16) / 2;`,
        },
      },
      {
        title: "3. Parsing bit-level dell'Header MAC IEEE 802.11",
        paragraphs: [
          "Estratti i frame_len byte iniziali, entriamo nel livello 2 (Data Link) dello standard IEEE 802.11. A differenza di Ethernet (che ha sempre e solo 2 indirizzi MAC da 6 byte), un frame Wi-Fi inizia con 2 byte Little-Endian chiamati Frame Control.",
          "Dentro quei 16 bit convivono il Tipo (bit [3:2]: 0 = Management, 1 = Control, 2 = Data), il Sottotipo (bit [7:4]: 8 = Beacon, 4 = Probe Request, 13 = ACK, 8 = QoS Data), i bit di direzione ToDS/FromDS (bit 8 e 9) che stabiliscono il significato di Addr1, Addr2 e Addr3, e il bit Protected (bit 14) che indica se il payload è cifrato con WPA2/AES.",
          "I frame di controllo come ACK o CTS sono lunghi appena 14 byte (10 byte utili + 4 di FCS) e contengono solo Addr1 (destinatario). I frame Management e Data hanno invece un header completo di almeno 24 byte con 3 indirizzi MAC e Sequence Control (numero di sequenza a 12 bit + frammento a 4 bit).",
        ],
      },
      {
        title: "4. Information Elements (TLV): estrarre SSID, Canale e WPA2/RSN",
        paragraphs: [
          "Nei frame Beacon (sottotipo 8) e Probe Response (sottotipo 5), subito dopo i 24 byte di header MAC e 12 byte di parametri fissi (Timestamp, Beacon Interval, Capability Info), inizia una lista variabile di Information Elements codificati in formato TLV (Tag, Length, Value): 1 byte di Tag, 1 byte di Lunghezza L, seguiti da L byte di valore.",
          "Prima di scorrere i TLV dobbiamo sottrarre gli ultimi 4 byte del frame (frame.len().saturating_sub(4)), perché l'RTL8187B consegna anche la checksum FCS hardware in coda: se non li escludessimo, il parser li scambierebbe per un Tag inesistente! Nel codice Rust effettuiamo controlli espliciti dei limiti ad ogni iterazione (pos + 2 <= body_end && pos + len <= body_end), eliminando alla radice ogni buffer over-read tipico del C.",
          "Il Tag 0 contiene l'SSID testuale della rete (oppure byte vuoti o zeri nelle reti nascoste <Hidden>), il Tag 3 indica il canale DS reale su cui trasmette l'AP, e il Tag 48 (RSN) conferma la protezione WPA2/AES — tutti verificati dal vivo sui 14 Access Point rilevati attorno alla chiavetta.",
        ],
      },
    ],
    codeSources: [
      {
        id: "rx_80211_rs",
        label: "src/rx_80211.rs",
        path: "src/rx_80211.rs",
        description: "Streaming Bulk 0x83, struct Rtl8187bRxHdr, parser Frame Control e decoder TLV Beacon/Probe.",
        content: rx80211Raw,
      },
      {
        id: "main_rs_m4",
        label: "src/main.rs",
        path: "src/main.rs",
        description: "Orchestratore Moduli 1..4 con scansione Ch 1/6/11, stampa Access Point ed export JSON mod4.",
        content: mainRsRaw,
      },
      {
        id: "rtl8187b_rs_m4",
        label: "src/rtl8187b.rs",
        path: "src/rtl8187b.rs",
        description: "Inizializzazione MAC/RX_CONF necessaria prima di aprire lo streaming Bulk IN 0x83.",
        content: rtl8187bRaw,
      },
      {
        id: "rf_rtl8225_rs_m4",
        label: "src/rf_rtl8225.rs",
        path: "src/rf_rtl8225.rs",
        description: "Sintonizzazione dinamica set_channel() usata durante lo scan su Ch 1, 6 e 11.",
        content: rfRtl8225Raw,
      },
    ],
    cToRustNote: {
      cTitle: "Kernel Linux: rtl8187/dev.c (rtl8187_rx_cb)",
      cCode: `hdr = (struct rtl8187b_rx_hdr *)(skb_tail_pointer(skb) - sizeof(*hdr));
flags = le32_to_cpu(hdr->flags);
signal = 14 - hdr->agc / 2;
rx_status.antenna = (hdr->rssi >> 7) & 1;
rx_status.mactime = le64_to_cpu(hdr->mac_time);
rate = (flags >> 20) & 0xF;
skb_trim(skb, flags & 0x0FFF);`,
      rustTitle: "Rust User-Space: src/rx_80211.rs (parse_rx_hdr)",
      rustNote:
        "In C si sottrae sizeof(*hdr) da un puntatore grezzo skb_tail_pointer e si fa cast a struct __packed (pericoloso se il buffer è più corto di 20 byte). In Rust parse_rx_hdr(raw: &[u8]) verifica raw.len() >= 20, crea una slice sicura degli ultimi 20 byte e usa u32::from_le_bytes/u64::from_le_bytes senza unsafe né problemi di allineamento.",
    },
    quiz: [
      {
        id: "m4-q1",
        question: "Dove posiziona il chipset RTL8187B la struct rtl8187b_rx_hdr da 20 byte dentro il buffer Bulk IN?",
        options: [
          "All'inizio del buffer, nei primi 20 byte",
          "Alla fine del trasferimento USB, negli ultimi 20 byte",
          "Su un endpoint Control separato (EP0)",
          "Dentro l'EEPROM 93C46",
        ],
        correctIndex: 1,
        explanation:
          "Il silicio RTL8187B scrive prima il frame IEEE 802.11 e accoda il descrittore hardware da 20 byte alla fine (rtl8187_rx_cb usa skb_tail_pointer - sizeof(*hdr)).",
      },
      {
        id: "m4-q2",
        question: "Come si calcolano la lunghezza del frame e la potenza segnale (RSSI dBm) da rtl8187b_rx_hdr?",
        options: [
          "flags & 0x0FFF per la lunghezza; 14 - agc / 2 per i dBm",
          "flags >> 20 per la lunghezza; rssi - 100 per i dBm",
          "mac_time & 0xFF per la lunghezza; snr per i dBm",
          "La lunghezza è sempre fissa a 512 byte",
        ],
        correctIndex: 0,
        explanation:
          "Come in rtl8187/dev.c, flags & 0x0FFF isola i 12 bit della lunghezza effettiva del frame 802.11 e l'AGC (offset 14) fornisce il segnale empirico 14 - agc/2.",
      },
      {
        id: "m4-q3",
        question: "Perché prima di parsare gli Information Elements (TLV) di un Beacon dobbiamo fermarci 4 byte prima di frame_len?",
        options: [
          "Perché gli ultimi 4 byte sono il checksum FCS hardware incluso in frame_len",
          "Perché lo SSID è sempre lungo 4 byte in meno",
          "Perché macOS aggiunge 4 byte di padding ai pacchetti USB",
          "Perché il Frame Control è duplicato in coda",
        ],
        correctIndex: 0,
        explanation:
          "flags & 0x0FFF include i 4 byte finali della Frame Check Sequence (FCS/CRC-32) inviata via etere; escluderli evita di interpretarli come TLV corrotti.",
      },
      {
        id: "m4-q4",
        question: "Quale coppia di Tag TLV identifica il nome della rete Wi-Fi (SSID) e la sicurezza WPA2 in un Beacon?",
        options: [
          "Tag 1 (Rates) e Tag 7 (Country)",
          "Tag 0 (SSID) e Tag 48 (RSN)",
          "Tag 3 (DS Channel) e Tag 5 (TIM)",
          "Tag 128 e Tag 255",
        ],
        correctIndex: 1,
        explanation:
          "Nello standard IEEE 802.11, Element ID 0 trasporta l'SSID (fino a 32 byte) mentre Element ID 48 (RSN, Robust Security Network) indica WPA2/AES.",
      },
    ],
  },
  {
    id: "modulo-5",
    shortTitle: "Modulo 5 · PCAP & Radiotap",
    title: "Formato PCAP, Radiotap e Channel Hopping 1–13",
    subtitle:
      "Incapsulamento standard DLT_IEEE802_11_RADIO (127), channel hopping automatico su 13 canali e verifica in tcpdump / Wireshark.",
    status: "done",
    statusLabel: "Verificato su HW",
    summary:
      "Scrittura file .pcap validi (header globale 24 B + packet record + Radiotap 24 B) e rotazione canali 1..13.",
    keywords: ["pcap", "radiotap", "wireshark", "tcpdump", "channel hopping", "dlt 127", "tsft"],
    lessons: [
      {
        title: "1. Il formato libpcap standard: 24 byte globali + 16 byte per pacchetto",
        paragraphs: [
          "Leggere frame nel terminale è utile per il debug, ma uno sniffer reale deve produrre catture apribili con tcpdump, Wireshark, Zeek o tshark senza plugin proprietari. Il formato universale è il classic libpcap (.pcap): semplicissimo da generare senza dipendenze esterne.",
          "Il file si apre con un Global Header da 24 byte Little-Endian: magic number 0xA1B2C3D4 (che indica timestamp in microsecondi), versione 2.4, fuso orario (0), precisione (0), snaplen = 65535 e infine linktype = 127 (LINKTYPE_IEEE802_11_RADIOTAP). Quel numero 127 istruisce Wireshark a cercare davanti a ogni frame Wi-Fi un header Radiotap.",
          "Ogni pacchetto scritto in coda è preceduto da un Packet Record Header di 16 byte: ts_sec (u32, secondi UNIX), ts_usec (u32, microsecondi), incl_len (u32, byte salvati nel file) e orig_len (u32, uguale a incl_len). Seguono i byte dell'header Radiotap e il frame IEEE 802.11.",
        ],
        codeSnippet: {
          caption: "src/pcap_radiotap.rs: i 24 byte del Global Header libpcap",
          code: `out[0..4].copy_from_slice(&0xA1B2_C3D4u32.to_le_bytes()); // Magic LE
out[4..6].copy_from_slice(&2u16.to_le_bytes());          // Version Major 2
out[6..8].copy_from_slice(&4u16.to_le_bytes());          // Version Minor 4
out[16..20].copy_from_slice(&65535u32.to_le_bytes());    // Snaplen
out[20..24].copy_from_slice(&127u32.to_le_bytes());      // DLT_IEEE802_11_RADIO`,
        },
      },
      {
        title: "2. Radiotap Header (DLT 127) e regole di allineamento naturale",
        paragraphs: [
          "L'header Radiotap aggiunge a ogni frame le informazioni fisiche della radio che nello standard 802.11 non esistono: frequenza in MHz, potenza del segnale in dBm, data rate, timestamp TSFT e antenna. I primi 8 byte sono sempre fissi: it_version (0), it_pad (0), it_len (u16 LE, lunghezza totale) e it_present (u32 LE bitmask).",
          "La regola critica di Radiotap è il natural alignment: ogni campo attivato nella maschera it_present va scritto in ordine crescente di bit e deve iniziare a un offset multiplo della propria dimensione. TSFT (8 byte, bit 0) richiede un offset multiplo di 8: partendo da offset 8 è allineato automaticamente! Flags (bit 1, 1 B) va a 16, Rate (bit 2, 1 B) va a 17, Channel (bit 3, 2 x u16 = 4 B con align 2) va a 18..22, dBm Signal (bit 5, 1 B con segno i8) va a 22 e Antenna (bit 11, 1 B) va a 23.",
          "Con it_present = 0x0000_082F otteniamo un header compatto di 24 byte con zero byte di padding interno. Ricorda inoltre il flag 0x10 (RADIOTAP_F_FCS) nel campo Flags: poiché l'RTL8187B mantiene i 4 byte finali di FCS dentro frame_len, questo bit avvisa Wireshark e tcpdump di validarli anziché trattarli come dati.",
        ],
      },
      {
        title: "3. Channel Hopping automatico su tutti i 13 canali europei",
        paragraphs: [
          "Rimanere fermi su un singolo canale significa perdere oltre due terzi del traffico intorno a noi. Per avere visibilità completa sullo spettro a 2,4 GHz, capture_pcap_channel_hop() implementa un channel hopper sui canali 1..=13 (2412–2472 MHz) con dwell time di 300 ms per canale (~3,9 secondi a giro).",
          "Ad ogni salto il driver richiama set_channel() (Modulo 3), mette momentaneamente il MAC in LOOPBACK_MAC per aggiornare il PLL RF 0x07 dell'RTL8225z2 e poi svuota l'endpoint Bulk IN 0x83 scrivendo i pacchetti in streaming dentro BufWriter<File> con i MHz reali del canale attivo.",
          "La distribuzione catturata dal vivo mostra chiaramente quali canali sono occupati attorno alla chiavetta (picco su Ch 1, 2, 5, 11, 13) e l'assenza di pacchetti dove non trasmettono celle radio (es. Ch 4).",
        ],
      },
      {
        title: "4. Verifica indipendente in tcpdump e prossimi passi su macOS Apple Silicon",
        paragraphs: [
          "La prova del nove di uno sniffer è far leggere il suo .pcap a un analizzatore esterno come tcpdump dentro rtl8187-sandbox: 'tcpdump -r captures/wg111v3-live.pcap -e -n'. Se anche un solo offset Radiotap o il flag FCS fosse sbagliato, tcpdump mostrerebbe frame corrotti o frequenza errata.",
          "Nel test reale su 161 pacchetti (32.247 byte), tcpdump riconosce il link-type IEEE802_11_RADIO, stampa correttamente tsft in microsecondi, 1.0 Mb/s, 2412 MHz 11b, il segnale in dBm, antenna 1, i Beacon con SSID e persino i pacchetti EAPOL (handshake WPA2).",
          "Avendo scritto l'intero stack sopra rusb (libusb user-space puro) senza alcun codice legato al kernel Linux, lo stesso identico eseguibile Rust è pronto per essere compilato nativamente anche su macOS Apple Silicon (dove nessun kext 802.11 moderno supporta la WG111v3), aprendo uno sniffer portatile completo in poco più di mille righe didattiche.",
        ],
      },
    ],
    codeSources: [
      {
        id: "pcap_radiotap_rs",
        label: "src/pcap_radiotap.rs",
        path: "src/pcap_radiotap.rs",
        description: "Writer libpcap streaming, costruttore header Radiotap a 24 byte (0x0000082F) e Channel Hopper 1..13.",
        content: pcapRadiotapRaw,
      },
      {
        id: "main_rs_m5",
        label: "src/main.rs",
        path: "src/main.rs",
        description: "Pipeline completa Moduli 1..5 con salvataggio di captures/wg111v3-live.pcap ed export JSON.",
        content: mainRsRaw,
      },
      {
        id: "rx_80211_rs_m5",
        label: "src/rx_80211.rs",
        path: "src/rx_80211.rs",
        description: "Decoder del trailer rtl8187b_rx_hdr usato come sorgente per Radiotap.",
        content: rx80211Raw,
      },
    ],
    cToRustNote: {
      cTitle: "Kernel mac80211: net/mac80211/rx.c (radiotap)",
      cCode: `rthdr = skb_push(skb, rtap_len);
rthdr->it_version = PKTHDR_RADIOTAP_VERSION;
put_unaligned_le16(rtap_len, &rthdr->it_len);
put_unaligned_le32(present, &rthdr->it_present);
/* mac80211 avanza manualmente un cursore u8 *pos
   rispettando l'allineamento di ogni campo */`,
      rustTitle: "Rust User-Space: src/pcap_radiotap.rs (build_radiotap_header)",
      rustNote:
        "Nel kernel Linux la costruzione Radiotap manipola un buffer sk_buff con aritmetica sui puntatori (*pos++ e put_unaligned_le*). In Rust usiamo un array stack fisso [u8; 24] senza alcuna allocazione heap e senza unsafe: copy_from_slice su slice a lunghezza statica garantisce a tempo di compilazione che nessun campo possa mai sforare i 24 byte.",
    },
    quiz: [
      {
        id: "m5-q1",
        question: "Quale valore di linktype nel Global Header libpcap identifica pacchetti IEEE 802.11 preceduti da header Radiotap?",
        options: [
          "1 (LINKTYPE_ETHERNET)",
          "105 (LINKTYPE_IEEE802_11)",
          "127 (LINKTYPE_IEEE802_11_RADIOTAP)",
          "255 (LINKTYPE_RAW)",
        ],
        correctIndex: 2,
        explanation:
          "Il valore 105 indica 802.11 nudo senza metadati RF; il linktype 127 (DLT_IEEE802_11_RADIO) dice a Wireshark e tcpdump di leggere prima l'header Radiotap.",
      },
      {
        id: "m5-q2",
        question: "Perché in build_radiotap_header() impostiamo il flag RADIOTAP_F_FCS (0x10) al byte 16?",
        options: [
          "Perché il campo frame_len dell'RTL8187B include i 4 byte finali della checksum FCS",
          "Per chiedere a Wireshark di ricalcolare l'indirizzo MAC sorgente",
          "Per comprimere il file .pcap con gzip",
          "Per disattivare il Channel Hopping",
        ],
        correctIndex: 0,
        explanation:
          "Senza 0x10 in Radiotap Flags, tcpdump considererebbe gli ultimi 4 byte di FCS come parte finale corrotta del payload 802.11.",
      },
      {
        id: "m5-q3",
        question: "In base al natural alignment Radiotap, a che offset va collocato il campo Channel (4 byte, alignment 2 byte) se prima ci sono base(8)+TSFT(8)+Flags(1)+Rate(1)?",
        options: [
          "A offset 17 sovrascrivendo Rate",
          "A offset 18 (già pari, nessun padding necessario)",
          "A offset 20 aggiungendo 2 byte di padding",
          "A offset 24 dopo l'Antenna",
        ],
        correctIndex: 1,
        explanation:
          "8 + 8 + 1 + 1 = 18: poiché 18 è già divisibile per 2 (l'allineamento richiesto per u16), il campo Channel inizia subito a offset 18 con zero padding.",
      },
      {
        id: "m5-q4",
        question: "Quale operazione hardware dobbiamo eseguire in sicurezza prima di commutare il sintetizzatore PLL verso il canale successivo nel channel hopper?",
        options: [
          "Riflashare l'EEPROM 93C46",
          "Chiudere e riaprire libusb",
          "Attivare temporaneamente TX_CONF_LOOPBACK_MAC e richiamare set_channel()",
          "Spegnere il bit RX_ENABLE in CMD",
        ],
        correctIndex: 2,
        explanation:
          "Come in rtl8187_config(), set_channel() attiva LOOPBACK_MAC su TX_CONF mentre programma TX_GAIN e parola PLL 0x07, evitando anomalie radio durante il cambio frequenza.",
      },
    ],
  },
  {
    id: "modulo-6",
    shortTitle: "Modulo 6 · Live SSE",
    title: "Streaming Live SSE e Controllo Radio dal Browser",
    subtitle:
      "Server HTTP/1.1 + Server-Sent Events in std::net senza dipendenze, concorrenza lock-free con AtomicU8 e dashboard EventSource.",
    status: "done",
    statusLabel: "Verificato su HW",
    summary:
      "Stream real-time di frame 802.11 e spettro da Rust (porta 5188) alla web app con sintonia PLL cliccabile dal vivo.",
    keywords: [
      "sse",
      "server-sent events",
      "eventsource",
      "live",
      "streaming",
      "tcplistener",
      "atomicu8",
      "5188",
      "cors",
    ],
    lessons: [
      {
        title: "1. Perché Server-Sent Events (SSE) in std::net puro invece di WebSocket",
        paragraphs: [
          "Per trasmettere pacchetti dalla chiavetta USB al browser in tempo reale servono due cose: un canale continuo dal server al browser per pacchetti e statistiche, e comandi puntuali dal browser verso il server per cambiare canale Wi-Fi. HTTP Server-Sent Events (SSE) su TcpListener puro è la scelta ideale.",
          "Con meno di 300 righe in src/live_server.rs (e zero crate aggiuntivi in Cargo.toml), esportiamo GET /events con Content-Type: text/event-stream per i pacchetti in tempo reale, GET /api/status per lo stato istantaneo e GET /api/channel?ch=1..13 o ?mode=hop per pilotare la radio dal browser con una normale chiamata fetch().",
        ],
        codeSnippet: {
          caption: "src/live_server.rs: header SSE con supporto CORS",
          code: `let headers = "HTTP/1.1 200 OK\\r\\n\\
               Content-Type: text/event-stream; charset=utf-8\\r\\n\\
               Cache-Control: no-cache\\r\\n\\
               Connection: keep-alive\\r\\n\\
               Access-Control-Allow-Origin: *\\r\\n\\r\\n";`,
        },
      },
      {
        title: "2. Concorrenza sicura in Rust: AtomicU8, Mutex e canali limitati",
        paragraphs: [
          "Il loop USB che chiama read_bulk(0x83) non deve mai bloccarsi se un tab del browser viene chiuso, messo in background o rallenta nel leggere i socket. Se chiamassimo stream.write_all() direttamente dal loop USB, un browser bloccato farebbe andare in overflow il buffer dell'RTL8187B.",
          "La soluzione usa tre primitive della standard library dentro Arc condivisi tra thread: AtomicU8 (target_channel: 0 = hopping, 1..13 = fisso) per cambiare canale senza lock; un hub SseHub con un Vec<mpsc::SyncSender<String>> di capacità 64 alimentato con try_send() (mai send() bloccante); e rimozione automatica tramite guard.retain() non appena un client si disconnette.",
        ],
      },
      {
        title: "3. Sintonia bidirezionale dell'RTL8225z2 dal browser",
        paragraphs: [
          "Quando clicchi su 'Ch 1' o 'Hopping 1-13' nel laboratorio del Modulo 6, TypeScript invia fetch('http://127.0.0.1:5188/api/channel?ch=1'). Il thread HTTP aggiorna control.target_channel.store(1, Ordering::Relaxed) e risponde subito HTTP 200 OK.",
          "All'iterazione successiva (entro ~80 ms), il loop USB si accorge che desired_channel != active_channel e invoca set_channel() scrivendo via bit-banging la parola PLL nel registro RF 0x07 dell'RTL8225z2 senza interrompere lo streaming dei pacchetti.",
        ],
      },
      {
        title: "4. Rendering ad alte prestazioni nel browser con EventSource",
        paragraphs: [
          "Su un canale affollato arrivano decine di pacchetti al secondo. Ricostruire l'intera pagina HTML per ogni singolo pacchetto farebbe sfarfallare i bottoni e perdere lo stato dei menu. Per questo il laboratorio incapsula i dati live dentro <div id=\"live-stream-root\">.",
          "In main.ts, gli eventi 'frame' accodano il pacchetto in memoria e schedulano un aggiornamento limitato al solo #live-stream-root con un debounce da ~140 ms (circa 7 refresh al secondo, fluidissimi e leggeri per il DOM), mentre ogni 400 ms l'evento 'stats' aggiorna grafico spettrale e tabella degli Access Point.",
        ],
      },
    ],
    codeSources: [
      {
        id: "live_server_rs",
        label: "src/live_server.rs",
        path: "src/live_server.rs",
        description: "Server HTTP/1.1 + SSE multi-client non bloccante e controllo atomico del sintetizzatore RTL8225z2.",
        content: liveServerRaw,
      },
      {
        id: "main_rs_m6",
        label: "src/main.rs",
        path: "src/main.rs",
        description: "Supporto CLI (--live, --port, --channel, --dwell) per avviare lo streaming live dalla sandbox.",
        content: mainRsRaw,
      },
      {
        id: "rx_80211_rs_m6",
        label: "src/rx_80211.rs",
        path: "src/rx_80211.rs",
        description: "Funzioni parse_rx_hdr() e parse_80211_frame() riusate in streaming dal loop del server live.",
        content: rx80211Raw,
      },
    ],
    cToRustNote: {
      cTitle: "C tradizionale: pthread + epoll/select + ring buffer manuale",
      cCode: `/* In C servirebbero mutex manuali, copia su socket array,
   gestione attenta di SIGPIPE su client chiusi e race-condition
   su variabili globali tra thread HTTP e thread USB. */`,
      rustTitle: "Rust User-Space: src/live_server.rs (Arc + SyncSender)",
      rustNote:
        "In Rust Send + Sync garantiscono a tempo di compilazione che solo tipi thread-safe (Arc<LiveControl>, Arc<SseHub>) possano attraversare thread::spawn. try_send() su sync_channel(64) impedisce a priori dead-lock e allocazioni illimitate, mentre guard.retain() pulisce in sicurezza i socket chiusi senza puntatori penzolanti.",
    },
    quiz: [
      {
        id: "m6-q1",
        question: "Perché SseHub usa try_send() su un sync_channel(64) anziché scrivere direttamente su TcpStream dal loop USB?",
        options: [
          "Per non bloccare mai la lettura USB Bulk 0x83 se un tab del browser è lento o disconnesso",
          "Perché TcpStream non supporta UTF-8",
          "Perché macOS permette solo 64 pacchetti Wi-Fi al minuto",
          "Per evitare di calcolare il CRC-32",
        ],
        correctIndex: 0,
        explanation:
          "Il thread USB non deve aspettare l'I/O di rete di un singolo client lento: try_send() con coda limitata isola il loop hardware e drop/rimuove automaticamente i client chiusi.",
      },
      {
        id: "m6-q2",
        question: "Come cambia canale in tempo reale il server quando clicchi 'Ch 6' nell'app TypeScript?",
        options: [
          "Riavvia l'intera VM QEMU",
          "Aggiorna target_channel (AtomicU8) tramite GET /api/channel?ch=6 e il loop USB invoca set_channel()",
          "Modifica il file hardware-snapshot.json su disco",
          "Invia un pacchetto ARP broadcast",
        ],
        correctIndex: 1,
        explanation:
          "La richiesta HTTP imposta AtomicU8 su 6 in modo lock-free; il thread USB legge il nuovo valore target e programma il PLL RF 0x07 dell'RTL8225z2.",
      },
      {
        id: "m6-q3",
        question: "Quale Content-Type HTTP richiede l'API EventSource del browser per ricevere uno stream SSE?",
        options: [
          "application/octet-stream",
          "text/event-stream",
          "application/pcap",
          "multipart/mixed",
        ],
        correctIndex: 1,
        explanation:
          "EventSource accetta esclusivamente risposte HTTP con header Content-Type: text/event-stream.",
      },
      {
        id: "m6-q4",
        question: "Perché i frame live aggiornano solo #live-stream-root con un throttle di ~140 ms invece di chiamare renderApp() per ogni pacchetto?",
        options: [
          "Per mantenere fluida la UI senza distruggere focus della ricerca o causare sfarfallio durante picchi di pacchetti",
          "Perché il browser rifiuta più di 10 modifiche DOM all'ora",
          "Perché TypeScript non compila renderApp() dentro callback asincrone",
          "Per spegnere automaticamente il Wi-Fi dopo 140 ms",
        ],
        correctIndex: 0,
        explanation:
          "Aggiornare parzialmente e a frequenza controllata il solo contenitore live evita ricostruzioni ridondanti dell'intera shell (sidebar, topbar, tab bar).",
      },
    ],
  },
];
