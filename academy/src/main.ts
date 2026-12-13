import "./styles/app.css";
import { MODULES, SNAPSHOT } from "./data/course";
import type {
  LiveFrameEvent,
  LiveStatsEvent,
  ModuleDef,
  ModuleId,
  QuizQuestion,
  TabId,
} from "./data/types";
import { TRANSLATIONS, type Lang } from "./i18n/translations";
import { renderUsbBuilderLab, type UsbLabState } from "./labs/usbBuilder";
import { renderEndpointLab } from "./labs/endpointLab";
import { renderEepromLab, type EepromFilter } from "./labs/eepromLab";
import { renderRfMonitorLab, RX_PRESETS, type RfLabState } from "./labs/rfMonitorLab";
import { renderRx80211Lab, type RxFrameFilter, type RxLabState } from "./labs/rx80211Lab";
import { renderPcapRadiotapLab, type PcapLabState } from "./labs/pcapRadiotapLab";
import { renderLiveStreamLab, type LiveLabState } from "./labs/liveStreamLab";

interface AppState {
  lang: Lang;
  moduleId: ModuleId;
  tab: TabId;
  searchQuery: string;
  sidebarOpen: boolean;
  usbLab: UsbLabState;
  selectedEndpoint: number;
  selectedWord: number;
  eepromFilter: EepromFilter;
  microwireCycle: number;
  rfLab: RfLabState;
  rxLab: RxLabState;
  pcapLab: PcapLabState;
  liveLab: LiveLabState;
  selectedCodeId: string;
  quizAnswers: Record<string, number>;
}

const VALID_MODULE_IDS = new Set<ModuleId>(MODULES.map((m) => m.id));
const VALID_TABS = new Set<TabId>(["lezione", "laboratorio", "codice", "verifica"]);

