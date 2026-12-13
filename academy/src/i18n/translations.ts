import type { ModuleId, TabId } from "../data/types";

export type Lang = "en" | "it" | "es";

export interface LocalizedModuleCopy {
  shortTitle: string;
  title: string;
  subtitle: string;
  summary: string;
  statusLabel: string;
}

export interface UiStrings {
  navGroupLabel: string;
  searchPlaceholder: string;
  tabsAria: string;
  tabs: Record<TabId, string>;
  tabsCodeAlt: string;
  menuBtn: string;
  backOverview: string;
  nextModule: (n: number) => string;
  ctaOverview: string;
  kpi: {
    eepromSig: string;
    macVerified: string;
    macNote: string;
    usbEndpoints: string;
    usbNote: (inCnt: number, outCnt: number) => string;
    progress: string;
    progressNote: (done: number, total: number) => string;
  };
  overview: {
    txChartTitle: string;
    txChartUniform: (hex: string, cck: number, ofdm: number) => string;
    txChartAxis: string;
    hwCardTitle: string;
    hwCardMeta: string;
    hwUsbDevice: string;
    hwBusAddr: string;
  };
  lessonNotice: string | null;
  statusDone: string;
  modules: Record<ModuleId, LocalizedModuleCopy>;
}

export const TRANSLATIONS: Record<Lang, UiStrings> = {
  en: {
    navGroupLabel: "Curriculum",
    searchPlaceholder: "Search module, register (0xFF50, RCR) or concept...",
    tabsAria: "Module sections",
    tabs: {
      lezione: "Lesson",
      laboratorio: "Interactive Lab",
      codice: "C ↔ Rust Code",
      verifica: "Quiz",
    },
    tabsCodeAlt: "Project Code",
    menuBtn: "Menu",
    backOverview: "Back to overview",
    nextModule: (n) => `Go to Module ${n}`,
    ctaOverview: "Open Live SSE Dashboard",
    kpi: {
      eepromSig: "EEPROM Signature",
      macVerified: "Verified MAC",
      macNote: "CSR IDR0..5 == EEPROM 0x07..09",
      usbEndpoints: "USB Endpoints",
      usbNote: (i, o) => `${i} IN (0x83, 0x89) · ${o} OUT`,
      progress: "Course Progress",
      progressNote: (d, t) => `All ${d} of ${t} modules completed`,
    },
    overview: {
      txChartTitle: "EEPROM TX Power Calibration (Channels 1–14)",
      txChartUniform: (hex, cck, ofdm) =>
        `All 14 channels at ${hex} (CCK ${cck} / OFDM ${ofdm}), RTL8187B map`,
      txChartAxis: "2.4 GHz Wi-Fi Channels (1–14)",
      hwCardTitle: "Detected Hardware Identity",
      hwCardMeta: "QEMU Sandbox",
      hwUsbDevice: "USB Device",
      hwBusAddr: "Bus / Address",
    },
    lessonNotice:
      "English summary active: module headers, UI controls, C↔Rust snippets, and Interactive Labs are in English. Full step-by-step prose below is written in Italian (see docs/README.en.md for the English handbook overview).",
    statusDone: "Verified on HW",
    modules: {
      overview: {
        shortTitle: "Overview",
        title: "RTL8187B Driver Curriculum",
        subtitle:
          "Sanitized live hardware telemetry from NETGEAR WG111v3 in rtl8187-sandbox across 7 modules.",
        summary: "Hardware telemetry dashboard and 7-module interactive curriculum.",
        statusLabel: "Hardware active",
      },
      "modulo-0": {
        shortTitle: "Module 0 · Foundations",
        title: "From Zero: User-Space, USB 2.0 and Hardware Rust",
        subtitle:
          "Mental model of Kernel vs User-Space, USB Control & Bulk transfers, 0xFF00..0xFFFF registers, and low-level Rust.",
        summary:
          "Kernel vs user-space, USB 2.0 Host-Centric architecture, EP0 setup packets, and Rust bit-twiddling.",
        statusLabel: "Completed",
      },
      "modulo-1": {
        shortTitle: "Module 1 · Sandbox & CSR",
        title: "USB Isolation Sandbox & CSR Enumeration (0xFF00..0xFF05)",
        subtitle:
          "Lima/QEMU VM with QMP USB passthrough, kernel module blacklisting, and live MAC verification over EP0.",
        summary:
          "Lima/QEMU isolation via QMP usb-host, rtl8187 blacklist, udev 0666, and initial Control Transfers.",
        statusLabel: "Verified on HW",
      },
      "modulo-2": {
        shortTitle: "Module 2 · 93C46 EEPROM",
        title: "93C46 EEPROM Bit-Banging via EEPROM_CMD",
        subtitle:
          "4-wire Microwire serial protocol on 0xFF50, RCR (0xFF44) auto-detection, and full 128-byte dump.",
        summary:
          "93C46 vs 93C56 detection from RCR_9356SEL, software clock EECS/EESK/EEDI/EEDO, and map decoding.",
        statusLabel: "Verified on HW",
      },
      "modulo-3": {
        shortTitle: "Module 3 · Init & RF",
        title: "MAC Init, Monitor Mode RX_CONF and RTL8225z2 Radio",
        subtitle:
          "Porting rtl8187b_init_hw, Monitor Mode filter RX_CONF, and PLL tuning for 2.4 GHz channels 1–14.",
        summary:
          "Analog power-up, MAC reset, 85 paged writes, RTL8225z2 init, Monitor Mode, PLL 1–14 & TSF clock.",
        statusLabel: "Verified on HW",
      },
      "modulo-4": {
        shortTitle: "Module 4 · Bulk RX & 802.11",
        title: "Bulk 0x83 Streaming, RX Descriptor & 802.11 Frames",
        subtitle:
          "Continuous Bulk IN transfers on Endpoint 0x83, 20-byte rtl8187b_rx_hdr trailer, and zero-copy TLV parsing.",
        summary:
          "Live 2.4 GHz capture, RSSI computation from AGC (14 - agc/2), and SSID/RSN TLV decoding.",
        statusLabel: "Verified on HW",
      },
      "modulo-5": {
        shortTitle: "Module 5 · PCAP & Radiotap",
        title: "PCAP Format, Radiotap & 1–13 Channel Hopping",
        subtitle:
          "Standard DLT_IEEE802_11_RADIO (127) encapsulation, 13-channel rotation, and tcpdump verification.",
        summary:
          "Standard .pcap file writer (24 B global header + 24 B Radiotap) and European 1..13 channel hopping.",
        statusLabel: "Verified on HW",
      },
      "modulo-6": {
        shortTitle: "Module 6 · Live SSE",
        title: "Live SSE Streaming & In-Browser Radio Tuning",
        subtitle:
          "Zero-dependency HTTP/1.1 + Server-Sent Events server in Rust std::net with lock-free AtomicU8 channel control.",
        summary:
          "Real-time 802.11 frame feed and live spectrum from Rust (:5188) with clickable PLL tuning.",
        statusLabel: "Verified on HW",
      },
    },
  },
  it: {
    navGroupLabel: "Percorso didattico",
    searchPlaceholder: "Cerca modulo, registro (0xFF50, RCR) o concetto...",
    tabsAria: "Sezioni del modulo",
    tabs: {
      lezione: "Lezione",
      laboratorio: "Laboratorio interattivo",
      codice: "Codice C ↔ Rust",
      verifica: "Verifica",
    },
    tabsCodeAlt: "Codice del progetto",
    menuBtn: "Menu",
    backOverview: "Torna alla panoramica",
    nextModule: (n) => `Vai al Modulo ${n}`,
    ctaOverview: "Apri Dashboard Live SSE",
    kpi: {
      eepromSig: "Firma EEPROM",
      macVerified: "MAC verificato",
      macNote: "CSR IDR0..5 == EEPROM 0x07..09",
      usbEndpoints: "Endpoint USB",
      usbNote: (i, o) => `${i} IN (0x83, 0x89) · ${o} OUT`,
      progress: "Avanzamento corso",
      progressNote: (d, t) => `Tutti i ${d} su ${t} moduli completati`,
    },
    overview: {
      txChartTitle: "Calibrazione TX Power EEPROM (Canali 1–14)",
      txChartUniform: (hex, cck, ofdm) =>
        `Tutti i 14 canali a ${hex} (CCK ${cck} / OFDM ${ofdm}), mappa RTL8187B`,
      txChartAxis: "Canali Wi-Fi 2,4 GHz (1–14)",
      hwCardTitle: "Identità hardware rilevata",
      hwCardMeta: "Sandbox QEMU",
      hwUsbDevice: "Dispositivo USB",
      hwBusAddr: "Bus / Indirizzo",
    },
    lessonNotice: null,
    statusDone: "Verificato su HW",
    modules: {
      overview: {
        shortTitle: "Panoramica",
        title: "Percorso Driver RTL8187B",
        subtitle:
          "Telemetria hardware dalla NETGEAR WG111v3 in rtl8187-sandbox e stato del corso interattivo in 7 moduli.",
        summary: "Cruscotto hardware e mappa completa dei 7 moduli del progetto.",
        statusLabel: "Hardware attivo",
      },
      "modulo-0": {
        shortTitle: "Modulo 0 · Fondamenti",
        title: "Fondamenti da zero: User-Space, USB 2.0 e Rust",
        subtitle:
          "Tutto il modello mentale prima di scrivere codice: Kernel vs User-Space, USB Control & Bulk, registri 0xFF00 e Rust.",
        summary: "Kernel vs user-space, USB 2.0 Host-Centric, Setup Packet EP0 e basi di Rust hardware.",
        statusLabel: "Completato",
      },
      "modulo-1": {
        shortTitle: "Modulo 1 · Sandbox & CSR",
        title: "Sandbox USB, Endpoint & CSR 0xFF00..0xFF05",
        subtitle:
          "Isolamento Lima/QEMU con passthrough QMP, blacklist driver kernel e lettura live del MAC via EP0.",
        summary: "Isolamento Lima/QEMU via usb-host QMP, blacklist rtl8187, udev MODE=0666 e primi Control Transfer.",
        statusLabel: "Verificato su HW",
      },
      "modulo-2": {
        shortTitle: "Modulo 2 · EEPROM 93C46",
        title: "Bit-Banging EEPROM 93C46 via EEPROM_CMD",
        subtitle:
          "Protocollo seriale Microwire a 4 fili su 0xFF50, rilevamento via RCR (0xFF44) e dump completo dei 128 byte.",
        summary: "Rilevamento 93C46 vs 93C56 da RCR_9356SEL, clock software EECS/EESK/EEDI/EEDO e decodifica mappa.",
        statusLabel: "Verificato su HW",
      },
      "modulo-3": {
        shortTitle: "Modulo 3 · Init & RF",
        title: "Init MAC, Monitor Mode RX_CONF e Radio RTL8225z2",
        subtitle:
          "Porting di rtl8187b_init_hw, filtro RX_CONF in Monitor Mode e sintonia PLL dei canali 1–14 sul transceiver 2,4 GHz.",
        summary: "Accensione analogica, reset MAC, 85 scritture paginate, init RTL8225z2, RX_CONF, PLL 1–14 e TSF.",
        statusLabel: "Verificato su HW",
      },
      "modulo-4": {
        shortTitle: "Modulo 4 · Bulk RX & 802.11",
        title: "Streaming Bulk 0x83, Descrittore RX e Frame 802.11",
        subtitle:
          "Letture continue su Endpoint 0x83 IN, decodifica dei 20 byte rtl8187b_rx_hdr e parsing zero-copy di Beacon e Probe.",
        summary: "Cattura live dall'etere 2,4 GHz, calcolo RSSI da AGC (14 - agc/2) ed estrazione SSID / RSN dai TLV.",
        statusLabel: "Verificato su HW",
      },
      "modulo-5": {
        shortTitle: "Modulo 5 · PCAP & Radiotap",
        title: "Formato PCAP, Radiotap e Channel Hopping 1–13",
        subtitle:
          "Incapsulamento standard DLT_IEEE802_11_RADIO (127), channel hopping automatico su 13 canali e verifica in tcpdump.",
        summary: "Scrittura file .pcap validi (header globale 24 B + packet record + Radiotap 24 B) e rotazione canali 1..13.",
        statusLabel: "Verificato su HW",
      },
      "modulo-6": {
        shortTitle: "Modulo 6 · Live SSE",
        title: "Streaming Live SSE e Controllo Radio dal Browser",
        subtitle:
          "Server HTTP/1.1 + Server-Sent Events in std::net senza dipendenze, concorrenza lock-free con AtomicU8 e dashboard EventSource.",
        summary: "Stream real-time di frame 802.11 e spettro da Rust (porta 5188) con sintonia PLL cliccabile dal vivo.",
        statusLabel: "Verificato su HW",
      },
    },
  },
  es: {
    navGroupLabel: "Plan de estudio",
    searchPlaceholder: "Buscar módulo, registro (0xFF50, RCR) o concepto...",
    tabsAria: "Secciones del módulo",
    tabs: {
      lezione: "Lección",
      laboratorio: "Laboratorio interactivo",
      codice: "Código C ↔ Rust",
      verifica: "Evaluación",
    },
    tabsCodeAlt: "Código del proyecto",
    menuBtn: "Menú",
    backOverview: "Volver al resumen",
    nextModule: (n) => `Ir al Módulo ${n}`,
    ctaOverview: "Abrir Dashboard Live SSE",
    kpi: {
      eepromSig: "Firma EEPROM",
      macVerified: "MAC verificada",
      macNote: "CSR IDR0..5 == EEPROM 0x07..09",
      usbEndpoints: "Endpoints USB",
      usbNote: (i, o) => `${i} IN (0x83, 0x89) · ${o} OUT`,
      progress: "Avance del curso",
      progressNote: (d, t) => `Los ${d} de ${t} módulos completados`,
    },
    overview: {
      txChartTitle: "Calibración TX Power EEPROM (Canales 1–14)",
      txChartUniform: (hex, cck, ofdm) =>
        `Los 14 canales en ${hex} (CCK ${cck} / OFDM ${ofdm}), mapa RTL8187B`,
      txChartAxis: "Canales Wi-Fi 2,4 GHz (1–14)",
      hwCardTitle: "Identidad de hardware detectada",
      hwCardMeta: "Sandbox QEMU",
      hwUsbDevice: "Dispositivo USB",
      hwBusAddr: "Bus / Dirección",
    },
    lessonNotice:
      "Resumen en español activo: la navegación, los encabezados, la comparativa C↔Rust y los Laboratorios Interactivos se muestran en español. Los capítulos extensos inferiores permanecen en italiano (consulta docs/README.es.md para la guía en español).",
    statusDone: "Verificado en HW",
    modules: {
      overview: {
        shortTitle: "Resumen",
        title: "Ruta Driver RTL8187B",
        subtitle:
          "Telemetría anonimizada de NETGEAR WG111v3 en rtl8187-sandbox y estado de la academia en 7 módulos.",
        summary: "Panel de telemetría de hardware y mapa de los 7 módulos del proyecto.",
        statusLabel: "Hardware activo",
      },
      "modulo-0": {
        shortTitle: "Módulo 0 · Fundamentos",
        title: "Desde cero: User-Space, USB 2.0 y Rust de bajo nivel",
        subtitle:
          "Modelo mental de Kernel vs User-Space, Control/Bulk USB, registros 0xFF00..0xFFFF y Rust para hardware.",
        summary: "Kernel vs user-space, USB 2.0 Host-Centric, paquetes Setup EP0 y operaciones bit a bit en Rust.",
        statusLabel: "Completado",
      },
      "modulo-1": {
        shortTitle: "Módulo 1 · Sandbox y CSR",
        title: "Aislamiento USB en Sandbox y Registros CSR 0xFF00..0xFF05",
        subtitle:
          "VM Lima/QEMU con passthrough QMP, blacklist del módulo kernel rtl8187 y lectura MAC en vivo.",
        summary: "Aislamiento Lima/QEMU vía usb-host QMP, blacklist rtl8187, udev 0666 y primeros Control Transfers.",
        statusLabel: "Verificado en HW",
      },
      "modulo-2": {
        shortTitle: "Módulo 2 · EEPROM 93C46",
        title: "Bit-Banging EEPROM 93C46 vía EEPROM_CMD",
        subtitle:
          "Protocolo serie Microwire de 4 hilos en 0xFF50, detección vía RCR (0xFF44) y volcado completo de 128 bytes.",
        summary: "Detección 93C46 vs 93C56 desde RCR_9356SEL, reloj software EECS/EESK/EEDI/EEDO y mapa EEPROM.",
        statusLabel: "Verificado en HW",
      },
      "modulo-3": {
        shortTitle: "Módulo 3 · Init y RF",
        title: "Init MAC, Monitor Mode RX_CONF y Radio RTL8225z2",
        subtitle:
          "Porting de rtl8187b_init_hw, filtro RX_CONF en Monitor Mode y sintonía PLL para canales 1–14 en 2,4 GHz.",
        summary: "Encendido analógico, reset MAC, 85 escrituras paginadas, init RTL8225z2, Monitor Mode y reloj TSF.",
        statusLabel: "Verificado en HW",
      },
      "modulo-4": {
        shortTitle: "Módulo 4 · Bulk RX y 802.11",
        title: "Streaming Bulk 0x83, Descriptor RX y Tramas 802.11",
        subtitle:
          "Lecturas continuas en Endpoint 0x83 IN, decodificación de los 20 bytes rtl8187b_rx_hdr y parser TLV zero-copy.",
        summary: "Captura en vivo en 2,4 GHz, cálculo RSSI desde AGC (14 - agc/2) y extracción de SSID / RSN.",
        statusLabel: "Verificado en HW",
      },
      "modulo-5": {
        shortTitle: "Módulo 5 · PCAP y Radiotap",
        title: "Formato PCAP, Radiotap y Channel Hopping 1–13",
        subtitle:
          "Encapsulado estándar DLT_IEEE802_11_RADIO (127), rotación automática de 13 canales y validación en tcpdump.",
        summary: "Escritura de archivos .pcap válidos (24 B globales + 24 B Radiotap) y salto entre canales 1..13.",
        statusLabel: "Verificado en HW",
      },
      "modulo-6": {
        shortTitle: "Módulo 6 · Live SSE",
        title: "Streaming en Vivo SSE y Control de Radio desde el Navegador",
        subtitle:
          "Servidor HTTP/1.1 + Server-Sent Events en std::net sin dependencias con control atómico AtomicU8 y EventSource.",
        summary: "Flujo en tiempo real de tramas 802.11 y espectro desde Rust (:5188) con sintonía PLL interactiva.",
        statusLabel: "Verificado en HW",
      },
    },
  },
};
