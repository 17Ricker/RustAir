import { SNAPSHOT } from "../data/course";

export interface RfLabState {
  rxConfMask: number;
  selectedChannel: number;
}

interface RxBitDef {
  bit: number;
  name: string;
  detail: string;
  editable: boolean;
}

/** Bit documentati di RX_CONF (0xFF44) secondo `rtl818x.h`. */
export const RX_CONF_BITS: RxBitDef[] = [
  { bit: 0, name: "MONITOR (AAP)", detail: "Accetta tutti i frame, anche quelli non destinati al nostro MAC: è il cuore del Monitor Mode.", editable: true },
  { bit: 1, name: "NICMAC (APM)", detail: "Accetta i frame il cui indirizzo di destinazione coincide con il MAC in IDR0..IDR5.", editable: true },
  { bit: 2, name: "MULTICAST (AM)", detail: "Accetta i frame multicast (bit I/G del primo ottetto = 1, escluso broadcast).", editable: true },
  { bit: 3, name: "BROADCAST (AB)", detail: "Accetta i frame inviati a FF:FF:FF:FF:FF:FF (es. Beacon, Probe Request).", editable: true },
  { bit: 5, name: "FCS (ACRC32)", detail: "Consegna anche i frame con CRC-32 errato: utile per analisi del rumore radio.", editable: true },
  { bit: 6, name: "9356SEL", detail: "Bit di sola lettura del Modulo 2: 1 = EEPROM 93C56, 0 = 93C46.", editable: false },
  { bit: 18, name: "DATA", detail: "Accetta i frame 802.11 di tipo Data (type = 2).", editable: true },
  { bit: 19, name: "CTRL", detail: "Accetta i frame di controllo (type = 1): ACK, RTS, CTS, Block Ack.", editable: true },
  { bit: 20, name: "MGMT", detail: "Accetta i frame di gestione (type = 0): Beacon, Probe, Auth, Assoc.", editable: true },
  { bit: 21, name: "ADDR3", detail: "Filtra in base al terzo indirizzo (Addr3) dell'header MAC.", editable: true },
  { bit: 22, name: "PM", detail: "Filtro legato al Power Management delle stazioni.", editable: true },
  { bit: 23, name: "BSSID (CBSSID)", detail: "Controlla il BSSID: se MONITOR è spento, scarta i frame di altre reti.", editable: true },
  { bit: 28, name: "RX_AUTORESETPHY", detail: "Resetta automaticamente il PHY dopo un errore di ricezione.", editable: true },
  { bit: 31, name: "ONLYERLPKT", detail: "Early RX: inizia il trasferimento USB prima che il frame sia completo.", editable: true },
];

/** Campi multi-bit fissi (FIFO threshold e Max DMA) usati dal driver Linux. */
const FIXED_FIELDS_MASK = (7 << 13) | (7 << 10);

export const RX_PRESETS: { id: string; label: string; mask: number; note: string }[] = [
  {
    id: "station",
    label: "Stazione (Linux start)",
    mask: (1 << 20) | (1 << 18) | (1 << 3) | (1 << 1) | (1 << 23) | FIXED_FIELDS_MASK | (1 << 28) | (1 << 31),
    note: "Valore scritto da rtl8187_start() per RTL8187B: solo i frame per il nostro MAC o in broadcast della nostra rete.",
  },
  {
    id: "monitor",
    label: "Monitor Mode (Modulo 3)",
    mask:
      (1 << 0) | (1 << 1) | (1 << 3) | (1 << 18) | (1 << 19) | (1 << 20) | (1 << 23) |
      FIXED_FIELDS_MASK | (1 << 28) | (1 << 31),
    note: "Valore scritto da enable_monitor_mode() nel nostro driver Rust: aggiunge MONITOR e CTRL.",
  },
  {
    id: "forensic",
    label: "Monitor + FCS errati",
    mask:
      (1 << 0) | (1 << 1) | (1 << 2) | (1 << 3) | (1 << 5) | (1 << 18) | (1 << 19) | (1 << 20) |
      FIXED_FIELDS_MASK | (1 << 28) | (1 << 31),
    note: "Come rtl8187_configure_filter() con FIF_FCSFAIL: vediamo anche i frame corrotti.",
  },
];

