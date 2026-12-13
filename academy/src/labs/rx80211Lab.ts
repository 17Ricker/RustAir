import { SNAPSHOT } from "../data/course";
import type { CapturedFrameRecord } from "../data/types";

export type RxFrameFilter = "all" | "mgmt" | "ctrl" | "data";

export interface RxLabState {
  filter: RxFrameFilter;
  selectedSampleIdx: number;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderChannelBarsSvg(): string {
  const channels = SNAPSHOT.mod4?.scanChannels ?? [];
  if (channels.length === 0) {
    return `<p class="card-meta">Nessuna statistica per canale disponibile nello snapshot.</p>`;
  }

  const w = 520;
  const h = 156;
  const padL = 98;
  const padR = 46;
  const maxFrames = Math.max(1, ...channels.map((c) => c.frames));
  const barWMax = w - padL - padR;

  const rows = channels
    .map((c, idx) => {
      const y = 18 + idx * 44;
      const mgmtW = (c.mgmt / maxFrames) * barWMax;
      const ctrlW = (c.ctrl / maxFrames) * barWMax;
      const dataW = (c.data / maxFrames) * barWMax;
      const totalW = mgmtW + ctrlW + dataW;
      return `
        <g>
          <text x="6" y="${y + 16}" font-family="IBM Plex Mono, monospace" font-size="12" fill="#131416">Ch ${c.channel} (${c.freqMhz})</text>
          <rect x="${padL}" y="${y + 4}" width="${barWMax}" height="16" fill="#f0f1f2" rx="3" />
          <rect x="${padL}" y="${y + 4}" width="${mgmtW.toFixed(1)}" height="16" fill="#1b6c80" rx="2" />
          <rect x="${padL + mgmtW}" y="${y + 4}" width="${ctrlW.toFixed(1)}" height="16" fill="#1e7b4f" />
          <rect x="${padL + mgmtW + ctrlW}" y="${y + 4}" width="${dataW.toFixed(1)}" height="16" fill="#93bac4" rx="2" />
          <text x="${padL + totalW + 8}" y="${y + 16}" font-family="IBM Plex Mono, monospace" font-size="12" fill="#131416">${c.frames}</text>
        </g>
      `;
    })
    .join("");

  return `
    <svg viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="Frame catturati per canale">
      ${rows}
      <g transform="translate(${padL}, ${h - 14})">
        <rect x="0" y="-8" width="10" height="10" fill="#1b6c80" />
        <text x="14" y="1" font-family="IBM Plex Sans, sans-serif" font-size="11" fill="#5d5f60">Mgmt</text>
        <rect x="64" y="-8" width="10" height="10" fill="#1e7b4f" />
        <text x="78" y="1" font-family="IBM Plex Sans, sans-serif" font-size="11" fill="#5d5f60">Ctrl</text>
        <rect x="120" y="-8" width="10" height="10" fill="#93bac4" />
        <text x="134" y="1" font-family="IBM Plex Sans, sans-serif" font-size="11" fill="#5d5f60">Data</text>
      </g>
    </svg>
  `;
}

function renderSignalMeter(rssi: number): string {
  // Scala visiva compatta [-95 dBm .. -20 dBm] -> 0..100%
  const clamped = Math.max(-95, Math.min(-20, rssi));
  const pct = Math.round(((clamped + 95) / 75) * 100);
  return `
    <span style="display:inline-flex;align-items:center;gap:8px;white-space:nowrap;">
      <span style="display:inline-block;width:54px;height:6px;background:#ebedee;border-radius:3px;overflow:hidden;">
        <span style="display:block;width:${pct}%;height:100%;background:#1b6c80;"></span>
      </span>
      <span class="mono tabular" style="white-space:nowrap;">${rssi} dBm</span>
    </span>
  `;
}

function renderHexBytes(hexStr: string, highlightHeaderBytes: number): string {
  const bytes = hexStr.trim().split(/\s+/).filter(Boolean);
  return bytes
    .map((b, idx) => {
      const isMacHdr = idx < highlightHeaderBytes;
      const bg = isMacHdr ? "#e4f0f3" : "#f3f6f7";
      const fg = isMacHdr ? "#1b6c80" : "#353736";
      return `<span class="mono tabular" style="display:inline-block;padding:2px 6px;margin:2px;border:1px solid #d8dddf;border-radius:3px;background:${bg};color:${fg};font-size:13px;">${escapeHtml(b)}</span>`;
    })
    .join("");
}

function renderSampleDetail(sample: CapturedFrameRecord): string {
  const macHdrLen = sample.typeName === "Control" ? 10 : 24;
  return `
    <div class="grid-2">
      <div class="card-raised">
        <div class="field-label">Trailer hardware rtl8187b_rx_hdr (20 byte)</div>
        <div class="table-wrap" style="margin-top: 8px;">
          <table class="data-table">
            <tbody>
              <tr><td>Flags (raw u32 LE)</td><td class="num mono">${escapeHtml(sample.flagsHex)}</td></tr>
              <tr><td>Lunghezza frame (flags &amp; 0x0FFF)</td><td class="num mono">${sample.frameLen} byte</td></tr>
              <tr><td>Data Rate decodificato</td><td class="num mono">${sample.rateMbps.toFixed(1)} Mbps</td></tr>
              <tr><td>RSSI calcolato (14 - AGC/2)</td><td class="num mono">${sample.signalDbm} dBm (AGC=${sample.agc})</td></tr>
              <tr><td>Antenna / Signal Quality / SNR</td><td class="num mono">Ant ${sample.antenna} · SQ ${sample.sq} · SNR ${sample.snr}</td></tr>
              <tr><td>MAC Timestamp (TSFT u64)</td><td class="num mono">${sample.macTimeUs.toLocaleString("it-IT")} µs</td></tr>
            </tbody>
          </table>
        </div>
        <div class="field-label" style="margin-top: 12px;">20 byte finali raw del transfer USB 0x83</div>
        <div style="margin-top: 6px; line-height: 1.5;">${renderHexBytes(sample.trailerHex, 4)}</div>
      </div>

      <div class="card-raised">
        <div class="field-label">Header MAC IEEE 802.11 e campioni payload</div>
        <div class="table-wrap" style="margin-top: 8px;">
          <table class="data-table">
            <tbody>
              <tr><td>Frame Control</td><td class="num mono">${escapeHtml(sample.frameControlHex)} · ${escapeHtml(sample.typeName)} / ${escapeHtml(sample.subtypeName)}</td></tr>
              <tr><td>Flag ToDS / FromDS / Protected</td><td class="num mono">ToDS=${sample.toDs ? 1 : 0} · FromDS=${sample.fromDs ? 1 : 0} · Prot=${sample.protected ? 1 : 0}</td></tr>
              <tr><td>Duration / ID</td><td class="num mono">${sample.durationUs} µs</td></tr>
              <tr><td>Addr1 (RA / Dest)</td><td class="num mono">${escapeHtml(sample.addr1 ?? "n/d")}</td></tr>
              <tr><td>Addr2 (TA / Src)</td><td class="num mono">${escapeHtml(sample.addr2 ?? "n/d")}</td></tr>
              <tr><td>Addr3 (BSSID / Filt)</td><td class="num mono">${escapeHtml(sample.addr3 ?? "n/d")}</td></tr>
              <tr><td>Sequence / SSID / Security</td><td class="num mono">${sample.seqNum ?? "n/d"} · ${escapeHtml(sample.ssid ?? "n/d")} · ${escapeHtml(sample.security ?? "n/d")}</td></tr>
            </tbody>
          </table>
        </div>
        <div class="field-label" style="margin-top: 12px;">Primi byte del frame (azzurro = MAC Header ${macHdrLen} B)</div>
        <div style="margin-top: 6px; line-height: 1.5;">${renderHexBytes(sample.frameHex, macHdrLen)}</div>
      </div>
    </div>
  `;
}

export function renderRx80211Lab(st: RxLabState): string {
  const mod4 = SNAPSHOT.mod4;
  if (!mod4) {
    return `
      <div class="card">
        <h2 class="card-title">Cattura Modulo 4 non ancora eseguita</h2>
        <p class="card-meta" style="margin-top: 6px;">
          Esegui <code>cargo run</code> dentro <code>rtl8187-sandbox</code> con la WG111v3 collegata per popolare i frame reali in <code>hardware-snapshot.json</code>.
        </p>
      </div>
    `;
  }

  const allSamples = mod4.samples;
  const filteredSamples = allSamples
    .map((sample, originalIdx) => ({ sample, originalIdx }))
    .filter(({ sample }) => {
      if (st.filter === "mgmt") return sample.typeName === "Management";
      if (st.filter === "ctrl") return sample.typeName === "Control";
      if (st.filter === "data") return sample.typeName === "Data";
      return true;
    });

  const activePair =
    filteredSamples.find((item) => item.originalIdx === st.selectedSampleIdx) ??
    filteredSamples[0];

  const apRows = mod4.accessPoints
    .map(
      (ap) => `
      <tr>
        <td class="mono">${escapeHtml(ap.bssid)}</td>
        <td><strong>${escapeHtml(ap.ssid)}</strong></td>
        <td class="num mono">${ap.channel}</td>
        <td class="num">${renderSignalMeter(ap.rssiDbm)}</td>
        <td><span class="status-pill ${ap.security === "Open" ? "pill-neutral" : "pill-positive"}">${escapeHtml(ap.security)}</span></td>
        <td class="num mono">${ap.beaconCount}</td>
      </tr>
    `
    )
    .join("");

  const sampleButtons = filteredSamples
    .map(({ sample, originalIdx }) => {
      const isActive = activePair?.originalIdx === originalIdx;
      const summaryLabel = sample.ssid
        ? `${sample.subtypeName}: ${sample.ssid}`
        : `${sample.subtypeName} (${sample.addr1 ?? "broadcast"})`;
      return `
        <button
          type="button"
          class="btn ${isActive ? "btn-active" : ""}"
          data-rx-sample="${originalIdx}"
          style="text-align:left;"
        >
          <span class="mono">Ch ${sample.captureChannel}</span> · ${escapeHtml(summaryLabel)} · <span class="mono">${sample.signalDbm} dBm</span>
        </button>
      `;
    })
    .join("");

  const filters: { id: RxFrameFilter; label: string }[] = [
    { id: "all", label: `Tutti (${allSamples.length})` },
    { id: "mgmt", label: `Management (${allSamples.filter((s) => s.typeName === "Management").length})` },
    { id: "ctrl", label: `Control (${allSamples.filter((s) => s.typeName === "Control").length})` },
    { id: "data", label: `Data (${allSamples.filter((s) => s.typeName === "Data").length})` },
  ];

  return `
    <div class="stack-24">
      <div class="kpi-strip">
        <div class="kpi-cell">
          <div class="kpi-label">Transfer Bulk 0x83</div>
          <div class="kpi-value tabular">${mod4.totalFrames} / ${mod4.totalTransfers}</div>
          <div class="kpi-note">${mod4.dwellMsPerChannel} ms per canale (Ch 1, 6, 11)</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-label">Access Point rilevati</div>
          <div class="kpi-value tabular">${mod4.accessPoints.length}</div>
          <div class="kpi-note">Estratti dai TLV SSID / RSN reali</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-label">Mix tipi 802.11</div>
          <div class="kpi-value tabular">${mod4.mgmtCount} / ${mod4.ctrlCount} / ${mod4.dataCount}</div>
          <div class="kpi-note">Management / Control / Data</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-label">Errori CRC-32 HW</div>
          <div class="kpi-value tabular">${mod4.crcErrCount}</div>
          <div class="kpi-note">Flag bit 13 di rtl8187b_rx_hdr</div>
        </div>
      </div>

      <div class="grid-2-1">
        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">Access Point reali nell'etere a 2,4 GHz</h2>
              <div class="card-meta">Cattura passiva dall'antenna della WG111v3 via Endpoint 0x83 IN</div>
            </div>
            <span class="card-meta mono">${mod4.accessPoints.length} BSSID</span>
          </div>
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>BSSID</th>
                  <th>SSID (Tag 0)</th>
                  <th>Ch</th>
                  <th>Segnale (AGC)</th>
                  <th>Sicurezza</th>
                  <th>Beacon</th>
                </tr>
              </thead>
              <tbody>${apRows}</tbody>
            </table>
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">Distribuzione canali</h2>
              <div class="card-meta">Scan passivo 1, 6, 11</div>
            </div>
            <span class="card-meta mono">${mod4.totalFrames} frame</span>
          </div>
          <div class="svg-wrap">${renderChannelBarsSvg()}</div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">Ispettore byte-level: rtl8187b_rx_hdr (20 B) + Frame 802.11</h2>
            <div class="card-meta">Seleziona un frame reale catturato dalla scheda per sezionare trailer hardware e MAC header</div>
          </div>
          <span class="card-meta mono">EP 0x83 IN</span>
        </div>

        <div class="btn-row" style="margin-bottom: 12px;">
          ${filters
            .map(
              (f) =>
                `<button type="button" class="btn ${st.filter === f.id ? "btn-active" : ""}" data-rx-filter="${f.id}">${f.label}</button>`
            )
            .join("")}
        </div>

        <div class="btn-row" style="margin-bottom: 16px;">
          ${
            sampleButtons ||
            `<span class="card-meta">Nessun campione in questa categoria.</span>`
          }
        </div>

        ${
          activePair
            ? renderSampleDetail(activePair.sample)
            : `<p class="card-meta">Seleziona un campione dalla lista.</p>`
        }
      </div>
    </div>
  `;
}
