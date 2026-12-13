export interface EndpointRecord {
  address: string;
  addressNum: number;
  direction: "IN" | "OUT";
  transferType: string;
  maxPacketSize: number;
}

export interface ChannelCalRecord {
  channel: number;
  wordOffset: number;
  rawByte: number;
  cckNibble: number;
  ofdmNibble: number;
}

export interface HardwareSnapshot {
  capturedIn: string;
  bus: number;
  address: number;
  vid: string;
  pid: string;
  usbVersion: string;
  speed: string;
  ep0MaxPacket: number;
  manufacturer: string;
  product: string;
  serial: string;
  endpoints: EndpointRecord[];
  csrMacBytes: number[];
  csrMac: string;
  rcr: number;
  rcrHex: string;
  eepromType: string;
  eepromAddrBits: number;
  eepromWords: number[];
  decoded: {
    idWord: string;
    idWordValid: boolean;
    vid: string;
    pid: string;
    channelPlan: number;
    eepromVersion: number;
    txpwrBaseRaw: string;
    txpwrBaseCck: number;
    txpwrBaseOfdm: number;
    rfChipId: number;
    mac: string;
    macBytes: number[];
    selectGpio: string;
    channels: ChannelCalRecord[];
  };
  mod3?: Mod3Telemetry;
  mod4?: Mod4CaptureReport;
  mod5?: Mod5PcapReport;
}

export interface HopChannelStat {
  channel: number;
  freqMhz: number;
  packets: number;
}

export interface PcapSampleRecord {
  index: number;
  channel: number;
  freqMhz: number;
  totalLen: number;
  signalDbm: number;
  rateMbps: number;
  macTimeUs: number;
  subtypeName: string;
  summary: string;
  pcapRecHex: string;
  radiotapHex: string;
}

export interface Mod5PcapReport {
  outputPath: string;
  linktype: number;
  linktypeName: string;
  dwellMsPerChannel: number;
  packetsWritten: number;
  totalBytes: number;
  globalHeaderHex: string;
  hopChannels: HopChannelStat[];
  samples: PcapSampleRecord[];
}

export interface Mod4ChannelStat {
  channel: number;
  freqMhz: number;
  frames: number;
  mgmt: number;
  ctrl: number;
  data: number;
  crcErr: number;
}

export interface AccessPointRecord {
  bssid: string;
  ssid: string;
  channel: number;
  rssiDbm: number;
  rateMbps: number;
  security: string;
  beaconCount: number;
}

export interface CapturedFrameRecord {
  captureChannel: number;
  freqMhz: number;
  frameLen: number;
  flagsHex: string;
  rateMbps: number;
  macTimeUs: number;
  agc: number;
  signalDbm: number;
  antenna: number;
  sq: number;
  snr: number;
  crcErr: boolean;
  typeName: string;
  subtypeName: string;
  frameControlHex: string;
  toDs: boolean;
  fromDs: boolean;
  protected: boolean;
  durationUs: number;
  addr1: string | null;
  addr2: string | null;
  addr3: string | null;
  seqNum: number | null;
  ssid: string | null;
  security: string | null;
  frameHex: string;
  trailerHex: string;
}

export interface Mod4CaptureReport {
  dwellMsPerChannel: number;
  totalTransfers: number;
  totalFrames: number;
  mgmtCount: number;
  ctrlCount: number;
  dataCount: number;
  crcErrCount: number;
  scanChannels: Mod4ChannelStat[];
  accessPoints: AccessPointRecord[];
  samples: CapturedFrameRecord[];
}

export interface ChannelSweepRecord {
  channel: number;
  freqMhz: number;
  pllWordHex: string;
  txGainCckHex: string;
  txGainOfdmHex: string;
}

export interface Mod3Telemetry {
  asicRev: number;
  hwRev: string;
  initDurationMs: number;
  cmdRegHex: string;
  msrRegHex: string;
  rxConf: number;
  rxConfHex: string;
  tunedChannel: number;
  channelSweeps: ChannelSweepRecord[];
  tsfStartUs: number;
  tsfEndUs: number;
  tsfDeltaUs: number;
}

export type ModuleId =
  | "overview"
  | "modulo-0"
  | "modulo-1"
  | "modulo-2"
  | "modulo-3"
  | "modulo-4"
  | "modulo-5"
  | "modulo-6";

export interface LiveApEntry {
  bssid: string;
  ssid: string;
  channel: number;
  rssiDbm: number;
  security: string;
  beaconCount: number;
}

export interface LiveFrameEvent {
  channel: number;
  freqMhz: number;
  typeName: string;
  subtypeName: string;
  signalDbm: number;
  rateMbps: number;
  addr1: string | null;
  addr2: string | null;
  addr3: string | null;
  ssid: string | null;
  security: string | null;
  frameLen: number;
  macTimeUs: number;
}

export interface LiveStatsEvent {
  connected: boolean;
  hwRev: string;
  mode: "hop" | "fixed";
  activeChannel: number;
  freqMhz: number;
  totalFrames: number;
  fps: number;
  mgmt: number;
  ctrl: number;
  data: number;
  crcErr: number;
  channelCounts: number[];
  accessPoints: LiveApEntry[];
  uptimeSec: number;
}

export type TabId = "lezione" | "laboratorio" | "codice" | "verifica";

export interface LessonBlock {
  title: string;
  paragraphs: string[];
  bullets?: string[];
  codeSnippet?: {
    caption: string;
    code: string;
  };
}

export interface QuizQuestion {
  id: string;
  question: string;
  options: string[];
  correctIndex: number;
  explanation: string;
}

export interface CodeSourceEntry {
  id: string;
  label: string;
  path: string;
  description: string;
  content: string;
}

export interface ModuleDef {
  id: ModuleId;
  shortTitle: string;
  title: string;
  subtitle: string;
  status: "done" | "planned";
  statusLabel: string;
  summary: string;
  keywords: string[];
  lessons: LessonBlock[];
  codeSources?: CodeSourceEntry[];
  cToRustNote?: {
    cTitle: string;
    cCode: string;
    rustTitle: string;
    rustNote: string;
  };
  quiz?: QuizQuestion[];
  plannedSpecs?: {
    registersOrStructs: { name: string; detail: string }[];
    deliverables: string[];
  };
}
