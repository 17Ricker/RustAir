import { SNAPSHOT } from "../data/course";
import type { PcapSampleRecord } from "../data/types";

export interface PcapLabState {
  presentMask: number;
  selectedSampleIdx: number;
}

interface RadiotapBitDef {
  bit: number;
  name: string;
  align: number;
  size: number;
  detail: string;
}

const RADIOTAP_BITS: RadiotapBitDef[] = [
  { bit: 0, name: "TSFT", align: 8, size: 8, detail: "Timestamp hardware TSF a 64 bit (u64 LE, µs)." },
  { bit: 1, name: "Flags", align: 1, size: 1, detail: "Bit 0x10 = FCS incluso; 0x02 = Short Preamble; 0x40 = Bad FCS." },
  { bit: 2, name: "Rate", align: 1, size: 1, detail: "Velocità di trasmissione/ricezione in unità da 500 Kbps." },
  { bit: 3, name: "Channel", align: 2, size: 4, detail: "Frequenza centrale in MHz (u16) + flag spettro 2GHz/CCK/OFDM (u16)." },
  { bit: 5, name: "dBm Signal", align: 1, size: 1, detail: "Potenza segnale antenna con segno i8 (es. -25 dBm)." },
  { bit: 11, name: "Antenna", align: 1, size: 1, detail: "Indice dell'antenna fisica che ha ricevuto il frame (0 o 1)." },
];

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function alignUp(offset: number, align: number): number {
  return Math.ceil(offset / align) * align;
}

function computeRadiotapLayout(presentMask: number): {
  totalLen: number;
  rows: { name: string; align: number; pad: number; offset: number; size: number }[];
} {
  let cursor = 8; // Base Radiotap Header (it_version, it_pad, it_len, it_present)
  const rows: { name: string; align: number; pad: number; offset: number; size: number }[] = [];

  for (const field of RADIOTAP_BITS) {
    if (((presentMask >>> field.bit) & 1) === 0) continue;
    const aligned = alignUp(cursor, field.align);
    const pad = aligned - cursor;
    rows.push({
      name: field.name,
      align: field.align,
      pad,
      offset: aligned,
      size: field.size,
    });
    cursor = aligned + field.size;
  }
  return { totalLen: cursor, rows };
}

function renderHexBytes(hexStr: string, highlightLen: number): string {
  const bytes = hexStr.trim().split(/\s+/).filter(Boolean);
  return bytes
    .map((b, idx) => {
      const hi = idx < highlightLen;
      const bg = hi ? "#e4f0f3" : "#f3f6f7";
      const fg = hi ? "#1b6c80" : "#353736";
      return `<span class="mono tabular" style="display:inline-block;padding:2px 6px;margin:2px;border:1px solid #d8dddf;border-radius:3px;background:${bg};color:${fg};font-size:13px;">${escapeHtml(b)}</span>`;
    })
    .join("");
}

