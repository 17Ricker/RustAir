import { SNAPSHOT, describeEepromWord } from "../data/course";

export type EepromFilter = "all" | "signature" | "vidpid" | "rf" | "mac" | "channels" | "strings";

export interface MicrowireCycle {
  index: number;
  phase: "Startup" | "Opcode (110)" | "Indirizzo (6 bit)" | "Dato (16 bit)" | "Cleanup";
  label: string;
  cs: 0 | 1;
  ck: "pulse";
  di: 0 | 1;
  doBit: 0 | 1;
  regOnHighHex: string;
}

export function buildMicrowireCycles(wordAddr: number, wordValue: number): MicrowireCycle[] {
  const cycles: MicrowireCycle[] = [];
  let idx = 0;

  // 1. Startup cycle
  cycles.push({
    index: idx++,
    phase: "Startup",
    label: "CS=1, impulso sync",
    cs: 1,
    ck: "pulse",
    di: 0,
    doBit: 0,
    regOnHighHex: "0x8C", // 0x80 PROGRAM | 0x08 CS | 0x04 CK
  });

  // 2. Opcode READ = 0b110 (3 bit MSB-first)
  const opBits: (0 | 1)[] = [1, 1, 0];
  const opNames = ["Start(1)", "Op1(1)", "Op0(0)"];
  for (let i = 0; i < 3; i++) {
    const di = opBits[i];
    const regHigh = 0x80 | 0x08 | 0x04 | (di ? 0x02 : 0x00);
    cycles.push({
      index: idx++,
      phase: "Opcode (110)",
      label: opNames[i],
      cs: 1,
      ck: "pulse",
      di,
      doBit: 0,
      regOnHighHex: `0x${regHigh.toString(16).toUpperCase().padStart(2, "0")}`,
    });
  }

  // 3. Indirizzo word a 6 bit (MSB-first, bit 5..0)
  for (let b = 5; b >= 0; b--) {
    const di = ((wordAddr >> b) & 1) as 0 | 1;
    const regHigh = 0x80 | 0x08 | 0x04 | (di ? 0x02 : 0x00);
    cycles.push({
      index: idx++,
      phase: "Indirizzo (6 bit)",
      label: `A${b}=${di}`,
      cs: 1,
      ck: "pulse",
      di,
      doBit: 0,
      regOnHighHex: `0x${regHigh.toString(16).toUpperCase().padStart(2, "0")}`,
    });
  }

  // 4. Lettura dato a 16 bit su EEDO (MSB-first, bit 15..0)
  for (let b = 15; b >= 0; b--) {
    const doBit = ((wordValue >> b) & 1) as 0 | 1;
    const regHigh = 0x80 | 0x08 | 0x04 | (doBit ? 0x01 : 0x00);
    cycles.push({
      index: idx++,
      phase: "Dato (16 bit)",
      label: `D${b}=${doBit}`,
      cs: 1,
      ck: "pulse",
      di: 0,
      doBit,
      regOnHighHex: `0x${regHigh.toString(16).toUpperCase().padStart(2, "0")}`,
    });
  }

  // 5. Cleanup cycle
  cycles.push({
    index: idx++,
    phase: "Cleanup",
    label: "CS=0, impulso finale",
    cs: 0,
    ck: "pulse",
    di: 0,
    doBit: 0,
    regOnHighHex: "0x84", // 0x80 PROGRAM | 0x04 CK
  });

  return cycles;
}

