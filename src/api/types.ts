/**
 * Moonraker API type definitions.
 * Covers all Moonraker REST/WebSocket response shapes.
 */

// ─── Connection ────────────────────────────────────────────

export type ConnectionMode = 'local' | 'remote';

export interface MoonrakerConfig {
  /** Base URL of Moonraker API, e.g. "http://192.168.1.2:7200" (ProControl proxy) */
  baseUrl: string;
  /** local = short polling, fast timeouts. remote = longer intervals, VPN-aware. */
  mode: ConnectionMode;
  /** Override polling interval in ms. Default: local=1000, remote=3000. */
  pollInterval?: number;
  /** HTTP request timeout in ms. Default: local=5000, remote=10000. */
  timeout?: number;
  /** Maximum retry attempts for failed requests. Default: 3. */
  maxRetries?: number;
  /**
   * Returns the current bearer token for the ProControl proxy, or null when
   * unauthenticated. Called per request so a refreshed token is picked up
   * without recreating the client. When omitted, no Authorization header is
   * sent (e.g. talking to a bare Moonraker on a trusted LAN).
   */
  getAuthToken?: () => string | null | undefined;
  /**
   * Returns the current `X-Api-Key` for a Moonraker with `[authorization]`
   * enabled, or null when the printer needs no key. Called per request, like
   * {@link getAuthToken}, so a corrected key is picked up without recreating
   * the client.
   *
   * Orthogonal to {@link getAuthToken}, not an alternative: the ProControl
   * proxy wants a bearer, a third-party Moonraker wants this key, and nothing
   * stops a deployment from needing both.
   */
  getApiKey?: () => string | null | undefined;
  /**
   * Invoked when a printer request is rejected with HTTP 401 (token likely
   * expired). The host app can use this to trigger a token refresh; the next
   * poll/request then picks up the fresh token via {@link getAuthToken}.
   */
  onAuthError?: () => void;
}

// ─── Klipper Printer State ─────────────────────────────────

export type KlipperState = 'ready' | 'startup' | 'shutdown' | 'error';

export type PrintState =
  | 'standby'
  | 'printing'
  | 'paused'
  | 'complete'
  | 'cancelled'
  | 'error';

// ─── Temperature ───────────────────────────────────────────

export interface HeaterState {
  temperature: number;
  target: number;
  power: number;
}

export interface HeaterLimits {
  minTemp: number;
  maxTemp: number;
}

/** What a `heater_generic` is for, guessed from its config name. */
export type GenericHeaterKind = 'chamber' | 'dryer' | 'other';

/** One `heater_generic` as this printer actually spells it. */
export interface GenericHeaterState extends HeaterState {
  /** Full Klipper object key, e.g. "heater_generic heater_box1". */
  name: string;
  /** Bare config name `SET_HEATER_TEMPERATURE HEATER=` wants, e.g. "heater_box1". */
  label: string;
  kind: GenericHeaterKind;
}

export interface TemperatureData {
  extruder: HeaterState | null;
  extruder1: HeaterState | null;
  heaterBed: HeaterState | null;
  /** Heated chamber, whatever this printer's config calls it */
  heaterChamber: HeaterState | null;
  /** First filament dryer, in name order */
  dryingChamber1: HeaterState | null;
  /** Second filament dryer, in name order */
  dryingChamber2: HeaterState | null;
  /** Optional drying chamber 3 (generic_heater drying_chamber_3) */
  dryingChamber3: HeaterState | null;
  /** Optional drying chamber 4 (generic_heater drying_chamber_4) */
  dryingChamber4: HeaterState | null;
  /**
   * Every `heater_generic` this printer reports, under its real Klipper name.
   * The chamber and dryer slots above are picks from this list — use it when
   * the name matters (setting a target) or to reach a heater that fits no slot.
   */
  genericHeaters: GenericHeaterState[];
  /** Camera/enclosure temperature sensor */
  bedGlass: HeaterState | null;
}

// ─── Toolhead / Motion ─────────────────────────────────────

export interface Position {
  x: number;
  y: number;
  z: number;
  e: number;
}