/** Parole PLL del registro RF 0x07 (rtl8225_chan[]). */
export const RTL8225_CHAN = [
  0x085c, 0x08dc, 0x095c, 0x09dc, 0x0a5c, 0x0adc, 0x0b5c, 0x0bdc, 0x0c5c, 0x0cdc, 0x0d5c, 0x0ddc,
  0x0e5c, 0x0f72,
];

export function channelToFreq(ch: number): number {
  return ch === 14 ? 2484 : 2407 + ch * 5;
}

function hex(v: number, digits: number): string {
  return `0x${(v >>> 0).toString(16).toUpperCase().padStart(digits, "0")}`;
}

function bitOn(mask: number, bit: number): boolean {
  return ((mask >>> bit) & 1) === 1;
}

interface FrameScenario {
  label: string;
  verdict: (mask: number) => boolean;
}

const FRAME_SCENARIOS: FrameScenario[] = [
  {
    label: "Beacon di un Access Point vicino (Mgmt, broadcast, altro BSSID)",
    verdict: (m) => bitOn(m, 20) && (bitOn(m, 0) || (bitOn(m, 3) && !bitOn(m, 23))),
  },
  {
    label: "Probe Request di uno smartphone (Mgmt, broadcast)",
    verdict: (m) => bitOn(m, 20) && (bitOn(m, 0) || bitOn(m, 3)),
  },
  {
    label: "Frame Data tra due dispositivi di un'altra rete",
    verdict: (m) => bitOn(m, 18) && bitOn(m, 0),
  },
  {
    label: "Frame Data indirizzato al nostro MAC 02:1E:2A:00:00:01",
    verdict: (m) => bitOn(m, 18) && (bitOn(m, 0) || bitOn(m, 1)),
  },
  {
    label: "ACK / RTS / CTS (Control)",
    verdict: (m) => bitOn(m, 19) && bitOn(m, 0),
  },
  {
    label: "Frame Mgmt con CRC-32 corrotto",
    verdict: (m) => bitOn(m, 20) && bitOn(m, 5) && bitOn(m, 0),
  },
];

function renderSpectrumSvg(selected: number): string {
  const w = 680;
  const h = 210;
  const padL = 28;
  const padR = 20;
  const top = 26;
  const base = 160;
  const fMin = 2400;
  const fMax = 2496;
  const x = (f: number): number => padL + ((f - fMin) / (fMax - fMin)) * (w - padL - padR);

  const tuned = new Set((SNAPSHOT.mod3?.channelSweeps ?? []).map((s) => s.channel));

  const curves = Array.from({ length: 14 }, (_v, i) => i + 1)
    .map((ch) => {
      const fc = channelToFreq(ch);
      const isSel = ch === selected;
      const x0 = x(fc - 11);
      const x1 = x(fc + 11);
      const xc = x(fc);
      const peak = isSel ? top : top + 46;
      const stroke = isSel ? "#1b6c80" : tuned.has(ch) ? "#5f99a8" : "#c4ccd0";
      const sw = isSel ? 2.4 : 1.2;
      const fill = isSel ? "#e4f0f3" : "none";
      return `<path d="M ${x0} ${base} Q ${xc} ${peak - (base - peak) * 0.35} ${x1} ${base}" fill="${fill}" fill-opacity="0.85" stroke="${stroke}" stroke-width="${sw}" />`;
    })
    .join("");

  const labels = Array.from({ length: 14 }, (_v, i) => i + 1)
    .map((ch) => {
      const isSel = ch === selected;
      return `<text x="${x(channelToFreq(ch))}" y="${base + 18}" text-anchor="middle" font-family="IBM Plex Mono, monospace" font-size="11" fill="${isSel ? "#1b6c80" : "#5d5f60"}" font-weight="${isSel ? 600 : 400}">${ch}</text>`;
    })
    .join("");

  const ticks = [2400, 2412, 2437, 2462, 2484]
    .map(
      (f) =>
        `<text x="${x(f)}" y="${base + 40}" text-anchor="middle" font-family="IBM Plex Sans, sans-serif" font-size="11" fill="#5d5f60">${f}</text>`
    )
    .join("");

  return `
    <svg viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="Spettro dei 14 canali Wi-Fi a 2,4 GHz con il canale ${selected} evidenziato">
      <line x1="${padL}" y1="${base}" x2="${w - padR}" y2="${base}" stroke="#cdced1" stroke-width="1.5" />
      ${curves}
      ${labels}
      ${ticks}
      <text x="${w - padR}" y="${base + 40}" text-anchor="end" font-family="IBM Plex Sans, sans-serif" font-size="11" fill="#5d5f60">MHz</text>
    </svg>
  `;
}

