# Modulo 6 (Avanzato) — Streaming Live SSE e Controllo Radio dal Browser

> Obiettivo: trasformare il driver user-space della **NETGEAR WG111v3** (`0846:4260`) in uno sniffer **real-time** interattivo con un ponte HTTP/1.1 + **Server-Sent Events (SSE)** in Rust puro (`std::net`), collegato alla web app TypeScript su `http://127.0.0.1:5187/#modulo-6/laboratorio`.

File del modulo:

- [`src/live_server.rs`](../src/live_server.rs) — server HTTP/1.1 + SSE multi-client (`TcpListener`, `SseHub`, `LiveControl`) e controllo atomico del canale radio.
- [`src/main.rs`](../src/main.rs) — flag CLI `--live`, `--port`, `--channel`, `--dwell`.
- [`academy/src/labs/liveStreamLab.ts`](../academy/src/labs/liveStreamLab.ts) — dashboard real-time basata su `EventSource` con spettro 1–13, tabella Access Point, feed live e bottoni per sintonizzare la radio al volo.

---

## 1. Architettura End-to-End USB → Browser

```mermaid
flowchart LR
    WG["NETGEAR WG111v3<br/>RTL8187B + RTL8225z2"] -->|"Bulk IN 0x83 + Control EP0"| USB["Thread USB Rust<br/>read_bulk + set_channel"]
    USB -->|"try_send (SyncSender 64)"| HUB["SseHub + LiveControl (AtomicU8)"]
    HUB -->|"SSE text/event-stream :5188"| UI["Browser TypeScript<br/>EventSource (:5187)"]
    UI -->|"fetch /api/channel?ch=..."| HTTP["Thread HTTP :5188"]
    HTTP -->|"target_channel.store()"| HUB
```

---

## 2. Endpoint HTTP/1.1 + SSE (`127.0.0.1:5188`)

| Endpoint | Metodo | Descrizione |
| :--- | :--- | :--- |
| `/events` | `GET` | Stream SSE (`Content-Type: text/event-stream`) che emette `event: frame` per ogni pacchetto 802.11 valido ed `event: stats` ogni 400 ms |
| `/api/status` | `GET` | Ritorna subito l'ultimo JSON `stats` (`hwRev`, `mode`, `activeChannel`, `fps`, `totalFrames`, `channelCounts`, `accessPoints`) |
| `/api/channel?ch=1..13` | `GET` | Blocca immediatamente il sintetizzatore PLL dell'RTL8225z2 sul canale richiesto |
| `/api/channel?mode=hop` | `GET` | Riattiva la rotazione automatica sui 13 canali europei |

Tutte le risposte includono `Access-Control-Allow-Origin: *` per consentire la comunicazione diretta tra `http://127.0.0.1:5187` (Vite) e `http://127.0.0.1:5188` (Rust).

---

## 3. Come avviare lo Streaming Live

1. Avvia il server SSE nella sandbox `rtl8187-sandbox`:

```bash
limactl shell --workdir /workspace/rtl8187-macos-rs rtl8187-sandbox -- cargo run -- --live --port 5188
```

2. Apri la piattaforma didattica `http://127.0.0.1:5187/#modulo-6/laboratorio`: la dashboard si connette automaticamente via `EventSource` a `http://127.0.0.1:5188/events`, mostra lo spettro dei 13 canali in tempo reale, la tabella degli Access Point e il feed dei pacchetti, e permette di bloccare la radio su qualsiasi canale con un clic.

Puoi anche fissare un canale iniziale o il dwell time da terminale:

```bash
cargo run -- --live --port 5188 --channel 1
cargo run -- --live --dwell 250
```
