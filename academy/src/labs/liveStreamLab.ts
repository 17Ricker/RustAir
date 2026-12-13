import { SNAPSHOT } from "../data/course";
import type { LiveFrameEvent, LiveStatsEvent } from "../data/types";

export type LiveConnStatus = "disconnected" | "connecting" | "connected" | "error";

export interface LiveLabState {
  status: LiveConnStatus;
  paused: boolean;
  endpointUrl: string;
  stats: LiveStatsEvent | null;
  frames: LiveFrameEvent[];
  lastError: string | null;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderSignalMeter(rssi: number): string {
  const clamped = Math.max(-95, Math.min(-20, rssi));
  const pct = Math.round(((clamped + 95) / 75) * 100);
  return `
    <span style="display:inline-flex;align-items:center;gap:8px;white-space:nowrap;">
      <span style="display:inline-block;width:48px;height:6px;background:#ebedee;border-radius:3px;overflow:hidden;">
        <span style="display:block;width:${pct}%;height:100%;background:#1b6c80;"></span>
      </span>
      <span class="mono tabular" style="white-space:nowrap;">${rssi} dBm</span>
    </span>
  `;
}

function renderLiveChannelsSvg(counts: number[], activeCh: number): string {
  const safe = counts.length === 13 ? counts : Array.from({ length: 13 }, () => 0);
  const w = 640;
  const h = 180;
  const padL = 42;
  const padR = 14;
  const padT = 18;
  const padB = 34;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const maxVal = Math.max(10, ...safe);
  const slotW = plotW / 13;

  const yTicks = [0, Math.round(maxVal / 2), maxVal];
  const grid = yTicks
    .map((t) => {
      const y = padT + plotH - (t / maxVal) * plotH;
      return `
        <line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="${t === 0 ? "#cdced1" : "#f0f1f2"}" stroke-width="${t === 0 ? 1.5 : 1}" />
        <text x="${padL - 8}" y="${y + 4}" text-anchor="end" font-family="IBM Plex Sans, sans-serif" font-size="11" fill="#5d5f60">${t}</text>
      `;
    })
    .join("");

  const bars = safe
    .map((val, i) => {
      const ch = i + 1;
      const bw = Math.min(24, Math.floor(slotW * 0.56));
      const x = padL + i * slotW + (slotW - bw) / 2;
      const bh = (val / maxVal) * plotH;
      const y = padT + plotH - bh;
      const isCurrent = ch === activeCh;
      const fill = isCurrent ? "#1e7b4f" : val > 0 ? "#1b6c80" : "#d8dddf";
      return `
        <g>
          <rect x="${x}" y="${y}" width="${bw}" height="${Math.max(2, bh)}" fill="${fill}" rx="2" />
          <text x="${x + bw / 2}" y="${y - 4}" text-anchor="middle" font-family="IBM Plex Mono, monospace" font-size="11" fill="#131416">${val}</text>
          <text x="${x + bw / 2}" y="${padT + plotH + 16}" text-anchor="middle" font-family="IBM Plex Mono, monospace" font-size="11" font-weight="${isCurrent ? "600" : "400"}" fill="${isCurrent ? "#1e7b4f" : "#5d5f60"}">${ch}</text>
        </g>
      `;
    })
    .join("");

  return `
    <svg viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="Attività spettrale live per canale 1–13">
      ${grid}
      ${bars}
      <text x="${padL + plotW / 2}" y="${h - 2}" text-anchor="middle" font-family="IBM Plex Sans, sans-serif" font-size="11" fill="#5d5f60">Canali 2,4 GHz (verde = canale attualmente sintonizzato sulla radio)</text>
    </svg>
  `;
}

export function renderLiveStreamLab(st: LiveLabState): string {
  const stats = st.stats;
  const fallbackTotal = SNAPSHOT.mod4?.totalFrames ?? 0;
  const fallbackAps = SNAPSHOT.mod4?.accessPoints.length ?? 0;

  const pillCls =
    st.status === "connected"
      ? "pill-positive"
      : st.status === "connecting"
        ? "pill-neutral"
        : "pill-neutral";
  const pillText =
    st.status === "connected"
      ? st.paused
        ? "Connesso (Feed in pausa)"
        : `Connesso live · ${stats?.hwRev ?? "WG111v3"}`
      : st.status === "connecting"
        ? "Connessione a 127.0.0.1:5188..."
        : "Server live non connesso";

  const activeCh = stats?.activeChannel ?? SNAPSHOT.mod3?.tunedChannel ?? 6;
  const mode = stats?.mode ?? "hop";
  const chButtons = Array.from({ length: 13 }, (_v, i) => i + 1)
    .map((ch) => {
      const active = mode === "fixed" && activeCh === ch;
      return `<button type="button" class="btn ${active ? "btn-active" : ""}" data-live-ch="${ch}" ${st.status !== "connected" ? "disabled" : ""}>Ch ${ch}</button>`;
    })
    .join("");

  const apRows = (stats?.accessPoints ?? [])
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

  const frameRows = st.frames
    .map((f) => {
      const target = f.ssid
        ? `${f.subtypeName} · ${f.ssid}`
        : f.addr2
          ? `${f.subtypeName} (${f.addr2})`
          : f.subtypeName;
      return `
        <tr>
          <td class="num mono">Ch ${f.channel}</td>
          <td>${escapeHtml(f.typeName)} / ${escapeHtml(f.subtypeName)}</td>
          <td class="num mono" style="white-space:nowrap;">${f.signalDbm} dBm</td>
          <td class="num mono">${f.rateMbps.toFixed(1)}</td>
          <td class="mono">${escapeHtml(target)}</td>
          <td class="num mono">${f.frameLen} B</td>
        </tr>
      `;
    })
    .join("");

  const chCounts = stats?.channelCounts ?? Array.from({ length: 13 }, () => 0);

  return `
    <div id="live-stream-root" class="stack-24">
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">Controllo Streaming SSE &amp; Sintonia Radio in Tempo Reale</h2>
            <div class="card-meta">Bridge HTTP/SSE su <code>${escapeHtml(st.endpointUrl)}</code> · comando hardware diretto su <code>RTL8225z2</code></div>
          </div>
          <span class="status-pill ${pillCls}">${escapeHtml(pillText)}</span>
        </div>

        <div class="btn-row" style="margin-bottom: 12px;">
          <button type="button" class="btn btn-primary" data-live-connect="${st.status === "connected" ? "disconnect" : "connect"}">
            ${st.status === "connected" ? "Disconnetti stream" : "Connetti stream live"}
          </button>
          <button type="button" class="btn" data-live-pause ${st.status !== "connected" ? "disabled" : ""}>
            ${st.paused ? "Riprendi feed" : "Pausa feed"}
          </button>
          <button type="button" class="btn" data-live-clear>Svuota coda frame</button>
        </div>

        <div class="field-label" style="margin-bottom: 6px;">Selettore canale live (aggiorna il registro RF 0x07 sulla WG111v3 via /api/channel)</div>
        <div class="btn-row">
          <button type="button" class="btn ${mode === "hop" ? "btn-active" : ""}" data-live-ch="0" ${st.status !== "connected" ? "disabled" : ""}>
            Hopping 1–13
          </button>
          ${chButtons}
        </div>

        ${
          st.status !== "connected"
            ? `
          <div class="card-raised" style="margin-top: 14px;">
            <div style="font-size: 13px;">
              ${st.lastError ? `<strong>Stato:</strong> ${escapeHtml(st.lastError)} · ` : ""}Avvia il server SSE nella sandbox con:<br/>
              <code style="display:inline-block;margin-top:6px;">limactl shell --workdir /workspace/rtl8187-macos-rs rtl8187-sandbox -- cargo run -- --live --port 5188</code>
            </div>
          </div>`
            : ""
        }
      </div>

      <div class="kpi-strip">
        <div class="kpi-cell">
          <div class="kpi-label">Canale radio attivo</div>
          <div class="kpi-value mono tabular">${stats ? `Ch ${stats.activeChannel}` : `Ch ${activeCh}`}</div>
          <div class="kpi-note">${stats ? `${stats.freqMhz} MHz · modo ${stats.mode}` : "In attesa di stream live"}</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-label">Throughput cattura</div>
          <div class="kpi-value tabular">${stats ? `${stats.fps.toFixed(1)} fps` : "0.0 fps"}</div>
          <div class="kpi-note">${stats ? `Uptime ${stats.uptimeSec}s` : "Server in standby"}</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-label">Frame totali &amp; Mix</div>
          <div class="kpi-value tabular">${stats ? stats.totalFrames.toLocaleString("it-IT") : fallbackTotal}</div>
          <div class="kpi-note">${stats ? `M ${stats.mgmt} · C ${stats.ctrl} · D ${stats.data}` : "Ultimo snapshot statico"}</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-label">Access Point live</div>
          <div class="kpi-value tabular">${stats ? stats.accessPoints.length : fallbackAps}</div>
          <div class="kpi-note">${stats ? `CRC err: ${stats.crcErr}` : "Collega server :5188"}</div>
        </div>
      </div>

      <div class="grid-2-1">
        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">Access Point rilevati in tempo reale</h2>
              <div class="card-meta">Aggiornamento ogni 400 ms dall'evento SSE <code>stats</code></div>
            </div>
            <span class="card-meta mono">${stats ? `${stats.accessPoints.length} BSSID` : "Offline"}</span>
          </div>
          ${
            apRows
              ? `
            <div class="table-wrap">
              <table class="data-table">
                <thead>
                  <tr><th>BSSID</th><th>SSID</th><th>Ch</th><th>Segnale</th><th>Sicurezza</th><th>Beacon</th></tr>
                </thead>
                <tbody>${apRows}</tbody>
              </table>
            </div>`
              : `<p class="card-meta">Nessun dato live ancora ricevuto: clicca <strong>Connetti stream live</strong> quando il server nella sandbox è attivo.</p>`
          }
        </div>

        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">Attività per canale 1–13</h2>
              <div class="card-meta">Istogramma spettrale aggiornato live</div>
            </div>
            <span class="card-meta mono">${stats ? `${stats.totalFrames} frame` : "-"}</span>
          </div>
          <div class="svg-wrap">${renderLiveChannelsSvg(chCounts, activeCh)}</div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">Feed live dei pacchetti 802.11 (ultimi 35 frame)</h2>
            <div class="card-meta">Ogni riga arriva in tempo reale via <code>EventSource</code> dall'endpoint Bulk IN <code>0x83</code></div>
          </div>
          <span class="card-meta mono">${st.frames.length} in coda</span>
        </div>
        ${
          frameRows
            ? `
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr><th>Canale</th><th>Tipo / Sottotipo</th><th>RSSI</th><th>Mbps</th><th>Dettagli / SSID / TA</th><th>Len</th></tr>
              </thead>
              <tbody>${frameRows}</tbody>
            </table>
          </div>`
            : `<p class="card-meta">In attesa dei primi frame live dall'etere a 2,4 GHz...</p>`
        }
      </div>
    </div>
  `;
}
