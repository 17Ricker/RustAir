export interface UsbLabState {
  dirIn: boolean;
  regAddr: number;
  widthBytes: 1 | 2 | 4;
}

const PRESET_REGS: { addr: number; label: string; desc: string }[] = [
  { addr: 0xff00, label: "0xFF00 · IDR0 (MAC[0])", desc: "Primo byte dell'indirizzo MAC nei registri CSR" },
  { addr: 0xff05, label: "0xFF05 · IDR5 (MAC[5])", desc: "Ultimo byte dell'indirizzo MAC nei registri CSR" },
  { addr: 0xff44, label: "0xFF44 · RCR (Receive Config)", desc: "Configurazione ricezione + bit 6 selezione EEPROM 9356SEL" },
  { addr: 0xff50, label: "0xFF50 · EEPROM_CMD (9346CR)", desc: "Controllo 4-wire Microwire (EEDO/EEDI/EESK/EECS) e modalità PROGRAM" },
];

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function renderUsbBuilderLab(state: UsbLabState): string {
  const bmRequestType = (state.dirIn ? 0x80 : 0x00) | 0x40;
  const bRequest = 0x05;
  const wValueLe = [state.regAddr & 0xff, (state.regAddr >> 8) & 0xff];
  const setupBytes = [
    bmRequestType,
    bRequest,
    wValueLe[0],
    wValueLe[1],
    0x00,
    0x00,
    state.widthBytes,
    0x00,
  ];

  const bitLabels = [
    { idx: 7, name: "Dir", desc: state.dirIn ? "1=IN" : "0=OUT" },
    { idx: 6, name: "Tipo1", desc: "1" },
    { idx: 5, name: "Tipo0", desc: "0 (Vendor)" },
    { idx: 4, name: "Dest4", desc: "0" },
    { idx: 3, name: "Dest3", desc: "0" },
    { idx: 2, name: "Dest2", desc: "0" },
    { idx: 1, name: "Dest1", desc: "0" },
    { idx: 0, name: "Dest0", desc: "0 (Dev)" },
  ];

  const regHex = `0x${state.regAddr.toString(16).toUpperCase().padStart(4, "0")}`;
  const reqHex = `0x${bmRequestType.toString(16).toUpperCase().padStart(2, "0")}`;

  const cFunc = state.dirIn
    ? `rtl818x_ioread${state.widthBytes * 8}(priv, (void *)${regHex});`
    : `rtl818x_iowrite${state.widthBytes * 8}(priv, (void *)${regHex}, val);`;

  const rustFunc = state.dirIn
    ? `let mut buf = [0u8; ${state.widthBytes}];\nhandle.read_control(${reqHex}, 0x05, ${regHex}, 0, &mut buf, timeout)?;`
    : `let buf = val.to_le_bytes(); // [u8; ${state.widthBytes}]\nhandle.write_control(${reqHex}, 0x05, ${regHex}, 0, &buf, timeout)?;`;

  return `
    <div class="stack-24">
      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Costruttore interattivo Setup Packet USB (EP0)</h2>
          <span class="card-meta mono">8 byte · Little-Endian</span>
        </div>

        <div class="field-row">
          <div class="field-group">
            <span class="field-label">Direzione trasferimento</span>
            <div class="btn-row">
              <button type="button" class="btn ${state.dirIn ? "btn-active" : ""}" data-usb-dir="in">IN · Lettura (0xC0)</button>
              <button type="button" class="btn ${!state.dirIn ? "btn-active" : ""}" data-usb-dir="out">OUT · Scrittura (0x40)</button>
            </div>
          </div>

          <div class="field-group">
            <label class="field-label" for="usb-reg-preset">Registro CSR target</label>
            <select id="usb-reg-preset" class="field-select" data-usb-reg>
              ${PRESET_REGS.map(
                (r) =>
                  `<option value="${r.addr}" ${r.addr === state.regAddr ? "selected" : ""}>${escapeHtml(r.label)}</option>`
              ).join("")}
            </select>
          </div>

          <div class="field-group">
            <span class="field-label">Ampiezza dato (wLength)</span>
            <div class="btn-row">
              ${([1, 2, 4] as const)
                .map(
                  (w) =>
                    `<button type="button" class="btn ${state.widthBytes === w ? "btn-active" : ""}" data-usb-width="${w}">${w} byte (u${w * 8})</button>`
                )
                .join("")}
            </div>
          </div>
        </div>

        <div class="stack-12">
          <div class="field-label">Scomposizione bit di bmRequestType = <span class="mono">${reqHex}</span></div>
          <div class="bit-row">
            ${bitLabels
              .map((b) => {
                const bitOn = (bmRequestType & (1 << b.idx)) !== 0;
                return `
                  <div class="bit-box ${bitOn ? "bit-on" : ""}">
                    <div class="bit-idx">b${b.idx}</div>
                    <div class="bit-val">${bitOn ? "1" : "0"}</div>
                    <div class="bit-name">${escapeHtml(b.desc)}</div>
                  </div>
                `;
              })
              .join("")}
          </div>
        </div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-header">
            <h2 class="card-title">Pacchetto Setup sul cavo USB (8 byte)</h2>
            <span class="card-meta mono">${setupBytes.map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join(" ")}</span>
          </div>
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Offset</th>
                  <th>Campo</th>
                  <th class="num">Valore Hex</th>
                  <th>Significato</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td class="mono">0</td>
                  <td class="mono">bmRequestType</td>
                  <td class="num mono">${reqHex}</td>
                  <td>${state.dirIn ? "IN | Vendor | Device" : "OUT | Vendor | Device"}</td>
                </tr>
                <tr>
                  <td class="mono">1</td>
                  <td class="mono">bRequest</td>
                  <td class="num mono">0x05</td>
                  <td>${state.dirIn ? "RTL8187_REQ_GET_REG" : "RTL8187_REQ_SET_REG"}</td>
                </tr>
                <tr>
                  <td class="mono">2..3</td>
                  <td class="mono">wValue (LE)</td>
                  <td class="num mono">0x${wValueLe[0].toString(16).toUpperCase().padStart(2, "0")} 0x${wValueLe[1].toString(16).toUpperCase().padStart(2, "0")}</td>
                  <td>Indirizzo ${regHex} in Little-Endian</td>
                </tr>
                <tr>
                  <td class="mono">4..5</td>
                  <td class="mono">wIndex (LE)</td>
                  <td class="num mono">0x00 0x00</td>
                  <td>Pagina registri 0</td>
                </tr>
                <tr>
                  <td class="mono">6..7</td>
                  <td class="mono">wLength (LE)</td>
                  <td class="num mono">0x0${state.widthBytes} 0x00</td>
                  <td>Trasferimento di ${state.widthBytes} byte</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <h2 class="card-title">Equivalenza C Kernel ↔ Rust rusb</h2>
            <span class="card-meta">Chiamata generata</span>
          </div>
          <div class="stack-12">
            <div>
              <div class="field-label" style="margin-bottom: 6px;">Driver Linux (C)</div>
              <pre class="code-block">${escapeHtml(cFunc)}</pre>
            </div>
            <div>
              <div class="field-label" style="margin-bottom: 6px;">Il nostro driver (Rust user-space)</div>
              <pre class="code-block">${escapeHtml(rustFunc)}</pre>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}
