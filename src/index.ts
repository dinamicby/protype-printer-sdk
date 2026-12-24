/**
 * protype-printer-sdk
 *
 * Moonraker/Klipper SDK for the Protype printer ecosystem.
 * Provides REST client, WebSocket client, React hooks, utilities.
 *
 * Usage:
 *   import { MoonrakerProvider, usePrinterState, useTemperature } from 'protype-printer-sdk';
 */

// ─── API Layer ──────────────────────────────────────
export { MoonrakerClient } from './api/moonraker-client';
export type { GcodeSendEvent, MoonrakerSocket } from './api/moonraker-client';
export { MoonrakerWebSocket, MoonrakerRpcError, type MoonrakerRpcErrorKind, wsUrlFromHttp } from './api/moonraker-ws';
// `heater_generic` naming: every printer spells its chamber and dryers its own
// way, so reading a slot and setting its target both resolve through these.
export {
  classifyGenericHeater,
  discoverGenericHeaterObjects,
  genericHeaterForSlot,
  genericHeaterLabel,
  genericHeaterName,
  genericHeaterSlotNames,
  genericHeaterSlots,
  isGenericHeaterKey,
  parseGenericHeaters,
} from './api/heaters';
export type { GenericHeaterSlots } from './api/heaters';
// `fan_generic` fans and the config limits a fan reading depends on. The IDEX
// second head's part fan is one (`TOOL1_PART_FAN`): while T1 prints, M106
// drives it instead of `fan`.
export {
  DEFAULT_FAN_LIMITS,
  TOOL1_PART_FAN,
  commandedFanSpeed,
  discoverGenericFanObjects,
  fanLimitsFor,
  fanLimitsFromSettings,
  genericFanLabel,
  isGenericFanKey,
  parseGenericFans,
} from './api/generic-fans';
// Подбор модели по тому, чем принтер представился: `getPrinterIdentity()` на
// клиенте отдаёт личность, эта функция сопоставляет её с каталогом.
export { matchPrinterModel } from './api/match-printer-model';
export type {
  MatchableModel,
  MatchableVendor,
  PrinterIdentity,
} from './api/match-printer-model';
// Каталог принтеров: одна реализация резолвера на десктоп и мобилку.
export { buildCatalogIndex, resolvePrinterModel } from './api/printer-catalog';
export type {
  CatalogIndex,
  CatalogModel,
  CatalogVendor,
  PrinterCatalog,
  ResolvablePrinter,
  ResolvedPrinterModel,
} from './api/printer-catalog';

// ─── Types ──────────────────────────────────────────
export type {
  ConnectionMode,
  MoonrakerConfig,
  PrinterStatus,
  MotionReport,
  HeaterState,
  HeaterLimits,
  TemperatureData,
  GenericHeaterKind,
  GenericHeaterState,
  ToolheadState,
  Position,
  PrintStats,
  VirtualSdCard,
  PrintState,
  KlipperState,
  FilamentSensorState,
  FanState,
  GenericFanState,
  FanLimits,
  GcodeFile,
  GcodeFileMetadata,
  PrintHistoryJob,
  GcodeMacro,
  MoonrakerServerInfo,
  WebcamConfig,
  ApiResult,
  MoonrakerEvent,
  MoonrakerEventType,
  BedMeshData,
} from './api/types';

// ─── React Hooks ────────────────────────────────────
export { MoonrakerProvider, useMoonraker, usePrinterSelector } from './hooks/MoonrakerProvider';
export type { MoonrakerValue } from './hooks/MoonrakerProvider';
export { usePrinterState } from './hooks/usePrinterState';
export { useTemperature } from './hooks/useTemperature';
export { usePrintJob } from './hooks/usePrintJob';
export { useGcode } from './hooks/useGcode';
export { useMotion } from './hooks/useMotion';
export { useFiles } from './hooks/useFiles';
export { useFilament } from './hooks/useFilament';
export { useMacros } from './hooks/useMacros';
export { usePrintHistory } from './hooks/usePrintHistory';

// Hook types
export type { PrinterStateValue } from './hooks/usePrinterState';
export type { TemperatureValue, HeaterInfo } from './hooks/useTemperature';
export type { PrintJobValue } from './hooks/usePrintJob';
export type { GcodeValue, GcodeHistoryEntry } from './hooks/useGcode';
export type { MotionValue, JogParams } from './hooks/useMotion';
export type { FilesValue, UploadProgress } from './hooks/useFiles';
export type { FilamentValue } from './hooks/useFilament';
export type { MacrosValue } from './hooks/useMacros';
export type { PrintHistoryValue, PrintHistoryStats } from './hooks/usePrintHistory';

// ─── Utilities ──────────────────────────────────────
export {
  formatTemp,
  formatTempPair,
  formatDuration,
  formatETA,
  formatProgress,
  formatFileSize,
  formatFilamentLength,
  formatTimestamp,
  formatPower,
} from './utils/format';

export * as gcode from './utils/gcode-builder';

export { createPoller } from './utils/poller';

export {
  ENDPOINTS,
  POLL_INTERVALS,
  TIMEOUTS,
  WS_PORT,
  HTTP_PORT,
  STATUS_OBJECTS,
} from './utils/constants';

// ─── Routes ────────────────────────────────────────
export {
  HUB_ROUTES,
  KIOSK_ROUTES,
  buildPrinterUrl,
  extractPrinterId,
  isPrinterRoute,
  getActiveTab,
} from './routes';

export type { PrinterTab } from './routes';

// ─── Store ──────────────────────────────────────────
export { createPrinterStore, type PrinterStore, type PrinterStoreState } from './store/printer-store';
export { reconcileStatus } from './store/reconcile';
