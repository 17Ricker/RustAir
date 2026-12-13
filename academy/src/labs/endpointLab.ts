import { SNAPSHOT } from "../data/course";
import type { EndpointRecord } from "../data/types";

function explainEndpoint(ep: EndpointRecord): { role: string; rusbNote: string } {
  if (ep.addressNum === 0x83) {
    return {
      role: "Pipe principale RX (Device -> Host): trasporta tutti i frame IEEE 802.11 ricevuti dall'antenna 2,4 GHz con il descrittore hardware rtl8187b_rx_hdr in coda. È l'endpoint che apriremo nel Modulo 4.",
      rusbNote: "Indirizzo 0x83 = bit 7 (0x80 IN) | numero endpoint 3.",
    };
  }
  if (ep.addressNum === 0x89) {
    return {
      role: "Pipe IN secondaria dell'RTL8187B: canale ausiliario di stato/risposta utilizzato dall'architettura multi-endpoint del chip.",
      rusbNote:
        "Indirizzo 0x89: in rusb ep.number() maschera solo i 3 bit bassi (0x89 & 0x07 = 1), quindi va sempre usato ep.address()!",
    };
  }
  if (ep.addressNum >= 0x04 && ep.addressNum <= 0x07) {
    return {
      role: `Coda di trasmissione Bulk OUT (${ep.address}) per separare le priorità WMM/QoS (Best Effort, Background, Video, Voice) verso il MAC 802.11.`,
      rusbNote: `Indirizzo ${ep.address} = bit 7 = 0 (OUT) | numero endpoint ${ep.addressNum}.`,
    };
  }
  return {
    role: `Pipe Bulk OUT aggiuntiva (${ep.address}) introdotta nella revisione RTL8187B (9 endpoint totali rispetto ai meno numerosi della 8187L) per code TX dedicate / beacon.`,
    rusbNote: `Indirizzo ${ep.address} (bEndpointAddress completo).`,
  };
}

export function renderEndpointLab(selectedAddress: number): string {
  const endpoints = SNAPSHOT.endpoints;
  const active =
    endpoints.find((e) => e.addressNum === selectedAddress) ?? endpoints[0];

  const details = active ? explainEndpoint(active) : null;
  const addrNum = active ? active.addressNum : 0;

  return `
    <div class="stack-24">
      <div class="grid-2-1">
        <div class="card">
          <div class="card-header">
            <h2 class="card-title">I ${endpoints.length} Endpoint reali della NETGEAR WG111v3</h2>
            <span class="card-meta mono">Interfaccia 0 · Classe 0xFF</span>
          </div>
          <div class="ep-list">
            ${endpoints
              .map((ep) => {
                const isSel = active && ep.addressNum === active.addressNum;
                return `
                  <button
                    type="button"
                    class="ep-row ${isSel ? "ep-selected" : ""}"
                    data-ep-addr="${ep.addressNum}"
                  >
                    <span>
                      <strong class="mono">${ep.address}</strong>
                      <span class="card-meta" style="margin-left: 10px;">${ep.transferType} · ${ep.maxPacketSize} B</span>
                    </span>
                    <span class="status-pill ${ep.direction === "IN" ? "pill-positive" : "pill-neutral"}">${ep.direction}</span>
                  </button>
                `;
              })
              .join("")}
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <h2 class="card-title">Dettaglio Endpoint ${active ? active.address : "-"}</h2>
            <span class="card-meta">${active ? active.direction : "-"}</span>
          </div>
          ${
            active && details
              ? `
            <div class="stack-12">
              <div class="bit-row">
                ${[7, 6, 5, 4, 3, 2, 1, 0]
                  .map((b) => {
                    const on = (addrNum & (1 << b)) !== 0;
                    const label = b === 7 ? (on ? "IN" : "OUT") : `b${b}`;
                    return `
                      <div class="bit-box ${on ? "bit-on" : ""}">
                        <div class="bit-idx">b${b}</div>
                        <div class="bit-val">${on ? "1" : "0"}</div>
                        <div class="bit-name">${label}</div>
                      </div>
                    `;
                  })
                  .join("")}
              </div>
              <p style="margin: 0;">${details.role}</p>
              <div class="card-raised">
                <div class="field-label">Nota tecnica rusb</div>
                <div style="font-size: 13px; margin-top: 4px;">${details.rusbNote}</div>
              </div>
            </div>
          `
              : `<p class="card-meta">Nessun endpoint rilevato nello snapshot.</p>`
          }
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Banco registri CSR IDR0..IDR5 letto dal silicio via EP0</h2>
          <span class="card-meta mono">MAC verificato: ${SNAPSHOT.csrMac}</span>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Indirizzo CSR</th>
                <th>Registro</th>
                <th class="num">Valore Hex</th>
                <th class="num">Binario (8 bit)</th>
                <th>Origine EEPROM</th>
              </tr>
            </thead>
            <tbody>
              ${SNAPSHOT.csrMacBytes
                .map((b, i) => {
                  const addr = `0x${(0xff00 + i).toString(16).toUpperCase()}`;
                  const hex = `0x${b.toString(16).toUpperCase().padStart(2, "0")}`;
                  const bin = b.toString(2).padStart(8, "0");
                  return `
                    <tr>
                      <td class="mono">${addr}</td>
                      <td class="mono">IDR${i} (MAC[${i}])</td>
                      <td class="num mono">${hex}</td>
                      <td class="num mono">${bin}</td>
                      <td>Word 0x0${7 + Math.floor(i / 2)} (${i % 2 === 0 ? "byte basso" : "byte alto"})</td>
                    </tr>
                  `;
                })
                .join("")}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}