export interface ToolheadState {
  position: Position;
  homed: boolean[];
  maxVelocity: number;
  maxAccel: number;
  printTime: number;
  estimatedPrintTime: number;
  activeExtruder: string;
  /** Per-axis minimum positions reported by Klipper (x, y, z). null if unknown. */
  axisMinimum: { x: number; y: number; z: number } | null;
  /** Per-axis maximum positions reported by Klipper (x, y, z). null if unknown. */
  axisMaximum: { x: number; y: number; z: number } | null;
}

// ─── Print Stats ───────────────────────────────────────────

export interface PrintStats {
  state: PrintState;
  filename: string;
  totalDuration: number;
  printDuration: number;
  filamentUsed: number;
  message: string;
  info: {
    totalLayer: number | null;
    currentLayer: number | null;
  };
}

// ─── Virtual SD Card ───────────────────────────────────────

export interface VirtualSdCard {
  filePath: string;
  progress: number;
  isActive: boolean;
  filePosition: number;
  fileSize: number;
}

// ─── Display Status (slicer-emitted M73 progress + message) ───
export interface DisplayStatus {
  /** 0..1, slicer-emitted progress via M73 — more accurate than vsd. */
  progress: number;
  /** Slicer "message" (M117) shown on physical screen. */
  message: string;
}

// ─── G-code Move (speed factor, position) ─────────────────────
export interface GcodeMove {
  /** User's M220 / set_velocity_limit scale, 1.0 = 100%. */
  speedFactor: number;
  /** M221 extrusion scale. */
  extrudeFactor: number;
  /** Current commanded speed in mm/s. */
  speed: number;
  /**
   * G-code position of the last accepted command, not of the moving head: a jog
   * jumps it to the target at once, homing leaves it still until the end. Where
   * the head is right now is `motionReport.livePosition`. Absent until a
   * `gcode_move` update carrying it arrives, so consumers must fall back to
   * `toolhead.position`.
   */
  gcodePosition?: Position;
  /**
   * The same command in machine coordinates, before bed mesh. The difference
   * from `gcodePosition` is the active offset (SET_GCODE_OFFSET, G92).
   */
  position?: Position;
  /**
   * Current G-code offset (SET_GCODE_OFFSET / babystepping), Klipper's
   * `homing_origin`. `z` is what tuning panels show as "Z offset". Absent
   * until a `gcode_move` payload carrying it arrives.
   */
  homingOrigin?: Position;
}

// ─── Motion Report (where the head is now) ─────────────────

export interface MotionReport {
  /**
   * Machine position at this moment, in the coordinates of `toolhead.position`.
   * Klipper refreshes it four times a second while the machine moves.
   */
  livePosition: { x: number; y: number; z: number };
}

// ─── Fan ───────────────────────────────────────────────────

export interface FanState {
  /**
   * Fan speed, 0.0–1.0, as Klipper reports it: AFTER `max_power`
   * (`fan.py` `_apply_speed` → `last_req_value`), and 0 for a request below
   * `off_below`. Not what M106 asked for — see `commandedFanSpeed`.
   */
  speed: number;
  /** Tachometer reading in RPM, null if tach not configured. */
  rpm: number | null;
}

/** One `fan_generic` as this printer spells it. */
export interface GenericFanState extends FanState {
  /** Full Klipper object key, e.g. "fan_generic Fan_Tool1". */
  name: string;
  /** Bare config name `SET_FAN_SPEED FAN=` wants, e.g. "Fan_Tool1". */
  label: string;
}

/** The fan config options that decide what `speed` reads. */
export interface FanLimits {
  /** Klipper `max_power`, (0, 1]; the reported speed is already multiplied by it. */
  maxPower: number;
  /** Klipper `off_below`, [0, 1]; a request below it switches the fan off. */
  offBelow: number;
}

// ─── Filament Sensors ──────────────────────────────────────

export interface FilamentSensorState {
  name: string;
  enabled: boolean;
  filamentDetected: boolean;
}

// ─── Bed Mesh ──────────────────────────────────────────────

export interface BedMeshData {
  profileName: string;
  meshMin: [number, number];
  meshMax: [number, number];
  probedMatrix: number[][];
  meshMatrix: number[][];
  profiles: Record<string, any>;
}