function renderHoppingChartSvg(): string {
  const hops = SNAPSHOT.mod5?.hopChannels ?? [];
  if (hops.length === 0) {
    return `<p class="card-meta">Nessun dato di channel hopping disponibile nello snapshot.</p>`;
  }

  const w = 640;
  const h = 190;
  const padL = 38;
  const padR = 14;
  const padT = 18;
  const padB = 34;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const maxPkts = Math.max(10, ...hops.map((c) => c.packets));
  const slotW = plotW / hops.length;

  const yTicks = [0, Math.round(maxPkts / 2), maxPkts];
  const grid = yTicks
    .map((t) => {
      const y = padT + plotH - (t / maxPkts) * plotH;
      return `
        <line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="${t === 0 ? "#cdced1" : "#f0f1f2"}" stroke-width="${t === 0 ? 1.5 : 1}" />
        <text x="${padL - 8}" y="${y + 4}" text-anchor="end" font-family="IBM Plex Sans, sans-serif" font-size="11" fill="#5d5f60">${t}</text>
      `;
    })
    .join("");

  const bars = hops
    .map((c, idx) => {
      const bw = Math.min(26, Math.floor(slotW * 0.56));
      const x = padL + idx * slotW + (slotW - bw) / 2;
      const bh = (c.packets / maxPkts) * plotH;
      const y = padT + plotH - bh;
      const fill = c.packets > 0 ? "#1b6c80" : "#d8dddf";
      return `
        <g>
          <rect x="${x}" y="${y}" width="${bw}" height="${Math.max(2, bh)}" fill="${fill}" rx="2" />
          <text x="${x + bw / 2}" y="${y - 4}" text-anchor="middle" font-family="IBM Plex Mono, monospace" font-size="11" fill="#131416">${c.packets}</text>
          <text x="${x + bw / 2}" y="${padT + plotH + 16}" text-anchor="middle" font-family="IBM Plex Mono, monospace" font-size="11" fill="#5d5f60">${c.channel}</text>
        </g>
      `;
    })
    .join("");

  return `
    <svg viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="Distribuzione pacchetti nel channel hopping 1–13">
      ${grid}
      ${bars}
      <text x="${padL + plotW / 2}" y="${h - 2}" text-anchor="middle" font-family="IBM Plex Sans, sans-serif" font-size="11" fill="#5d5f60">Canali europei 2,4 GHz (1–13)</text>
    </svg>
  `;
}

function renderSampleBox(sample: PcapSampleRecord): string {
  return `
    <div class="grid-2">
      <div class="card-raised">
        <div class="field-label">Packet Record Header libpcap (16 byte)</div>
        <div style="margin-top: 8px;">${renderHexBytes(sample.pcapRecHex, 8)}</div>
        <p style="margin: 10px 0 0 0; font-size: 13px; color: var(--muted);">
          Primi 8 B (azzurro): <code>ts_sec</code> + <code>ts_usec</code> (Little-Endian).<br/>
          Ultimi 8 B: <code>incl_len = orig_len = ${sample.totalLen} byte</code> (24 B Radiotap + ${sample.totalLen - 24} B 802.11).
        </p>
      </div>

      <div class="card-raised">
        <div class="field-label">Header Radiotap reale (24 byte · present 0x0000082F)</div>
        <div style="margin-top: 8px;">${renderHexBytes(sample.radiotapHex, 8)}</div>
        <div class="mono" style="font-size: 13px; margin-top: 10px;">
          tcpdump preview: ${sample.macTimeUs}us tsft · ${sample.rateMbps.toFixed(1)} Mb/s · ${sample.freqMhz} MHz · ${sample.signalDbm}dBm signal · ${escapeHtml(sample.summary)}
        </div>
      </div>
    </div>
  `;
}