function parseHash(): { moduleId: ModuleId; tab?: TabId } {
  const raw = window.location.hash.replace(/^#/, "");
  const [modPart, tabPart] = raw.split("/");
  const moduleId = VALID_MODULE_IDS.has(modPart as ModuleId)
    ? (modPart as ModuleId)
    : "overview";
  const tab = VALID_TABS.has(tabPart as TabId) ? (tabPart as TabId) : undefined;
  return { moduleId, tab };
}

function updateHash(moduleId: ModuleId, tab: TabId): void {
  const nextHash =
    moduleId !== "overview" && tab !== "lezione" ? `#${moduleId}/${tab}` : `#${moduleId}`;
  if (window.location.hash !== nextHash) {
    window.location.hash = nextHash;
  }
}

function detectInitialLang(): Lang {
  const param = new URLSearchParams(window.location.search).get("lang");
  if (param === "en" || param === "it" || param === "es") {
    return param;
  }
  try {
    const saved = window.localStorage.getItem("rtl8187_lang");
    if (saved === "en" || saved === "it" || saved === "es") {
      return saved;
    }
  } catch {
    // Ignore restricted storage access
  }
  const nav = (navigator.language || "").toLowerCase();
  if (nav.startsWith("it")) return "it";
  if (nav.startsWith("es")) return "es";
  return "en";
}

const initial = parseHash();
const initialLang = detectInitialLang();
document.documentElement.lang = initialLang;

const state: AppState = {
  lang: initialLang,
  moduleId: initial.moduleId,
  tab: initial.tab ?? "lezione",
  searchQuery: "",
  sidebarOpen: false,
  usbLab: { dirIn: true, regAddr: 0xff00, widthBytes: 1 },
  selectedEndpoint: SNAPSHOT.endpoints[0]?.addressNum ?? 0x83,
  selectedWord: 0x07,
  eepromFilter: "all",
  microwireCycle: 0,
  rfLab: {
    rxConfMask: RX_PRESETS.find((p) => p.id === "monitor")?.mask ?? 0x909cfc0b,
    selectedChannel: SNAPSHOT.mod3?.tunedChannel ?? 6,
  },
  rxLab: {
    filter: "all",
    selectedSampleIdx: 0,
  },
  pcapLab: {
    presentMask: 0x0000082f,
    selectedSampleIdx: 0,
  },
  liveLab: {
    status: "disconnected",
    paused: false,
    endpointUrl: "http://127.0.0.1:5188",
    stats: null,
    frames: [],
    lastError: null,
  },
  selectedCodeId: "",
  quizAnswers: {},
};

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

let liveEventSource: EventSource | null = null;
let liveRenderTimer: number | null = null;
let liveAutoAttempted = false;

function patchLiveDom(): void {
  if (state.moduleId !== "modulo-6" || state.tab !== "laboratorio") {
    return;
  }
  const root = document.getElementById("live-stream-root");
  if (root) {
    root.outerHTML = renderLiveStreamLab(state.liveLab);
  }
}

function scheduleLivePatch(): void {
  if (liveRenderTimer !== null) return;
  liveRenderTimer = window.setTimeout(() => {
    liveRenderTimer = null;
    patchLiveDom();
  }, 140);
}

function disconnectLiveStream(): void {
  if (liveEventSource) {
    liveEventSource.close();
    liveEventSource = null;
  }
  state.liveLab.status = "disconnected";
  state.liveLab.lastError = null;
  patchLiveDom();
}

function connectLiveStream(): void {
  if (liveEventSource) {
    liveEventSource.close();
    liveEventSource = null;
  }
  state.liveLab.status = "connecting";
  state.liveLab.lastError = null;
  patchLiveDom();

  const es = new EventSource(`${state.liveLab.endpointUrl}/events`);
  liveEventSource = es;

  es.onopen = () => {
    state.liveLab.status = "connected";
    state.liveLab.lastError = null;
    patchLiveDom();
  };

  es.addEventListener("stats", (ev) => {
    if (state.liveLab.paused) return;
    try {
      const parsed = JSON.parse((ev as MessageEvent).data) as LiveStatsEvent;
      state.liveLab.status = "connected";
      state.liveLab.stats = parsed;
      patchLiveDom();
    } catch {
      // ignora payload malformati
    }
  });

  es.addEventListener("frame", (ev) => {
    if (state.liveLab.paused) return;
    try {
      const frame = JSON.parse((ev as MessageEvent).data) as LiveFrameEvent;
      state.liveLab.status = "connected";
      state.liveLab.frames.unshift(frame);
      if (state.liveLab.frames.length > 35) {
        state.liveLab.frames.length = 35;
      }
      scheduleLivePatch();
    } catch {
      // ignora payload malformati
    }
  });

  es.onerror = () => {
    es.close();
    if (liveEventSource === es) {
      liveEventSource = null;
    }
    state.liveLab.status = "disconnected";
    state.liveLab.lastError = "Server non raggiungibile su 127.0.0.1:5188";
    patchLiveDom();
  };
}

async function sendLiveChannelCommand(ch: number): Promise<void> {
  const qs = ch === 0 ? "mode=hop" : `ch=${ch}`;
  try {
    const res = await fetch(`${state.liveLab.endpointUrl}/api/channel?${qs}`);
    if (res.ok && state.liveLab.stats) {
      state.liveLab.stats.mode = ch === 0 ? "hop" : "fixed";
      if (ch > 0) {
        state.liveLab.stats.activeChannel = ch;
        state.liveLab.stats.freqMhz = ch === 14 ? 2484 : 2407 + ch * 5;
      }
      patchLiveDom();
    }
  } catch {
    state.liveLab.lastError = "Impossibile inviare il comando canale a :5188";
    patchLiveDom();
  }
}

function getAvailableTabs(mod: ModuleDef): { id: TabId; label: string }[] {
  const t = TRANSLATIONS[state.lang];
  const tabs: { id: TabId; label: string }[] = [{ id: "lezione", label: t.tabs.lezione }];
  if (
    mod.id === "modulo-0" ||
    mod.id === "modulo-1" ||
    mod.id === "modulo-2" ||
    mod.id === "modulo-3" ||
    mod.id === "modulo-4" ||
    mod.id === "modulo-5" ||
    mod.id === "modulo-6"
  ) {
    tabs.push({ id: "laboratorio", label: t.tabs.laboratorio });
  }
  if (mod.codeSources && mod.codeSources.length > 0) {
    tabs.push({ id: "codice", label: mod.cToRustNote ? t.tabs.codice : t.tabsCodeAlt });
  }
  if (mod.quiz && mod.quiz.length > 0) {
    tabs.push({ id: "verifica", label: t.tabs.verifica });
  }
  return tabs;
}

function renderTxPowerChartSvg(): string {
  const channels = SNAPSHOT.decoded.channels;
  if (channels.length === 0) {
    return `<p class="card-meta">Nessun dato di calibrazione canali disponibile nello snapshot.</p>`;
  }

  const w = 640;
  const h = 216;
  const padL = 36;
  const padR = 12;
  const padT = 16;
  const padB = 34;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const maxVal = 15;
  const groupW = plotW / channels.length;

  const yTicks = [0, 5, 10, 15];
  const gridSvg = yTicks
    .map((tick) => {
      const y = padT + plotH - (tick / maxVal) * plotH;
      const stroke = tick === 0 ? "#cdced1" : "#f0f1f2";
      const sw = tick === 0 ? 1.5 : 1;
      return `
        <line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="${stroke}" stroke-width="${sw}" />
        <text x="${padL - 8}" y="${y + 4}" text-anchor="end" fill="#5d5f60" font-family="IBM Plex Sans, sans-serif" font-size="11">${tick}</text>
      `;
    })
    .join("");

  const barsSvg = channels
    .map((ch, idx) => {
      const xCenter = padL + idx * groupW + groupW / 2;
      const barW = Math.max(8, Math.floor(groupW * 0.32));
      const cckH = (ch.cckNibble / maxVal) * plotH;
      const ofdmH = (ch.ofdmNibble / maxVal) * plotH;
      const cckY = padT + plotH - cckH;
      const ofdmY = padT + plotH - ofdmH;
      return `
        <g>
          <title>Canale ${ch.channel} (word 0x${ch.wordOffset.toString(16).toUpperCase()}): raw 0x${ch.rawByte.toString(16).toUpperCase().padStart(2, "0")}, CCK=${ch.cckNibble}, OFDM=${ch.ofdmNibble}</title>
          <rect x="${xCenter - barW - 1}" y="${cckY}" width="${barW}" height="${cckH}" fill="#1b6c80" />
          <rect x="${xCenter + 1}" y="${ofdmY}" width="${barW}" height="${ofdmH}" fill="#93bac4" />
          <text x="${xCenter}" y="${padT + plotH + 16}" text-anchor="middle" fill="#5d5f60" font-family="IBM Plex Sans, sans-serif" font-size="11">${ch.channel}</text>
        </g>
      `;
    })
    .join("");

  return `
    <svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Calibrazione TX Power CCK e OFDM per i canali 1-14">
      ${gridSvg}
      ${barsSvg}
      <text x="${padL + plotW / 2}" y="${h - 2}" text-anchor="middle" fill="#5d5f60" font-family="IBM Plex Sans, sans-serif" font-size="11">${escapeHtml(TRANSLATIONS[state.lang].overview.txChartAxis)}</text>
    </svg>
  `;
}

function renderOverview(): string {
  const t = TRANSLATIONS[state.lang];
  const doneCount = MODULES.filter((m) => m.id !== "overview" && m.status === "done").length;
  const totalCount = MODULES.filter((m) => m.id !== "overview").length;
  const endpointIn = SNAPSHOT.endpoints.filter((e) => e.direction === "IN").length;
  const endpointOut = SNAPSHOT.endpoints.filter((e) => e.direction === "OUT").length;
  const firstHex = `0x${(SNAPSHOT.decoded.channels[0]?.rawByte ?? 0).toString(16).toUpperCase()}`;

  return `
    <div class="kpi-strip">
      <div class="kpi-cell">
        <div class="kpi-label">${escapeHtml(t.kpi.eepromSig)}</div>
        <div class="kpi-value mono tabular">${SNAPSHOT.decoded.idWord}</div>
        <div class="kpi-note">${SNAPSHOT.eepromType} (${SNAPSHOT.eepromAddrBits}-bit · ${SNAPSHOT.eepromWords.length} word)</div>
      </div>
      <div class="kpi-cell">
        <div class="kpi-label">${escapeHtml(t.kpi.macVerified)}</div>
        <div class="kpi-value kpi-value-mac mono tabular">${SNAPSHOT.csrMac}</div>
        <div class="kpi-note">${escapeHtml(t.kpi.macNote)}</div>
      </div>
      <div class="kpi-cell">
        <div class="kpi-label">${escapeHtml(t.kpi.usbEndpoints)}</div>
        <div class="kpi-value tabular">${SNAPSHOT.endpoints.length} Bulk</div>
        <div class="kpi-note">${escapeHtml(t.kpi.usbNote(endpointIn, endpointOut))}</div>
      </div>
      <div class="kpi-cell">
        <div class="kpi-label">${escapeHtml(t.kpi.progress)}</div>
        <div class="kpi-value tabular">${doneCount} / ${totalCount}</div>
        <div class="kpi-note">${escapeHtml(t.kpi.progressNote(doneCount, totalCount))}</div>
      </div>
    </div>

    <div class="roadmap-strip">
      ${MODULES.filter((m) => m.id !== "overview")
        .map((m) => {
          const loc = t.modules[m.id];
          const pillCls = m.status === "done" ? "pill-positive" : "pill-neutral";
          return `
            <button type="button" class="roadmap-cell" data-nav-module="${m.id}">
              <div class="roadmap-cell-top">
                <span class="roadmap-cell-title">${escapeHtml(loc.shortTitle)}</span>
                <span class="status-pill ${pillCls}">${escapeHtml(loc.statusLabel)}</span>
              </div>
              <div class="roadmap-cell-desc">${escapeHtml(loc.summary)}</div>
            </button>
          `;
        })
        .join("")}
    </div>

    <div class="grid-2-1">
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">${escapeHtml(t.overview.txChartTitle)}</h2>
            <div class="card-meta">${
              SNAPSHOT.decoded.channels.every((c) => c.rawByte === SNAPSHOT.decoded.channels[0]?.rawByte)
                ? escapeHtml(
                    t.overview.txChartUniform(
                      firstHex,
                      SNAPSHOT.decoded.channels[0]?.cckNibble ?? 0,
                      SNAPSHOT.decoded.channels[0]?.ofdmNibble ?? 0
                    )
                  )
                : escapeHtml(t.overview.txChartTitle)
            }</div>
          </div>
          <div class="card-meta" style="display: flex; gap: 12px; align-items: center;">
            <span><span style="display:inline-block;width:10px;height:10px;background:#1b6c80;margin-right:4px;"></span>CCK</span>
            <span><span style="display:inline-block;width:10px;height:10px;background:#93bac4;margin-right:4px;"></span>OFDM</span>
          </div>
        </div>
        <div class="svg-wrap">
          ${renderTxPowerChartSvg()}
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">${escapeHtml(t.overview.hwCardTitle)}</h2>
          <span class="card-meta">${escapeHtml(t.overview.hwCardMeta)}</span>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <tbody>
              <tr>
                <td>${escapeHtml(t.overview.hwUsbDevice)}</td>
                <td class="num mono">${SNAPSHOT.vid}:${SNAPSHOT.pid}</td>
              </tr>
              <tr>
                <td>${escapeHtml(t.overview.hwBusAddr)}</td>
                <td class="num mono">Bus ${SNAPSHOT.bus} · Dev ${SNAPSHOT.address}</td>
              </tr>
              <tr>
                <td>RCR (0xFF44)</td>
                <td class="num mono">${SNAPSHOT.rcrHex}</td>
              </tr>
              <tr>
                <td>Channel Plan</td>
                <td class="num mono">0x${SNAPSHOT.decoded.channelPlan.toString(16).toUpperCase().padStart(2, "0")}</td>
              </tr>
              <tr>
                <td>RF Chip ID</td>
                <td class="num mono">0x${SNAPSHOT.decoded.rfChipId.toString(16).toUpperCase().padStart(2, "0")}</td>
              </tr>
              <tr>
                <td>TX Power Base</td>
                <td class="num mono">${SNAPSHOT.decoded.txpwrBaseRaw}</td>
              </tr>
              <tr>
                <td>Select GPIO (0x3B)</td>
                <td class="num mono">${SNAPSHOT.decoded.selectGpio}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

function renderLessons(mod: ModuleDef): string {
  if (mod.plannedSpecs) {
    return `
      <div class="grid-2">
        <div class="card">
          <div class="card-header">
            <h2 class="card-title">Registri e strutture previste</h2>
            <span class="card-meta">${escapeHtml(mod.statusLabel)}</span>
          </div>
          <div class="stack-12">
            ${mod.plannedSpecs.registersOrStructs
              .map(
                (item) => `
                <div class="card-raised">
                  <div class="mono" style="font-weight: 600;">${escapeHtml(item.name)}</div>
                  <div style="font-size: 13px; color: var(--muted); margin-top: 4px;">${escapeHtml(item.detail)}</div>
                </div>
              `
              )
              .join("")}
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <h2 class="card-title">Cosa costruiremo in questo modulo</h2>
            <span class="card-meta">Deliverable</span>
          </div>
          <ul style="margin: 0 0 16px 0; padding-left: 20px;">
            ${mod.plannedSpecs.deliverables.map((d) => `<li style="margin-bottom: 8px;">${escapeHtml(d)}</li>`).join("")}
          </ul>
          <button type="button" class="btn btn-primary" data-nav-module="modulo-2">Torna al Laboratorio Modulo 2</button>
        </div>
      </div>
    `;
  }

  const notice = TRANSLATIONS[state.lang].lessonNotice;

  return `
    ${
      notice
        ? `<div class="card-raised" style="margin-bottom: 16px;">${escapeHtml(notice)}</div>`
        : ""
    }
    <div class="lesson-grid">
      ${mod.lessons
        .map(
          (block) => `
          <article class="lesson-block">
            <h2>${escapeHtml(block.title)}</h2>
            ${block.paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join("")}
            ${
              block.bullets
                ? `<ul>${block.bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join("")}</ul>`
                : ""
            }
            ${
              block.codeSnippet
                ? `
                  <div style="margin-top: 12px;">
                    <div class="field-label" style="margin-bottom: 6px;">${escapeHtml(block.codeSnippet.caption)}</div>
                    <pre class="code-block">${escapeHtml(block.codeSnippet.code)}</pre>
                  </div>
                `
                : ""
            }
          </article>
        `
        )
        .join("")}
    </div>
  `;
}

function renderCodeView(mod: ModuleDef): string {
  const sources = mod.codeSources ?? [];
  if (sources.length === 0) {
    return `<div class="card"><p class="card-meta">Nessun sorgente associato a questo modulo.</p></div>`;
  }

  const activeSource = sources.find((s) => s.id === state.selectedCodeId) ?? sources[0];

  const cComparison = mod.cToRustNote
    ? `
      <div class="card" style="margin-bottom: 24px;">
        <div class="card-header">
          <h2 class="card-title">${escapeHtml(mod.cToRustNote.cTitle)} vs ${escapeHtml(mod.cToRustNote.rustTitle)}</h2>
          <span class="card-meta">Porting kernel -> user-space</span>
        </div>
        <div class="grid-2" style="margin-bottom: 0;">
          <div>
            <div class="field-label" style="margin-bottom: 6px;">Riferimento C nel kernel Linux</div>
            <pre class="code-block">${escapeHtml(mod.cToRustNote.cCode)}</pre>
          </div>
          <div class="card-raised">
            <div class="field-label">Scelta progettuale in Rust</div>
            <p style="margin: 8px 0 0 0;">${escapeHtml(mod.cToRustNote.rustNote)}</p>
          </div>
        </div>
      </div>
    `
    : "";

  return `
    ${cComparison}
    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">Sorgenti reali del progetto (${escapeHtml(activeSource.path)})</h2>
          <div class="card-meta">${escapeHtml(activeSource.description)}</div>
        </div>
        <div class="btn-row">
          ${sources
            .map(
              (s) =>
                `<button type="button" class="btn ${s.id === activeSource.id ? "btn-active" : ""}" data-code-id="${s.id}">${escapeHtml(s.label)}</button>`
            )
            .join("")}
        </div>
      </div>
      <pre class="code-block">${escapeHtml(activeSource.content)}</pre>
    </div>
  `;
}

function renderQuiz(mod: ModuleDef): string {
  const questions: QuizQuestion[] = mod.quiz ?? [];
  const answeredCount = questions.filter((q) => state.quizAnswers[q.id] !== undefined).length;
  const correctCount = questions.filter(
    (q) => state.quizAnswers[q.id] === q.correctIndex
  ).length;

  return `
    <div class="stack-24">
      <div class="card-raised" style="display:flex;justify-content:space-between;align-items:center;gap:12px;">
        <div>
          <strong>Verifica di apprendimento</strong>
          <span class="card-meta" style="margin-left: 10px;">Risposte date: ${answeredCount}/${questions.length} · Corrette: ${correctCount}</span>
        </div>
        <button type="button" class="btn" data-quiz-reset="${mod.id}">Azzera risposte</button>
      </div>

      <div class="grid-2">
        ${questions
          .map((q, qIdx) => {
            const chosen = state.quizAnswers[q.id];
            const isAnswered = chosen !== undefined;
            return `
              <div class="quiz-card">
                <p class="quiz-question">${qIdx + 1}. ${escapeHtml(q.question)}</p>
                <div class="quiz-options">
                  ${q.options
                    .map((opt, optIdx) => {
                      let cls = "";
                      if (isAnswered) {
                        if (optIdx === q.correctIndex) {
                          cls = "opt-correct";
                        } else if (optIdx === chosen) {
                          cls = "opt-wrong";
                        }
                      }
                      return `
                        <button
                          type="button"
                          class="quiz-opt ${cls}"
                          data-quiz-id="${q.id}"
                          data-quiz-opt="${optIdx}"
                        >${escapeHtml(opt)}</button>
                      `;
                    })
                    .join("")}
                </div>
                ${
                  isAnswered
                    ? `<div class="quiz-feedback">${escapeHtml(q.explanation)}</div>`
                    : ""
                }
              </div>
            `;
          })
          .join("")}
      </div>
    </div>
  `;
}

function renderSearchResults(): string {
  const q = state.searchQuery.trim().toLowerCase();
  if (!q) {
    return "";
  }
  const matches = MODULES.filter(
    (m) =>
      m.title.toLowerCase().includes(q) ||
      m.summary.toLowerCase().includes(q) ||
      m.keywords.some((k) => k.toLowerCase().includes(q))
  );

  if (matches.length === 0) {
    return `<div class="search-results"><div class="search-item"><span class="card-meta">Nessun argomento trovato per "${escapeHtml(q)}"</span></div></div>`;
  }

  return `
    <div class="search-results">
      ${matches
        .map(
          (m) => `
          <button type="button" class="search-item" data-search-pick="${m.id}">
            <span>
              <strong>${escapeHtml(m.shortTitle)}</strong>
              <span class="card-meta" style="margin-left: 8px;">${escapeHtml(m.summary)}</span>
            </span>
            <span class="status-pill ${m.status === "done" ? "pill-positive" : "pill-neutral"}">${escapeHtml(m.statusLabel)}</span>
          </button>
        `
        )
        .join("")}
    </div>
  `;
}

function renderApp(): void {
  const activeMod = MODULES.find((m) => m.id === state.moduleId) ?? MODULES[0];
  const tabs = activeMod.id === "overview" ? [] : getAvailableTabs(activeMod);
  const activeTab = tabs.some((t) => t.id === state.tab) ? state.tab : "lezione";

  let mainContent = "";
  if (activeMod.id === "overview") {
    mainContent = renderOverview();
  } else if (activeTab === "lezione") {
    mainContent = renderLessons(activeMod);
  } else if (activeTab === "laboratorio") {
    if (activeMod.id === "modulo-0") {
      mainContent = renderUsbBuilderLab(state.usbLab);
    } else if (activeMod.id === "modulo-1") {
      mainContent = renderEndpointLab(state.selectedEndpoint);
    } else if (activeMod.id === "modulo-2") {
      mainContent = renderEepromLab(
        state.selectedWord,
        state.eepromFilter,
        state.microwireCycle
      );
    } else if (activeMod.id === "modulo-3") {
      mainContent = renderRfMonitorLab(state.rfLab);
    } else if (activeMod.id === "modulo-4") {
      mainContent = renderRx80211Lab(state.rxLab);
    } else if (activeMod.id === "modulo-5") {
      mainContent = renderPcapRadiotapLab(state.pcapLab);
    } else if (activeMod.id === "modulo-6") {
      mainContent = renderLiveStreamLab(state.liveLab);
    }
  } else if (activeTab === "codice") {
    mainContent = renderCodeView(activeMod);
  } else if (activeTab === "verifica") {
    mainContent = renderQuiz(activeMod);
  }

  const t = TRANSLATIONS[state.lang];
  const locActive = t.modules[activeMod.id];

  const headerAction =
    activeMod.id === "overview"
      ? `<button type="button" class="btn btn-primary" data-nav-module="modulo-6" data-nav-tab="laboratorio">${escapeHtml(t.ctaOverview)}</button>`
      : activeMod.id === "modulo-0"
        ? `<button type="button" class="btn" data-nav-module="modulo-1">${escapeHtml(t.nextModule(1))}</button>`
        : activeMod.id === "modulo-1"
          ? `<button type="button" class="btn" data-nav-module="modulo-2">${escapeHtml(t.nextModule(2))}</button>`
          : activeMod.id === "modulo-2"
            ? `<button type="button" class="btn" data-nav-module="modulo-3">${escapeHtml(t.nextModule(3))}</button>`
            : activeMod.id === "modulo-3"
              ? `<button type="button" class="btn" data-nav-module="modulo-4">${escapeHtml(t.nextModule(4))}</button>`
              : activeMod.id === "modulo-4"
                ? `<button type="button" class="btn" data-nav-module="modulo-5">${escapeHtml(t.nextModule(5))}</button>`
                : activeMod.id === "modulo-5"
                  ? `<button type="button" class="btn" data-nav-module="modulo-6">${escapeHtml(t.nextModule(6))}</button>`
                  : `<button type="button" class="btn" data-nav-module="overview">${escapeHtml(t.backOverview)}</button>`;

  const appEl = document.getElementById("app");
  if (!appEl) {
    return;
  }

  const preserveSearchFocus =
    document.activeElement && (document.activeElement as HTMLElement).id === "global-search";
  const selectionStart = preserveSearchFocus
    ? (document.activeElement as HTMLInputElement).selectionStart
    : null;

  appEl.innerHTML = `
    <div class="shell">
      <div class="backdrop ${state.sidebarOpen ? "open" : ""}" data-close-drawer></div>

      <aside class="sidebar ${state.sidebarOpen ? "open" : ""}" aria-label="Menu moduli del corso">
        <div class="brand">
          <svg class="brand-mark" width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
            <rect x="1" y="1" width="26" height="26" rx="6" fill="#ffffff" stroke="#1b6c80" stroke-width="1.5" />
            <polyline points="5,18 9,18 11,9 15,19 18,12 23,12" fill="none" stroke="#1b6c80" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <div>
            <div class="brand-title">rtl8187-rs</div>
            <div class="brand-sub">Academy · WG111v3</div>
          </div>
        </div>

        <div>
          <div class="nav-group-label">${escapeHtml(t.navGroupLabel)}</div>
          <ul class="nav-list">
            ${MODULES.map((m) => {
              const current = m.id === activeMod.id;
              const loc = t.modules[m.id];
              return `
                <li>
                  <button
                    type="button"
                    class="nav-btn"
                    ${current ? 'aria-current="page"' : ""}
                    data-nav-module="${m.id}"
                  >
                    <span>${escapeHtml(loc.shortTitle)}</span>
                    <span class="nav-status-dot ${m.status === "done" ? "dot-done" : "dot-planned"}" title="${escapeHtml(loc.statusLabel)}"></span>
                  </button>
                </li>
              `;
            }).join("")}
          </ul>
        </div>

        <div class="sidebar-footer">
          <div class="mono">Sandbox: rtl8187-sandbox</div>
          <div class="mono">Target: ${SNAPSHOT.vid}:${SNAPSHOT.pid}</div>
          <div class="mono">MAC: ${SNAPSHOT.csrMac}</div>
        </div>
      </aside>

      <header class="topbar">
        <div class="topbar-left">
          <button type="button" class="menu-toggle" data-toggle-drawer>${escapeHtml(t.menuBtn)}</button>
          <div class="search-wrap">
            <input
              id="global-search"
              class="search-input"
              type="search"
              placeholder="${escapeHtml(t.searchPlaceholder)}"
              value="${escapeHtml(state.searchQuery)}"
              autocomplete="off"
            />
            ${renderSearchResults()}
          </div>
        </div>
        <div class="topbar-meta">
          <div class="lang-switch" role="group" aria-label="Language">
            ${(["en", "it", "es"] as Lang[])
              .map(
                (code) =>
                  `<button type="button" class="lang-btn" data-lang="${code}" aria-pressed="${state.lang === code ? "true" : "false"}">${code.toUpperCase()}</button>`
              )
              .join("")}
          </div>
          <span class="status-pill pill-positive">WG111v3 · ${SNAPSHOT.eepromType}</span>
          <span class="status-pill pill-neutral mono">${SNAPSHOT.vid}:${SNAPSHOT.pid}</span>
        </div>
      </header>

      <div class="sheet-wrap">
        <main class="sheet">
          <div class="page-header">
            <div>
              <h1 class="page-title">${escapeHtml(locActive.title)}</h1>
              <p class="page-subtitle">${escapeHtml(locActive.subtitle)}</p>
            </div>
            <div class="header-actions">
              ${headerAction}
            </div>
          </div>

          ${
            tabs.length > 0
              ? `
                <div class="tabs-bar" role="tablist" aria-label="${escapeHtml(t.tabsAria)}">
                  ${tabs
                    .map(
                      (t) => `
                      <button
                        type="button"
                        class="tab-btn"
                        role="tab"
                        aria-selected="${t.id === activeTab ? "true" : "false"}"
                        data-tab="${t.id}"
                      >${escapeHtml(t.label)}</button>
                    `
                    )
                    .join("")}
                </div>
              `
              : ""
          }

          ${mainContent}
        </main>
      </div>
    </div>
  `;

  if (preserveSearchFocus) {
    const searchEl = document.getElementById("global-search") as HTMLInputElement | null;
    if (searchEl) {
      searchEl.focus();
      if (selectionStart !== null) {
        searchEl.setSelectionRange(selectionStart, selectionStart);
      }
    }
  }

  if (
    activeMod.id === "modulo-6" &&
    activeTab === "laboratorio" &&
    !liveAutoAttempted &&
    state.liveLab.status === "disconnected"
  ) {
    liveAutoAttempted = true;
    connectLiveStream();
  }
}

document.addEventListener("click", (ev) => {
  const target = ev.target as HTMLElement | null;
  if (!target) return;

  const langBtn = target.closest<HTMLElement>("[data-lang]");
  if (langBtn) {
    const nextLang = langBtn.dataset.lang as Lang | undefined;
    if (nextLang === "en" || nextLang === "it" || nextLang === "es") {
      state.lang = nextLang;
      document.documentElement.lang = nextLang;
      try {
        window.localStorage.setItem("rtl8187_lang", nextLang);
      } catch {
        // Ignore storage errors
      }
      renderApp();
    }
    return;
  }

  const navBtn = target.closest<HTMLElement>("[data-nav-module]");
  if (navBtn) {
    const nextMod = navBtn.dataset.navModule as ModuleId;
    const nextTab = (navBtn.dataset.navTab as TabId | undefined) ?? "lezione";
    if (VALID_MODULE_IDS.has(nextMod)) {
      state.moduleId = nextMod;
      state.tab = nextTab;
      state.sidebarOpen = false;
      state.selectedCodeId = "";
      updateHash(nextMod, nextTab);
      renderApp();
      window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
    }
    return;
  }

  const pickBtn = target.closest<HTMLElement>("[data-search-pick]");
  if (pickBtn) {
    const nextMod = pickBtn.dataset.searchPick as ModuleId;
    state.moduleId = nextMod;
    state.tab = "lezione";
    state.searchQuery = "";
    state.sidebarOpen = false;
    updateHash(nextMod, "lezione");
    renderApp();
    return;
  }

  const tabBtn = target.closest<HTMLElement>("[data-tab]");
  if (tabBtn) {
    state.tab = tabBtn.dataset.tab as TabId;
    updateHash(state.moduleId, state.tab);
    renderApp();
    return;
  }

  if (target.closest("[data-toggle-drawer]")) {
    state.sidebarOpen = !state.sidebarOpen;
    renderApp();
    return;
  }

  if (target.closest("[data-close-drawer]")) {
    state.sidebarOpen = false;
    renderApp();
    return;
  }

  const usbDirBtn = target.closest<HTMLElement>("[data-usb-dir]");
  if (usbDirBtn) {
    state.usbLab.dirIn = usbDirBtn.dataset.usbDir === "in";
    renderApp();
    return;
  }

  const usbWidthBtn = target.closest<HTMLElement>("[data-usb-width]");
  if (usbWidthBtn) {
    const w = Number(usbWidthBtn.dataset.usbWidth);
    if (w === 1 || w === 2 || w === 4) {
      state.usbLab.widthBytes = w;
      renderApp();
    }
    return;
  }

  const epBtn = target.closest<HTMLElement>("[data-ep-addr]");
  if (epBtn) {
    state.selectedEndpoint = Number(epBtn.dataset.epAddr);
    renderApp();
    return;
  }

  const eeFilterBtn = target.closest<HTMLElement>("[data-ee-filter]");
  if (eeFilterBtn) {
    state.eepromFilter = eeFilterBtn.dataset.eeFilter as EepromFilter;
    renderApp();
    return;
  }

  const eeWordBtn = target.closest<HTMLElement>("[data-ee-word]");
  if (eeWordBtn) {
    state.selectedWord = Number(eeWordBtn.dataset.eeWord);
    state.microwireCycle = 0;
    renderApp();
    return;
  }

  const cycleStepBtn = target.closest<HTMLElement>("[data-ee-cycle-step]");
  if (cycleStepBtn) {
    const delta = Number(cycleStepBtn.dataset.eeCycleStep);
    state.microwireCycle = Math.max(0, Math.min(26, state.microwireCycle + delta));
    renderApp();
    return;
  }

  const rxBitBtn = target.closest<HTMLElement>("[data-rx-bit]");
  if (rxBitBtn) {
    const bit = Number(rxBitBtn.dataset.rxBit);
    state.rfLab.rxConfMask = (state.rfLab.rxConfMask ^ (1 << bit)) >>> 0;
    renderApp();
    return;
  }

  const rxPresetBtn = target.closest<HTMLElement>("[data-rx-preset]");
  if (rxPresetBtn) {
    const preset = RX_PRESETS.find((p) => p.id === rxPresetBtn.dataset.rxPreset);
    if (preset) {
      state.rfLab.rxConfMask = preset.mask >>> 0;
      renderApp();
    }
    return;
  }

  const rfChanBtn = target.closest<HTMLElement>("[data-rf-chan]");
  if (rfChanBtn) {
    state.rfLab.selectedChannel = Number(rfChanBtn.dataset.rfChan);
    renderApp();
    return;
  }

  const rxFilterBtn = target.closest<HTMLElement>("[data-rx-filter]");
  if (rxFilterBtn) {
    state.rxLab.filter = rxFilterBtn.dataset.rxFilter as RxFrameFilter;
    renderApp();
    return;
  }

  const rxSampleBtn = target.closest<HTMLElement>("[data-rx-sample]");
  if (rxSampleBtn) {
    state.rxLab.selectedSampleIdx = Number(rxSampleBtn.dataset.rxSample);
    renderApp();
    return;
  }

  const rtBitBtn = target.closest<HTMLElement>("[data-rt-bit]");
  if (rtBitBtn) {
    const bit = Number(rtBitBtn.dataset.rtBit);
    state.pcapLab.presentMask = (state.pcapLab.presentMask ^ (1 << bit)) >>> 0;
    renderApp();
    return;
  }

  const pcapSampleBtn = target.closest<HTMLElement>("[data-pcap-sample]");
  if (pcapSampleBtn) {
    state.pcapLab.selectedSampleIdx = Number(pcapSampleBtn.dataset.pcapSample);
    renderApp();
    return;
  }

  const liveConnBtn = target.closest<HTMLElement>("[data-live-connect]");
  if (liveConnBtn) {
    if (liveConnBtn.dataset.liveConnect === "disconnect") {
      disconnectLiveStream();
    } else {
      connectLiveStream();
    }
    return;
  }

  if (target.closest("[data-live-pause]")) {
    state.liveLab.paused = !state.liveLab.paused;
    patchLiveDom();
    return;
  }

  if (target.closest("[data-live-clear]")) {
    state.liveLab.frames = [];
    patchLiveDom();
    return;
  }

  const liveChBtn = target.closest<HTMLElement>("[data-live-ch]");
  if (liveChBtn) {
    const ch = Number(liveChBtn.dataset.liveCh);
    void sendLiveChannelCommand(ch);
    return;
  }

  const codeBtn = target.closest<HTMLElement>("[data-code-id]");
  if (codeBtn) {
    state.selectedCodeId = codeBtn.dataset.codeId ?? "";
    renderApp();
    return;
  }

  const quizBtn = target.closest<HTMLElement>("[data-quiz-id]");
  if (quizBtn) {
    const qid = quizBtn.dataset.quizId ?? "";
    const opt = Number(quizBtn.dataset.quizOpt);
    state.quizAnswers[qid] = opt;
    renderApp();
    return;
  }

  const resetBtn = target.closest<HTMLElement>("[data-quiz-reset]");
  if (resetBtn) {
    const modId = resetBtn.dataset.quizReset as ModuleId;
    const mod = MODULES.find((m) => m.id === modId);
    for (const q of mod?.quiz ?? []) {
      delete state.quizAnswers[q.id];
    }
    renderApp();
  }
});

document.addEventListener("change", (ev) => {
  const target = ev.target as HTMLElement | null;
  if (!target) return;

  if (target.matches("[data-usb-reg]")) {
    const sel = target as HTMLSelectElement;
    state.usbLab.regAddr = Number(sel.value);
    renderApp();
  }
});

document.addEventListener("input", (ev) => {
  const target = ev.target as HTMLElement | null;
  if (!target) return;

  if (target.id === "global-search") {
    state.searchQuery = (target as HTMLInputElement).value;
    renderApp();
    return;
  }

  if (target.matches("[data-ee-cycle-slider]")) {
    state.microwireCycle = Number((target as HTMLInputElement).value);
    renderApp();
  }
});

window.addEventListener("hashchange", () => {
  const parsed = parseHash();
  const nextTab = parsed.tab ?? "lezione";
  if (parsed.moduleId !== state.moduleId || nextTab !== state.tab) {
    state.moduleId = parsed.moduleId;
    state.tab = nextTab;
    renderApp();
  }
});

renderApp();
