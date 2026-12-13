<p align="center"><img src="docs/media/icon.svg" width="112" alt="Icono rtl8187-macos-rs"></p>

<h1 align="center">rtl8187-macos-rs</h1>

<p align="center"><b>Comunícate directamente con un adaptador Wi-Fi de 2,4 GHz en Rust user-space puro.</b><br>
Un controlador en 7 módulos, sniffer pasivo IEEE 802.11 y Academia interactiva para Realtek RTL8187B (<code>0846:4260</code>).<br>
Sin extensiones de kernel en macOS, sin inyección de paquetes y sin telemetría de red.</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--2.0--only-1c1d22?style=flat-square" alt="Licencia GPL-2.0-only"></a>
  <img src="https://img.shields.io/badge/Rust-1.75%2B-1c1d22?style=flat-square" alt="Rust 1.75 o superior">
  <img src="https://img.shields.io/badge/RTL8187B-0846%3A4260-1b6c80?style=flat-square" alt="Realtek RTL8187B 0846:4260">
  <a href="https://github.com/17Ricker/rtl8187-macos-rs/actions/workflows/ci.yml"><img src="https://github.com/17Ricker/rtl8187-macos-rs/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://17ricker.github.io/rtl8187-macos-rs/?lang=es"><img src="https://img.shields.io/badge/Academy-Live%20Demo-1b6c80?style=flat-square" alt="Academia interactiva"></a>
</p>

<p align="center"><a href="README.md">English</a> · <a href="README.it.md">Italiano</a> · <b>Español</b></p>

<p align="center"><img src="docs/media/es/academy-overview.png" width="820" alt="Vista general de rtl8187-rs Academy con telemetría de hardware, gráfico TX Power EEPROM y plan de 7 módulos"></p>

## Por qué

Estudiar o escribir un controlador inalámbrico suele implicar módulos del kernel en C, riesgo de *kernel panic* y firma de drivers, especialmente en macOS Apple Silicon donde adaptadores USB clásicos como el NETGEAR WG111v3 (`0846:4260`) perdieron soporte hace años.

`rtl8187-macos-rs` traslada toda la lógica del controlador a **Rust user-space sin privilegios de kernel** sobre `libusb` (`rusb`), ejecutado dentro de una VM Linux aislada con passthrough USB (`rtl8187-sandbox` en Lima/QEMU). Cada escritura en registros, pulso de reloj EEPROM Microwire, cálculo PLL y decodificación 802.11 queda documentado y verificable en la Academia interactiva.

## Qué incluye

Índices multilingües de los módulos: [`docs/README.es.md`](docs/README.es.md) · [`docs/README.en.md`](docs/README.en.md) · [`docs/README.it.md`](docs/README.it.md)

| Módulo | Contenido | Código y Guía |
| :--- | :--- | :--- |
| **Módulo 0** | Kernel vs. user-space, USB 2.0 Control/Bulk, arquitectura RTL8187B | [`docs/modulo-00-fondamenti-da-zero.md`](docs/modulo-00-fondamenti-da-zero.md) |
| **Módulo 1** | `rusb`/`libusb`, sandbox QMP aislado, 9 endpoints y CSR `0xFF00..0xFF05` | [`src/usb_io.rs`](src/usb_io.rs), [`docs/modulo-01-usb-sandbox-e-registri.md`](docs/modulo-01-usb-sandbox-e-registri.md) |
| **Módulo 2** | Bit-banging 4 hilos EEPROM Microwire `93C46` (`0xFF50`) | [`src/eeprom.rs`](src/eeprom.rs), [`docs/modulo-02-eeprom-93c46-bitbanging.md`](docs/modulo-02-eeprom-93c46-bitbanging.md) |
| **Módulo 3** | Init MAC (`85` escrituras paginadas), Monitor `RX_CONF (0xFF44)`, PLL `RTL8225z2` y TSF | [`src/rtl8187b.rs`](src/rtl8187b.rs), [`src/rf_rtl8225.rs`](src/rf_rtl8225.rs), [`docs/modulo-03-init-mac-monitor-rtl8225.md`](docs/modulo-03-init-mac-monitor-rtl8225.md) |
| **Módulo 4** | Captura Bulk IN `0x83`, descriptor `rtl8187b_rx_hdr` (`20 B`), parser 802.11 + TLV | [`src/rx_80211.rs`](src/rx_80211.rs), [`docs/modulo-04-bulk-rx-80211-parser.md`](docs/modulo-04-bulk-rx-80211-parser.md) |
| **Módulo 5** | Escritor `libpcap` + Radiotap (`DLT 127`) y channel hopping europeo 1–13 | [`src/pcap_radiotap.rs`](src/pcap_radiotap.rs), [`docs/modulo-05-pcap-radiotap-channel-hopping.md`](docs/modulo-05-pcap-radiotap-channel-hopping.md) |
| **Módulo 6** | Servidor HTTP/SSE sin dependencias (`:5188`) y sintonización en tiempo real | [`src/live_server.rs`](src/live_server.rs), [`docs/modulo-06-streaming-live-sse-dashboard.md`](docs/modulo-06-streaming-live-sse-dashboard.md) |