function renderTimingSvg(cycles: MicrowireCycle[], activeCycle: number): string {
  const leftPad = 94;
  const colW = 24;
  const width = leftPad + cycles.length * colW + 16;
  const height = 196;

  const tracks = [
    { name: "EECS (b3)", yHi: 28, yLo: 46, color: "#1b6c80", getVal: (c: MicrowireCycle) => c.cs },
    { name: "EESK (b2)", yHi: 68, yLo: 86, color: "#353736", getVal: () => 1 as const },
    { name: "EEDI (b1)", yHi: 108, yLo: 126, color: "#2f70bb", getVal: (c: MicrowireCycle) => c.di },
    { name: "EEDO (b0)", yHi: 148, yLo: 166, color: "#1e7b4f", getVal: (c: MicrowireCycle) => c.doBit },
  ];

  const makeWave = (trackIdx: number): string => {
    const t = tracks[trackIdx];
    const pts: string[] = [];
    for (let i = 0; i < cycles.length; i++) {
      const x0 = leftPad + i * colW;
      const xMid = x0 + colW / 2;
      const x1 = x0 + colW;
      if (trackIdx === 1) {
        // Clock pulse high -> low on every cycle
        pts.push(`${x0},${t.yLo} ${x0 + 4},${t.yLo} ${x0 + 4},${t.yHi} ${xMid},${t.yHi} ${xMid},${t.yLo} ${x1},${t.yLo}`);
      } else {
        const y = t.getVal(cycles[i]) === 1 ? t.yHi : t.yLo;
        pts.push(`${x0},${y} ${x1},${y}`);
      }
    }
    return `<polyline fill="none" stroke="${t.color}" stroke-width="2" points="${pts.join(" ")}" />`;
  };

  const activeX = leftPad + activeCycle * colW;

  return `
    <svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Diagramma temporale Microwire a 4 tracce">
      <rect x="${activeX}" y="14" width="${colW}" height="162" fill="#e4f0f3" rx="3" />
      ${cycles
        .map((_c, i) => {
          const x = leftPad + i * colW;
          return `<line x1="${x}" y1="16" x2="${x}" y2="174" stroke="#f0f1f2" stroke-width="1" />`;
        })
        .join("")}
      ${tracks
        .map(
          (t, i) => `
          <text x="8" y="${t.yLo - 3}" fill="#131416" font-family="IBM Plex Mono, monospace" font-size="11">${t.name}</text>
          ${makeWave(i)}
        `
        )
        .join("")}
      <text x="${leftPad}" y="190" fill="#5d5f60" font-family="IBM Plex Sans, sans-serif" font-size="11">Sync</text>
      <text x="${leftPad + 1.7 * colW}" y="190" fill="#2f70bb" font-family="IBM Plex Sans, sans-serif" font-size="11">Op 110</text>
      <text x="${leftPad + 4.8 * colW}" y="190" fill="#2f70bb" font-family="IBM Plex Sans, sans-serif" font-size="11">Addr 6 bit</text>
      <text x="${leftPad + 11.2 * colW}" y="190" fill="#1e7b4f" font-family="IBM Plex Sans, sans-serif" font-size="11">Lettura 16 bit su EEDO (MSB -> LSB)</text>
      <text x="${leftPad + 25.8 * colW}" y="190" fill="#5d5f60" font-family="IBM Plex Sans, sans-serif" font-size="11">End</text>
    </svg>
  `;
}