export function renderRfMonitorLab(st: RfLabState): string {
  const mask = st.rxConfMask >>> 0;
  const ch = Math.max(1, Math.min(14, st.selectedChannel));
  const pll = RTL8225_CHAN[ch - 1];
  const freq = channelToFreq(ch);
  const mod3 = SNAPSHOT.mod3;
  const sweep = mod3?.channelSweeps.find((s) => s.channel === ch);
  const cal = SNAPSHOT.decoded.channels.find((c) => c.channel === ch);
  const activePreset = RX_PRESETS.find((p) => p.mask >>> 0 === mask);

  const bitRows = RX_CONF_BITS.map((b) => {
    const on = bitOn(mask, b.bit);
    const btn = b.editable
      ? `<button type="button" class="btn ${on ? "btn-active" : ""}" data-rx-bit="${b.bit}" aria-pressed="${on}">${on ? "1" : "0"}</button>`
      : `<span class="status-pill pill-neutral mono">sola lettura</span>`;
    return `
      <tr>
        <td class="num mono">${b.bit}</td>
        <td class="mono">${b.name}</td>
        <td style="font-size: 13px;">${b.detail}</td>
        <td>${btn}</td>
      </tr>
    `;
  }).join("");

  const scenarioRows = FRAME_SCENARIOS.map((s) => {
    const ok = s.verdict(mask);
    return `
      <tr>
        <td style="font-size: 13px;">${s.label}</td>
        <td><span class="status-pill ${ok ? "pill-positive" : "pill-neutral"}">${ok ? "Ricevuto" : "Scartato"}</span></td>
      </tr>
    `;
  }).join("");

  const binary = (mask >>> 0).toString(2).padStart(32, "0").replace(/(.{4})/g, "$1 ").trim();

  const chanButtons = Array.from({ length: 14 }, (_v, i) => i + 1)
    .map(
      (c) =>
        `<button type="button" class="btn ${c === ch ? "btn-active" : ""}" data-rf-chan="${c}">Ch ${c}</button>`
    )
    .join("");

  const sweepRows = (mod3?.channelSweeps ?? [])
    .map(
      (s) => `
      <tr>
        <td class="num mono">${s.channel}</td>
        <td class="num mono">${s.freqMhz}</td>
        <td class="num mono">${s.pllWordHex}</td>
        <td class="num mono">${s.txGainCckHex}</td>
        <td class="num mono">${s.txGainOfdmHex}</td>
      </tr>`
    )
    .join("");

  return `
    <div class="stack-24">
      <div class="grid-2-1">
        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">Configuratore RX_CONF (0xFF44)</h2>
              <div class="card-meta">Accendi e spegni i bit: il filtro hardware decide quali frame arrivano sull'endpoint 0x83</div>
            </div>
            <span class="card-meta mono">${hex(mask, 8)}</span>
          </div>
          <div class="btn-row" style="margin-bottom: 14px;">
            ${RX_PRESETS.map(
              (p) =>
                `<button type="button" class="btn ${activePreset?.id === p.id ? "btn-active" : ""}" data-rx-preset="${p.id}">${p.label}</button>`
            ).join("")}
          </div>
          <div class="card-raised" style="margin-bottom: 14px;">
            <div class="field-label">Valore binario a 32 bit (bit 31 a sinistra)</div>
            <div class="mono" style="font-size: 13px; margin-top: 6px;">${binary}</div>
            <p style="margin: 8px 0 0 0; font-size: 13px;">${
              activePreset
                ? activePreset.note
                : "Maschera personalizzata. I bit 10..15 (FIFO threshold e Max RX DMA) restano fissi a 111b come nel driver Linux."
            }</p>
          </div>
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Bit</th><th>Nome</th><th>Effetto</th><th>Stato</th></tr></thead>
              <tbody>${bitRows}</tbody>
            </table>
          </div>
        </div>

        <div class="stack-24">
          <div class="card">
            <div class="card-header">
              <h2 class="card-title">Cosa passa il filtro?</h2>
              <span class="card-meta">Simulazione didattica</span>
            </div>
            <div class="table-wrap">
              <table class="data-table">
                <thead><tr><th>Frame in aria</th><th>Esito</th></tr></thead>
                <tbody>${scenarioRows}</tbody>
              </table>
            </div>
          </div>

          <div class="card">
            <div class="card-header">
              <h2 class="card-title">Telemetria reale dal silicio</h2>
              <span class="card-meta">${mod3 ? mod3.hwRev : "Non disponibile"}</span>
            </div>
            ${
              mod3
                ? `
              <div class="table-wrap">
                <table class="data-table">
                  <tbody>
                    <tr><td>ASIC rev (0xFFFE, pagina 1)</td><td class="num mono">${mod3.asicRev} · ${mod3.asicRev === 0 ? "bitbang 3 fili" : "8051"}</td></tr>
                    <tr><td>Durata rtl8187b_init_hw</td><td class="num mono">${mod3.initDurationMs} ms</td></tr>
                    <tr><td>CMD (0xFF37)</td><td class="num mono">${mod3.cmdRegHex}</td></tr>
                    <tr><td>MSR (0xFF58)</td><td class="num mono">${mod3.msrRegHex}</td></tr>
                    <tr><td>RX_CONF riletto</td><td class="num mono">${mod3.rxConfHex}</td></tr>
                    <tr><td>TSFT dopo 50 ms</td><td class="num mono">+${mod3.tsfDeltaUs.toLocaleString("it-IT")} µs</td></tr>
                  </tbody>
                </table>
              </div>`
                : `<p class="card-meta">Esegui cargo run nella sandbox per generare il blocco mod3.</p>`
            }
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">Sintetizzatore RTL8225z2 · Canale ${ch} (${freq} MHz)</h2>
            <div class="card-meta">Ogni canale occupa circa 22 MHz: solo 1, 6 e 11 non si sovrappongono</div>
          </div>
          <span class="card-meta mono">RF reg 0x07 = ${hex(pll, 4)}</span>
        </div>
        <div class="btn-row" style="margin-bottom: 14px;">${chanButtons}</div>
        <div class="svg-wrap" style="margin-bottom: 14px;">${renderSpectrumSvg(ch)}</div>
        <div class="grid-2">
          <div class="card-raised">
            <div class="field-label">Parola PLL inviata sul bus a 3 fili</div>
            <div class="mono" style="font-size: 13px; margin-top: 6px;">
              rtl8225_write(0x07, ${hex(pll, 4)})<br/>
              bangdata = (${hex(pll, 4)} &lt;&lt; 4) | 0x7 = ${hex(((pll << 4) | 7) & 0xffff, 4)}<br/>
              16 bit MSB-first: ${(((pll << 4) | 7) & 0xffff).toString(2).padStart(16, "0")}
            </div>
          </div>
          <div class="card-raised">
            <div class="field-label">Calibrazione TX dalla EEPROM e guadagni applicati</div>
            <div class="mono" style="font-size: 13px; margin-top: 6px;">
              EEPROM raw: ${cal ? hex(cal.rawByte, 2) : "n/d"} (CCK=${cal?.cckNibble ?? "?"}, OFDM=${cal?.ofdmNibble ?? "?"}) · word ${cal ? hex(cal.wordOffset, 2) : "n/d"}<br/>
              ${
                sweep
                  ? `Misurato su HW: TX_GAIN_CCK=${sweep.txGainCckHex}, TX_GAIN_OFDM=${sweep.txGainOfdmHex}`
                  : "Canale non incluso nello sweep reale (1, 6, 11): valori calcolati identici perché tutti i canali valgono 0x9A."
              }
            </div>
          </div>
        </div>
        ${
          sweepRows
            ? `
          <div class="table-wrap" style="margin-top: 14px;">
            <table class="data-table">
              <thead><tr><th>Canale</th><th>MHz</th><th>PLL 0x07</th><th>TX_GAIN_CCK</th><th>TX_GAIN_OFDM</th></tr></thead>
              <tbody>${sweepRows}</tbody>
            </table>
          </div>`
            : ""
        }
      </div>
    </div>
  `;
}