<p align="center"><img src="docs/media/en/academy-live-lab.png" width="820" alt="Panel Live SSE del Módulo 6 con selector de canales 1-13 y espectro en tiempo real"></p>

## Cómo funciona

```text
WG111v3 físico (0846:4260)
  ├── USB Control EP0 (bRequest = 0x05, wIndex = página 0..3)
  │     ├── CSR IDR0..5 (0xFF00..0xFF05) y RCR / RX_CONF (0xFF44)
  │     ├── Bit-banging Microwire 93C46 sobre EEPROM_CMD (0xFF50)
  │     ├── rtl8187b_init_hw (85 escrituras paginadas) y PLL RTL8225z2 (0xFF80)
  │     └── Apagado limpio: rtl8187b_stop (RF stop + ANAPARAM_OFF + VCOOFF)
  └── USB Bulk IN EP 0x83 (transferencias de 2500 B)
        ├── Descriptor hardware RTL8187B de 20 B (flags, TSF mac_time, AGC -> dBm)
        ├── Parser zero-copy IEEE 802.11 MAC + TLV (Beacon, Probe, Ctrl, Data)
        ├── Escritor estándar libpcap + Radiotap 24 B (DLT_IEEE802_11_RADIO = 127)
        └── Stream loopback HTTP/SSE en vivo (127.0.0.1:5188 -> Academia :5187)
```