export function renderEepromLab(
  selectedWord: number,
  filter: EepromFilter,
  cycleIdx: number
): string {
  const words = SNAPSHOT.eepromWords;
  const safeWordIdx = Math.max(0, Math.min(words.length - 1, selectedWord));
  const wordVal = words[safeWordIdx] ?? 0;
  const info = describeEepromWord(safeWordIdx, wordVal);

  const cycles = buildMicrowireCycles(safeWordIdx, wordVal);
  const safeCycle = Math.max(0, Math.min(cycles.length - 1, cycleIdx));
  const curCycle = cycles[safeCycle];

  const lo = wordVal & 0xff;
  const hi = (wordVal >> 8) & 0xff;

  const filters: { id: EepromFilter; label: string }[] = [
    { id: "all", label: "Tutti (64)" },
    { id: "signature", label: "Firma 0x8129" },
    { id: "vidpid", label: "VID:PID" },
    { id: "mac", label: "MAC Address" },
    { id: "rf", label: "RF & Base" },
    { id: "channels", label: "Canali 1–14" },
    { id: "strings", label: "Stringhe USB" },
  ];

  return `
    <div class="stack-24">
      <div class="grid-2-1">
        <div class="card">
          <div class="card-header">
            <h2 class="card-title">Mappa reale EEPROM 93C46 (64 word / 128 byte)</h2>
            <span class="card-meta mono">RCR 0xFF44 = ${SNAPSHOT.rcrHex} (9356SEL=0)</span>
          </div>

          <div class="btn-row" style="margin-bottom: 14px;">
            ${filters
              .map(
                (f) =>
                  `<button type="button" class="btn ${filter === f.id ? "btn-active" : ""}" data-ee-filter="${f.id}">${f.label}</button>`
              )
              .join("")}
          </div>

          <div class="hex-grid">
            ${words
              .map((w, idx) => {
                const desc = describeEepromWord(idx, w);
                const matches = filter === "all" || desc.category === filter;
                const isSel = idx === safeWordIdx;
                const cls = isSel
                  ? "hex-selected"
                  : filter === "all"
                    ? ""
                    : matches
                      ? "hex-match"
                      : "hex-dim";
                return `
                  <button type="button" class="hex-cell ${cls}" data-ee-word="${idx}">
                    <span class="hex-addr">0x${idx.toString(16).toUpperCase().padStart(2, "0")}</span>
                    <span class="hex-val">${w.toString(16).toUpperCase().padStart(4, "0")}</span>
                  </button>
                `;
              })
              .join("")}
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <h2 class="card-title">Word 0x${safeWordIdx.toString(16).toUpperCase().padStart(2, "0")} selezionata</h2>
            <span class="card-meta mono">0x${wordVal.toString(16).toUpperCase().padStart(4, "0")}</span>
          </div>
          <div class="stack-12">
            <div>
              <div class="field-label">Significato hardware</div>
              <div style="font-weight: 600; margin-top: 2px;">${info.label}</div>
              <p style="margin: 6px 0 0 0; font-size: 13px;">${info.detail}</p>
            </div>
            <div class="card-raised">
              <div class="field-label">Decodifica binaria e byte</div>
              <div class="mono" style="font-size: 13px; margin-top: 6px;">
                16-bit: ${wordVal.toString(2).padStart(16, "0")}<br/>
                Little-Endian: [lo=0x${lo.toString(16).toUpperCase().padStart(2, "0")}, hi=0x${hi.toString(16).toUpperCase().padStart(2, "0")}]<br/>
                Indirizzo EEPROM 6-bit: ${safeWordIdx.toString(2).padStart(6, "0")} (${safeWordIdx})
              </div>
            </div>
            <div class="card-raised">
              <div class="field-label">Comando Microwire inviato su EEDI</div>
              <div class="mono" style="font-size: 13px; margin-top: 6px;">
                (0b110 &lt;&lt; 6) | 0x${safeWordIdx.toString(16).toUpperCase().padStart(2, "0")} = 0b110_${safeWordIdx.toString(2).padStart(6, "0")}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Analizzatore logico Microwire a 4 tracce (lettura word 0x${safeWordIdx.toString(16).toUpperCase().padStart(2, "0")})</h2>
          <span class="card-meta mono">Ciclo ${curCycle.index + 1}/${cycles.length} · ${curCycle.phase}</span>
        </div>

        <div class="svg-wrap" style="margin-bottom: 14px;">
          ${renderTimingSvg(cycles, safeCycle)}
        </div>

        <div class="field-row" style="margin-bottom: 10px;">
          <div class="field-group" style="flex: 1; min-width: 240px;">
            <label class="field-label" for="microwire-cycle-slider">Scorri i 27 cicli di clock (EESK) passo passo</label>
            <input
              id="microwire-cycle-slider"
              class="range-slider"
              type="range"
              min="0"
              max="${cycles.length - 1}"
              value="${safeCycle}"
              data-ee-cycle-slider
            />
          </div>
          <div class="btn-row">
            <button type="button" class="btn" data-ee-cycle-step="-1">Ciclo precedente</button>
            <button type="button" class="btn" data-ee-cycle-step="1">Ciclo successivo</button>
          </div>
        </div>

        <div class="card-raised">
          <div class="mono" style="font-size: 13px;">
            <strong>${curCycle.phase}</strong> (${curCycle.label}) · EECS=${curCycle.cs} · EEDI=${curCycle.di} · EEDO=${curCycle.doBit} · Valore scritto in <strong>EEPROM_CMD (0xFF50)</strong> sul fronte alto di clock = <strong>${curCycle.regOnHighHex}</strong>
          </div>
        </div>
      </div>
    </div>
  `;
}