// ─── Combined Printer Status ───────────────────────────────

export interface PrinterStatus {
  klipperState: KlipperState;
  printStats: PrintStats;
  temperatures: TemperatureData;
  toolhead: ToolheadState;
  virtualSdCard: VirtualSdCard;
  displayStatus: DisplayStatus;
  gcodeMove: GcodeMove;
  /** Absent until the printer reports `motion_report.live_position`. */
  motionReport?: MotionReport;
  fan: FanState | null;
  /**
   * Every `fan_generic` this printer reports, under its real Klipper name —
   * including `fan_generic Fan_Tool1`, the IDEX second head's part fan, which
   * M106 drives instead of `fan` while T1 prints (KlipperModules `idex_macros`).
   */
  genericFans: GenericFanState[];
  filamentSensors: FilamentSensorState[];
  /** Klipper [save_variables] persisted variables (loaded_N, preloaded_N, need_to_*, *_remaining, …) */
  saveVariables: Record<string, number | string | boolean>;
  bedMesh: BedMeshData | null;
  /** Computed fields */
  progress: number;
  eta: Date | null;
  elapsedSeconds: number;
  isConnected: boolean;
}

// ─── Files ─────────────────────────────────────────────────

export interface GcodeFile {
  filename: string;
  path: string;
  size: number;
  modified: number;
}

export interface GcodeFileMetadata extends GcodeFile {
  estimatedTime: number | null;
  filamentTotal: number | null;
  filamentWeight: number | null;
  layerHeight: number | null;
  firstLayerHeight: number | null;
  objectHeight: number | null;
  thumbnails: Thumbnail[];
  slicer: string | null;
  slicerVersion: string | null;
}

export interface Thumbnail {
  width: number;
  height: number;
  size: number;
  relativePath: string;
}

// ─── Print History ─────────────────────────────────────────

export interface PrintHistoryJob {
  jobId: string;
  filename: string;
  status: string;
  startTime: number;
  endTime: number | null;
  totalDuration: number;
  printDuration: number;
  filamentUsed: number;
  metadata: Partial<GcodeFileMetadata> | null;
  thumbnailRelativePath: string | null;
}

// ─── G-code Macros ─────────────────────────────────────────

export interface GcodeMacro {
  name: string;
  description?: string;
}

// ─── Server Info ───────────────────────────────────────────

export interface MoonrakerServerInfo {
  klippyConnected: boolean;
  klippyState: KlipperState;
  moonrakerVersion: string;
  apiVersion: number[];
  apiVersionString: string;
}

// ─── Webcams ───────────────────────────────────────────────

/**
 * A camera configured in Moonraker (`/server/webcams/list`).
 *
 * Note this list is empty on Protype printers — they have no `[webcam]`
 * sections and serve their stream through go2rtc — and is the *only* source of
 * cameras on a third-party Klipper, which has no go2rtc at all. A consumer
 * therefore has to merge the two, not pick one.
 */
export interface WebcamConfig {
  name: string;
  location: string;
  service: string;
  streamUrl: string;
  snapshotUrl: string;
  targetFps: number;
  flipHorizontal: boolean;
  flipVertical: boolean;
  rotation: number;
  aspectRatio: string;
  enabled: boolean;
}

// ─── API Result wrapper ────────────────────────────────────

export interface ApiResult<T> {
  success: boolean;
  data?: T;
  error?: string;
  /**
   * Почему не удалось: `rejected` — сервер ответил отказом; `transport` — ответа
   * нет; `timeout` — ждать перестали мы; `busy` — не отправляли, места нет.
   */
  kind?: 'rejected' | 'transport' | 'timeout' | 'busy';
}

// ─── WebSocket Events ──────────────────────────────────────

export type MoonrakerEventType =
  | 'notify_status_update'
  | 'notify_gcode_response'
  | 'notify_klippy_ready'
  | 'notify_klippy_shutdown'
  | 'notify_klippy_disconnected'
  | 'notify_filelist_changed'
  | 'notify_history_changed'
  | 'notify_update_response'
  | 'notify_proc_stat_update';

export interface MoonrakerEvent<T = unknown> {
  method: MoonrakerEventType;
  params: T[];
}