1. **Detección y validación:** reclama la interfaz USB `0`, lee la firma EEPROM `0x8129` (`93C46`) y verifica que `IDR0..5` coincida con las palabras EEPROM `0x07..0x09`.
2. **Encendido de radio y Monitor Mode:** aplica la secuencia `rtl8187b_init_hw` de 85 escrituras, arranca el transceptor `RTL8225z2`, activa Monitor Mode en `RX_CONF (0xFF44)` y sintoniza canales de 2,4 GHz `1..13`.
3. **Captura o streaming en vivo:** lee tramas Bulk IN `0x83`, procesa los 20 bytes de metadatos hardware, exporta archivos `.pcap` para Wireshark o emite eventos SSE hacia la [Academia en línea](https://17ricker.github.io/rtl8187-macos-rs/?lang=es).

## Requisitos

- **Toolchain de Rust:** `>= 1.75` (`rustc`, `cargo`) + `libusb-1.0` (`libusb-1.0-0-dev` y `pkg-config` en Debian/Ubuntu)
- **Node.js y npm:** `>= 20` (para [`academy/`](academy/))
- **Python:** `>= 3.10` (para los scripts en `scripts/`)
- **Aislamiento opcional en macOS:** `Lima` + `QEMU` ([`sandbox/lima-sandbox.yaml`](sandbox/lima-sandbox.yaml)) para passthrough USB sin instalar drivers en el host

## Inicio rápido

### Explorar sin hardware

Puedes ejecutar todas las pruebas unitarias (parser, EEPROM, PLL, validación CORS) y abrir la Academia en cualquier equipo sin adaptador USB físico:

```bash
git clone https://github.com/17Ricker/rtl8187-macos-rs.git
cd rtl8187-macos-rs

cargo test --verbose
cd academy && npm ci && npx tsc --noEmit && npm run dev
```

O abre directamente la demo publicada en **[17ricker.github.io/rtl8187-macos-rs](https://17ricker.github.io/rtl8187-macos-rs/?lang=es)**.

### Ejecutar con hardware real (VM Lima/QEMU en macOS)

```bash
# 1. Inicia la sandbox Linux aislada y conecta el NETGEAR WG111v3 (0846:4260) por QMP
limactl start sandbox/lima-sandbox.yaml --name rtl8187-sandbox
python3 scripts/usb_sandbox.py attach

# 2. Ejecuta el flujo completo Módulos 1..5 con apagado seguro de la radio
limactl shell --workdir /workspace/rtl8187-macos-rs rtl8187-sandbox -- cargo run

# 3. Captura CLI independiente de 10s con channel hopping -> .pcap Radiotap
limactl shell --workdir /workspace/rtl8187-macos-rs rtl8187-sandbox -- \
  cargo run -- --sniff --duration 10 --out captures/sniff.pcap

# 4. Inicia el servidor HTTP/SSE (:5188) para el Panel en Vivo del Módulo 6
limactl shell --workdir /workspace/rtl8187-macos-rs rtl8187-sandbox -- \
  cargo run -- --live --port 5188
```

## Privacidad y seguridad

- **Estrictamente solo recepción (RX-only):** no implementa inyección de tramas ni ataques de desautenticación.
- **Puente HTTP/SSE solo loopback:** el Módulo 6 escucha únicamente en `127.0.0.1` y valida `Origin` contra valores exactos `http://127.0.0.1[:puerto]` / `http://localhost[:puerto]`.
- **Sin BSSID reales ni rutas privadas:** `.gitignore` excluye `captures/` y `*.pcap*`; el snapshot de [`hardware-snapshot.json`](academy/src/data/hardware-snapshot.json) emplea direcciones de laboratorio (`02:1E:2A:00:00:01` / `02:AA:BB:CC:DD:XX`) y SSIDs sintéticos (`Lab-WiFi-01..N`).
- **Auditoría automatizada:** tanto el hook [`pre-commit`](scripts/privacy_audit.py) como [GitHub Actions CI](.github/workflows/ci.yml) ejecutan `python3 scripts/privacy_audit.py` en cada cambio.

## FAQ

**¿Necesito el adaptador físico WG111v3 para seguir el curso?**
No. Los tests unitarios y los 7 módulos de la Academia (lecciones, comparativas C ↔ Rust, laboratorios interactivos y cuestionarios) funcionan con el snapshot anonimizado incluido.

**¿Instala extensiones de kernel en macOS?**
No. Todo el acceso USB ocurre dentro de la VM Linux `Lima`/`QEMU` (`rtl8187-sandbox`) mediante passthrough `usb-host`, manteniendo intacto tu Mac.

**¿Puede transmitir tramas o desconectar dispositivos?**
No. Configura `RX_CONF` únicamente para escucha pasiva y ejecuta solo el apagado limpio de la radio al finalizar.

**¿Qué debo hacer si genero capturas reales antes de subir cambios?**
`.gitignore` ya bloquea `captures/` y archivos `*.pcap*`. Si regeneras `academy/src/data/hardware-snapshot.json`, ejecuta `python3 scripts/sanitize_snapshot.py --in-place` y luego `python3 scripts/privacy_audit.py`.

## Arquitectura

```text
src/
├── main.rs            CLI (--help, --sniff, --live), flujo Módulos 1..5 y export JSON
├── usb_io.rs          Lectura/escritura Control EP0, 9 endpoints y registros CSR IDR0..5
├── eeprom.rs          Bit-banging 93C46/93C56 Microwire de 4 hilos y decodificador TX/MAC
├── rtl8187b.rs        85 escrituras paginadas, Monitor RX_CONF (0xFF44), TSF y stop seguro
├── rf_rtl8225.rs      Sintetizador PLL RTL8225z2 de 3 hilos (canales 1..14) y sintonización
├── rx_80211.rs        Streaming Bulk IN 0x83, trailer hardware de 20 B, parser 802.11 + TLV
├── pcap_radiotap.rs   Escritor libpcap + Radiotap de 24 B y channel hopping 1..13
└── live_server.rs     Servidor HTTP/1.1 + hub SSE loopback con validación CORS estricta
academy/               Aplicación web educativa TypeScript + Vite sin frameworks (EN / IT / ES)
docs/                  Guías detalladas de cada módulo y capturas de la documentación
scripts/               privacy_audit.py, sanitize_snapshot.py, usb_sandbox.py
sandbox/               Configuración aislada Lima/QEMU Ubuntu ARM64 para passthrough USB
```

## Seguridad

Consulta [SECURITY.md](SECURITY.md) para ver los límites del puente HTTP/SSE local, avisos sobre geolocalización por BSSID y el canal privado mediante GitHub Security Advisories.

## Licencia

[GPL-2.0-only](LICENSE) © 2026 17Ricker — Tablas de registros y secuencias de inicialización portadas desde el controlador original del kernel Linux `drivers/net/wireless/realtek/rtl818x/rtl8187/` (Michael Wu, Andrea Merello y colaboradores de Realtek).