export function renderPcapRadiotapLab(st: PcapLabState): string {
  const mod5 = SNAPSHOT.mod5;
  const layout = computeRadiotapLayout(st.presentMask);
  const presentHex = `0x${(st.presentMask >>> 0).toString(16).toUpperCase().padStart(8, "0")}`;

  const bitButtons = RADIOTAP_BITS.map((b) => {
    const on = ((st.presentMask >>> b.bit) & 1) === 1;
    return `
      <tr>
        <td class="num mono">${b.bit}</td>
        <td class="mono">${b.name}</td>
        <td class="num mono">${b.align} B</td>
        <td class="num mono">${b.size} B</td>
        <td style="font-size: 13px;">${b.detail}</td>
        <td>
          <button type="button" class="btn ${on ? "btn-active" : ""}" data-rt-bit="${b.bit}" aria-pressed="${on}">${on ? "1" : "0"}</button>
        </td>
      </tr>
    `;
  }).join("");

  const layoutRows = layout.rows
    .map(
      (r) => `
      <tr>
        <td class="mono">${r.name}</td>
        <td class="num mono">${r.pad > 0 ? `+${r.pad} B pad` : "0 B"}</td>
        <td class="num mono">offset ${r.offset}..${r.offset + r.size}</td>
        <td class="num mono">${r.size} B</td>
      </tr>
    `
    )
    .join("");

  const samples = mod5?.samples ?? [];
  const activeSample = samples[Math.min(Math.max(0, st.selectedSampleIdx), Math.max(0, samples.length - 1))];

  return `
    <div class="stack-24">
      <div class="kpi-strip">
        <div class="kpi-cell">
          <div class="kpi-label">File PCAP esportato</div>
          <div class="kpi-value tabular">${mod5 ? `${mod5.packetsWritten} pkt` : "n/d"}</div>
          <div class="kpi-note">${mod5 ? escapeHtml(mod5.outputPath) : "Esegui cargo run nella sandbox"}</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-label">Dimensione su disco</div>
          <div class="kpi-value tabular">${mod5 ? `${(mod5.totalBytes / 1024).toFixed(1)} KB` : "n/d"}</div>
          <div class="kpi-note">${mod5 ? `${mod5.totalBytes.toLocaleString("it-IT")} byte totali` : "-"}</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-label">Link-Layer Type</div>
          <div class="kpi-value mono tabular">${mod5 ? mod5.linktype : 127}</div>
          <div class="kpi-note">DLT_IEEE802_11_RADIO</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-label">Radiotap it_len attivo</div>
          <div class="kpi-value tabular">${layout.totalLen} B</div>
          <div class="kpi-note mono">${presentHex}</div>
        </div>
      </div>

      <div class="grid-2-1">
        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">Costruttore bitmask Radiotap &amp; Allineamento Naturale</h2>
              <div class="card-meta">Attiva/disattiva i bit di it_present e osserva il calcolo automatico di offset e padding</div>
            </div>
            <span class="card-meta mono">${presentHex} · ${layout.totalLen} B</span>
          </div>
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Bit</th><th>Campo</th><th>Align</th><th>Size</th><th>Significato</th><th>Stato</th></tr></thead>
              <tbody>${bitButtons}</tbody>
            </table>
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">Mappa byte risultante</h2>
              <div class="card-meta">Dopo gli 8 B fissi base</div>
            </div>
            <span class="card-meta mono">it_len = ${layout.totalLen}</span>
          </div>
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Campo</th><th>Padding</th><th>Intervallo</th><th>Size</th></tr></thead>
              <tbody>
                <tr><td class="mono">Base (ver/pad/len/present)</td><td class="num mono">0 B</td><td class="num mono">offset 0..8</td><td class="num mono">8 B</td></tr>
                ${layoutRows}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">Channel Hopping live 1–13 (2412–2472 MHz)</h2>
            <div class="card-meta">${mod5 ? `Dwell time ${mod5.dwellMsPerChannel} ms per canale · verifica reale da Antenna WG111v3` : "Dati live in attesa"}</div>
          </div>
          <span class="card-meta mono">13 canali</span>
        </div>
        <div class="svg-wrap">${renderHoppingChartSvg()}</div>
      </div>

      ${
        mod5
          ? `
        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">Dissezione binaria di ${escapeHtml(mod5.outputPath)}</h2>
              <div class="card-meta">Global Header libpcap (24 B) + singoli pacchetti reali verificati da tcpdump</div>
            </div>
            <span class="card-meta mono">0xA1B2C3D4</span>
          </div>

          <div class="card-raised" style="margin-bottom: 14px;">
            <div class="field-label">PCAP Global Header (primi 24 byte del file · magic LE, ver 2.4, snaplen 65535, DLT 127)</div>
            <div style="margin-top: 8px;">${renderHexBytes(mod5.globalHeaderHex, 4)}</div>
          </div>

          <div class="btn-row" style="margin-bottom: 14px;">
            ${samples
              .map(
                (s, idx) =>
                  `<button type="button" class="btn ${idx === (samples.indexOf(activeSample)) ? "btn-active" : ""}" data-pcap-sample="${idx}">#${s.index} · Ch ${s.channel} · ${escapeHtml(s.subtypeName)}</button>`
              )
              .join("")}
          </div>

          ${activeSample ? renderSampleBox(activeSample) : ""}
        </div>`
          : ""
      }
    </div>
  `;
}
