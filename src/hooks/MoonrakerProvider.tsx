/**
 * MoonrakerProvider — React context that manages Moonraker connection.
 *
 * Provides MoonrakerClient (REST) and MoonrakerWebSocket (real-time) to all
 * child components via context. Handles connection lifecycle, auto-reconnect,
 * and status polling.
 *
 * Usage (point baseUrl at the ProControl proxy, and pass getAuthToken so every
 * request/upgrade carries the Bearer JWT it requires):
 *   <MoonrakerProvider
 *     baseUrl="http://192.168.1.2:7200"
 *     mode="remote"
 *     getAuthToken={() => currentAccessToken}>
 *     <PrinterDashboard />
 *   </MoonrakerProvider>
 */
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useMemo,
  useCallback,
  type ReactNode,
} from 'react';
import { useStore } from 'zustand';
import { useStoreWithEqualityFn } from 'zustand/traditional';
import { MoonrakerClient } from '../api/moonraker-client';
import { MoonrakerWebSocket, wsUrlFromHttp, wsdiag } from '../api/moonraker-ws';
import type { ApiResult, ConnectionMode, PrinterStatus, MoonrakerConfig } from '../api/types';
import {
  classifyGenericHeater,
  discoverGenericHeaterObjects,
  genericHeaterLabel,
  genericHeaterSlots,
  isGenericHeaterKey,
} from '../api/heaters';
import { genericFansToQuery, isGenericFanKey, mergeGenericFan } from '../api/generic-fans';
import { parseMotionReport } from '../api/motion-report';
import { createPoller } from '../utils/poller';
import {
  createPrinterStore,
  type PrinterStore,
  type PrinterStoreState,
} from '../store/printer-store';

/**
 * Есть ли связь после опроса статуса; `failure` — почему он не удался, `null` — удался.
 *
 * Статус, идущий по сокету, перекрывает только молчание HTTP: опрос мог не
 * дождаться соединения. Ответ с отказом — это ответ: 503 приходит, когда процесс
 * Klipper мёртв, а плата жива, и показывать застывший статус как живой нельзя.
 */
export function connectedAfterPoll(failure: ApiResult<unknown>['kind'] | null, freshStatus: boolean): boolean {
  if (failure === null) return true;
  return failure !== 'rejected' && freshStatus;
}

// ─── Context Shape ─────────────────────────────────────────

/**
 * Only stable references live in context — identity never changes between
 * ticks. Reactive state (status / connection flags) lives in the zustand
 * store and is read via `useStore(ctx.store)` so an unchanged tick (which
 * `applyStatus` short-circuits) triggers no re-render.
 */
interface MoonrakerContextValue {
  /** REST API client */
  client: MoonrakerClient;
  /** WebSocket client for real-time data */
  ws: MoonrakerWebSocket;
  /** Connection config */
  config: MoonrakerConfig;
  /** Force a status refresh */
  refresh: () => Promise<void>;
  /** Reactive printer store (status + connection flags) */
  store: PrinterStore;
}

/** Public shape returned by {@link useMoonraker} — unchanged from before. */
export interface MoonrakerValue {
  /** REST API client */
  client: MoonrakerClient;
  /** WebSocket client for real-time data */
  ws: MoonrakerWebSocket;
  /** Current printer status (from polling + WS) */
  status: PrinterStatus | null;
  /** Whether connected to Moonraker */
  isConnected: boolean;
  /** Whether WebSocket is connected */
  wsConnected: boolean;
  /** Connection error message */
  error: string | null;
  /** Force a status refresh */
  refresh: () => Promise<void>;
  /** Connection config */
  config: MoonrakerConfig;
}

const MoonrakerContext = createContext<MoonrakerContextValue | null>(null);

// ─── Provider Props ────────────────────────────────────────

interface MoonrakerProviderProps {
  children: ReactNode;
  baseUrl: string;
  mode?: ConnectionMode;
  /** Override polling interval in ms */
  pollInterval?: number;
  /** Disable WebSocket (use polling only) */
  disableWebSocket?: boolean;
  /**
   * Слать G-code и аварийную остановку по WebSocket, а не по HTTP. По умолчанию —
   * только в режиме `local`: пропускает ли команды облачный релей, не проверено.
   */
  commandsOverSocket?: boolean;
  /**
   * Resolves the current bearer token for the ProControl proxy. Should be a
   * stable reference (e.g. a ref reader) so identity doesn't change on token
   * refresh — otherwise the client/WS would be recreated each refresh.
   */
  getAuthToken?: () => string | null | undefined;
  /**
   * Resolves the current `X-Api-Key` for a Moonraker with `[authorization]`
   * enabled. Like {@link getAuthToken} it should be a stable reference so the
   * client/WS are not recreated when the key changes; the client reads it
   * fresh per request.
   */
  getApiKey?: () => string | null | undefined;
  /** Called when a printer request is rejected with 401 (token likely expired). */
  onAuthError?: () => void;
}

// ─── Provider Component ────────────────────────────────────

export function MoonrakerProvider({
  children,
  baseUrl,
  mode = 'remote',
  pollInterval,
  disableWebSocket = false,
  commandsOverSocket = mode === 'local',
  getAuthToken,
  getApiKey,
  onAuthError,
}: MoonrakerProviderProps) {
  // Keep the auth callbacks in refs so the client/WS aren't recreated when the
  // parent passes a fresh function identity (e.g. on token refresh). The client
  // reads the token fresh per request via these stable wrappers.
  const getAuthTokenRef = useRef(getAuthToken);
  getAuthTokenRef.current = getAuthToken;
  const getApiKeyRef = useRef(getApiKey);
  getApiKeyRef.current = getApiKey;
  const onAuthErrorRef = useRef(onAuthError);
  onAuthErrorRef.current = onAuthError;

  const stableGetAuthToken = useCallback(
    () => getAuthTokenRef.current?.(),
    [],
  );
  const stableGetApiKey = useCallback(() => getApiKeyRef.current?.(), []);
  const stableOnAuthError = useCallback(() => onAuthErrorRef.current?.(), []);

  // Stable config reference
  const config: MoonrakerConfig = useMemo(
    () => ({
      baseUrl,
      mode,
      pollInterval,
      getAuthToken: stableGetAuthToken,
      getApiKey: stableGetApiKey,
      onAuthError: stableOnAuthError,
    }),
    [baseUrl, mode, pollInterval, stableGetAuthToken, stableGetApiKey, stableOnAuthError],
  );

  // REST client
  const client = useMemo(() => new MoonrakerClient(config), [config]);

  // Reactive printer store — created once per provider instance.
  const store = useMemo(() => createPrinterStore(), [client]);

  // WebSocket client
  const ws = useMemo(() => {
    const wsUrl = wsUrlFromHttp(baseUrl);
    return new MoonrakerWebSocket({
      url: wsUrl,
      autoReconnect: true,
      reconnectDelay: mode === 'local' ? 1000 : 3000,
      getAuthToken: stableGetAuthToken,
      getApiKey: stableGetApiKey,
    });
  }, [baseUrl, mode, stableGetAuthToken, stableGetApiKey]);

  // ─── Polling ─────────────────────────────────────────

  const refresh = useCallback(async () => {
    let error: string | null = null;
    let failure: ApiResult<unknown>['kind'] | null = null;
    try {
      const result = await client.getPrinterStatus();
      if (result.success && result.data) {
        store.getState().applyStatus(result.data);
      } else {
        error = result.error ?? 'Failed to fetch printer status';
        failure = result.kind ?? 'rejected';
      }
    } catch (err) {
      error = err instanceof Error ? err.message : 'Connection error';
      failure = 'transport';
    }
    store.getState().setConnection({
      isConnected: connectedAfterPoll(failure, ws.hasFreshStatus()),
      error,
    });
  }, [client, store, ws]);

  // Poll on interval — createPoller guarantees no overlapping requests
  // (a hung Moonraker used to stack timed-out requests every 2 s).
  //
  // Cadence is dynamic: while the WS brings status and the last poll succeeded, REST
  // polling backs off to a 15 s heartbeat (a safety net against missed WS
  // notifications). Otherwise it runs at client.pollInterval. Следим по таймеру,
  // а не по событию закрытия: за прокси молчащий сокет числится открытым.
  useEffect(() => {
    const HEARTBEAT_MS = 15_000;
    const poller = createPoller(refresh, client.pollInterval);
    poller.start();
    if (disableWebSocket) return () => poller.stop();

    let calm = false;
    const watch = setInterval(() => {
      const state = store.getState();
      const live = ws.hasFreshStatus();
      const next = live && state.error === null;
      if (next !== calm) {
        calm = next;
        poller.setInterval(calm ? HEARTBEAT_MS : client.pollInterval);
      }
      // Связь держалась только на сокете — вместе с ним она и кончилась.
      if (!live && state.error !== null && state.isConnected) state.setConnection({ isConnected: false });
    }, 1000);
    return () => { clearInterval(watch); poller.stop(); };
  }, [refresh, client.pollInterval, store, ws, disableWebSocket]);

  // ─── WebSocket ───────────────────────────────────────

  useEffect(() => {
    if (disableWebSocket) return;

    if (commandsOverSocket) client.attachSocket(ws);

    // Listen for connection state
    const handleConnection = (data: any) => {
      wsdiag(`provider: connection event connected=${data.connected === true}`);
      store.getState().setConnection({ wsConnected: data.connected === true });

      // When WS connects, subscribe to printer objects — chamber, dryers and
      // generic fans under this printer's own spelling. A failed objects.list
      // must never block the base subscription.
      if (data.connected) {
        ws.listObjects()
          .then((names) => statusSubscription(names))
          .catch((e) => {
            wsdiag(`provider: objects.list FAIL ${e}`);
            return statusSubscription([]);
          })
          .then((objects) => ws.subscribeObjects(objects))
          .then(
            () => wsdiag('provider: subscribe ACK'),
            (e) => wsdiag(`provider: subscribe FAIL ${e}`),
          );
      }
    };

    // Listen for real-time status updates
    const handleStatusUpdate = (data: any) => {
      if (!data) return;
      // Merge partial update into current status
      const prev = store.getState().status;
      if (!prev) return;
      store.getState().applyStatus(mergeStatusUpdate(prev, data));
    };

    ws.on('connection', handleConnection);
    ws.on('status_update', handleStatusUpdate);

    ws.connect();

    return () => {
      client.attachSocket(null);
      store.getState().setConnection({ wsConnected: false });
      ws.off('connection', handleConnection);
      ws.off('status_update', handleStatusUpdate);
      ws.disconnect();
    };
  }, [client, ws, commandsOverSocket, disableWebSocket, store]);

  // ─── Context Value ───────────────────────────────────

  const value = useMemo<MoonrakerContextValue>(
    () => ({ client, ws, config, refresh, store }),
    [client, ws, config, refresh, store],
  );

  return (
    <MoonrakerContext.Provider value={value}>
      {children}
    </MoonrakerContext.Provider>
  );
}

// ─── Hooks ─────────────────────────────────────────────────

/**
 * Prior public API — now assembled from the stable context plus a full
 * store subscription. Because `applyStatus` reconciles and skips `set`
 * when the tick is unchanged, an unchanged poll causes NO re-render of
 * consumers of this hook.
 */
export function useMoonraker(): MoonrakerValue {
  const ctx = useContext(MoonrakerContext);
  if (!ctx) {
    throw new Error('useMoonraker must be used within <MoonrakerProvider>');
  }
  const state = useStore(ctx.store);
  return useMemo(
    () => ({
      client: ctx.client,
      ws: ctx.ws,
      config: ctx.config,
      refresh: ctx.refresh,
      status: state.status,
      isConnected: state.isConnected,
      wsConnected: state.wsConnected,
      error: state.error,
    }),
    [ctx, state],
  );
}

/**
 * Narrow store subscription — for the refactored hot hooks and any consumer
 * that only depends on a slice of printer state. Re-renders only when the
 * selected slice changes (structural sharing keeps slice identity stable
 * across unchanged ticks).
 *
 * zustand v5 removed the equality argument from `useStore`; the custom-
 * equality path routes through `useStoreWithEqualityFn` from
 * `zustand/traditional`.
 */
export function usePrinterSelector<T>(
  selector: (s: PrinterStoreState) => T,
  equalityFn?: (a: T, b: T) => boolean,
): T {
  const ctx = useContext(MoonrakerContext);
  if (!ctx) {
    throw new Error('usePrinterSelector must be used within <MoonrakerProvider>');
  }
  // `useStoreWithEqualityFn` defaults to `Object.is` when no equalityFn is
  // given — identical to plain `useStore(store, selector)` — so a single
  // unconditional call covers both paths without violating rules-of-hooks.
  return useStoreWithEqualityFn(ctx.store, selector, equalityFn);
}

// ─── Live Subscription ─────────────────────────────────────

/**
 * What the WebSocket subscribes to on a printer whose objects.list said
 * `objectNames` (`[]` when it did not answer): a fixed set, plus this
 * printer's own `heater_generic` objects and its generic fans.
 *
 * The fixed set keeps the CD400 chamber/dryer names as the no-list fallback,
 * and `genericFansToQuery` always adds the IDEX T1 part fan — a value that is
 * not subscribed refreshes only on the 15 s REST heartbeat.
 */
export function statusSubscription(objectNames: string[]): Record<string, string[] | null> {
  const own = [...discoverGenericHeaterObjects(objectNames), ...genericFansToQuery(objectNames)];
  return {
    ...fixedSubscription(),
    ...Object.fromEntries(own.map((name) => [name, null])),
  };
}

function fixedSubscription(): Record<string, string[] | null> {
  const fsSub: Record<string, null> = {};
  for (let i = 1; i <= 10; i++) {
    fsSub[`filament_switch_sensor FS${i}`] = null;
    fsSub[`filament_motion_sensor FS${i}`] = null;
  }
  return {
    print_stats: null,
    virtual_sdcard: null,
    display_status: null,
    gcode_move: null,
    // Where the head is while it moves; velocities would only add updates.
    motion_report: ['live_position'],
    toolhead: null,
    extruder: null,
    extruder1: null,
    heater_bed: null,
    // The CD400 chamber and dryers, kept only as the no-objects.list
    // fallback — this printer's real ones are added from discovery.
    'heater_generic Active_Chamber': null,
    'heater_generic Drying_Chamber_1': null,
    'heater_generic Drying_Chamber_2': null,
    'heater_generic Drying_Chamber_3': null,
    'heater_generic Drying_Chamber_4': null,
    'temperature_sensor bed_glass': null,
    save_variables: null,
    exclude_object: null,
    fan: null,
    ...fsSub,
  };
}

// ─── Status Merge Helper ───────────────────────────────────

export function mergeStatusUpdate(
  prev: PrinterStatus,
  update: Record<string, any>,
): PrinterStatus {
  const next = { ...prev };

  // print_stats — includes info.{total_layer,current_layer} when the slicer
  // emits SET_PRINT_STATS_INFO (PrusaSlicer 2.7+, SuperSlicer, OrcaSlicer).
  if (update.print_stats) {
    const ps = update.print_stats;
    next.printStats = {
      ...prev.printStats,
      ...(ps.state !== undefined && { state: ps.state }),
      ...(ps.filename !== undefined && { filename: ps.filename }),
      ...(ps.total_duration !== undefined && { totalDuration: ps.total_duration }),
      ...(ps.print_duration !== undefined && { printDuration: ps.print_duration }),
      ...(ps.filament_used !== undefined && { filamentUsed: ps.filament_used }),
      ...(ps.message !== undefined && { message: ps.message }),
      ...(ps.info !== undefined && {
        info: {
          totalLayer: ps.info.total_layer ?? prev.printStats.info?.totalLayer ?? null,
          currentLayer: ps.info.current_layer ?? prev.printStats.info?.currentLayer ?? null,
        },
      }),
    };
    next.elapsedSeconds = next.printStats.printDuration;
  }

  // virtual_sdcard
  if (update.virtual_sdcard) {
    const vsd = update.virtual_sdcard;
    next.virtualSdCard = {
      ...prev.virtualSdCard,
      ...(vsd.progress !== undefined && { progress: vsd.progress }),
      ...(vsd.is_active !== undefined && { isActive: vsd.is_active }),
      ...(vsd.file_position !== undefined && { filePosition: vsd.file_position }),
    };
  }

  // display_status — slicer-emitted M73 progress / M117 message.
  if (update.display_status) {
    const ds = update.display_status;
    next.displayStatus = {
      ...(prev.displayStatus ?? { progress: 0, message: '' }),
      ...(ds.progress !== undefined && { progress: ds.progress }),
      ...(ds.message !== undefined && { message: ds.message }),
    };
  }

  // gcode_move — including gcode_position, where the last accepted command
  // leads. The moving head itself is motion_report.live_position, below.
  if (update.gcode_move) {
    const gm = update.gcode_move;
    const prevGcodeMove = prev.gcodeMove ?? { speedFactor: 1, extrudeFactor: 1, speed: 0 };
    next.gcodeMove = {
      ...prevGcodeMove,
      ...(gm.speed_factor !== undefined && { speedFactor: gm.speed_factor }),
      ...(gm.extrude_factor !== undefined && { extrudeFactor: gm.extrude_factor }),
      ...(gm.speed !== undefined && { speed: gm.speed }),
      ...(Array.isArray(gm.gcode_position) && {
        gcodePosition: {
          x: gm.gcode_position[0] ?? prevGcodeMove.gcodePosition?.x ?? 0,
          y: gm.gcode_position[1] ?? prevGcodeMove.gcodePosition?.y ?? 0,
          z: gm.gcode_position[2] ?? prevGcodeMove.gcodePosition?.z ?? 0,
          e: gm.gcode_position[3] ?? prevGcodeMove.gcodePosition?.e ?? 0,
        },
      }),
      ...(Array.isArray(gm.position) && {
        position: {
          x: gm.position[0] ?? prevGcodeMove.position?.x ?? 0,
          y: gm.position[1] ?? prevGcodeMove.position?.y ?? 0,
          z: gm.position[2] ?? prevGcodeMove.position?.z ?? 0,
          e: gm.position[3] ?? prevGcodeMove.position?.e ?? 0,
        },
      }),
      // homing_origin — the babystep offset. Merged here as well as in the REST
      // parse: a panel that adjusts it must see the result of its own command
      // now, not on the next heartbeat.
      ...(Array.isArray(gm.homing_origin) && {
        homingOrigin: {
          x: gm.homing_origin[0] ?? prevGcodeMove.homingOrigin?.x ?? 0,
          y: gm.homing_origin[1] ?? prevGcodeMove.homingOrigin?.y ?? 0,
          z: gm.homing_origin[2] ?? prevGcodeMove.homingOrigin?.z ?? 0,
          e: gm.homing_origin[3] ?? prevGcodeMove.homingOrigin?.e ?? 0,
        },
      }),
    };
  }

  const motionReport = parseMotionReport(update.motion_report);
  if (motionReport) next.motionReport = motionReport;

  // Computed progress — slicer wins, vsd is fallback.
  next.progress = (next.displayStatus?.progress ?? 0) > 0
    ? next.displayStatus.progress
    : (next.virtualSdCard?.progress ?? 0);

  // Temperatures.
  //
  // Every block spreads `next.temperatures`, not `prev.temperatures`: Moonraker
  // batches all changed objects into ONE status_update, and temperatures change
  // on every tick, so spreading `prev` each time kept only the last block's
  // heater and silently reverted the others.
  if (update.extruder) {
    next.temperatures = {
      ...next.temperatures,
      extruder: mergeHeater(prev.temperatures.extruder, update.extruder),
    };
  }
  if (update.extruder1) {
    next.temperatures = {
      ...next.temperatures,
      extruder1: mergeHeater(prev.temperatures.extruder1, update.extruder1),
    };
  }
  if (update.heater_bed) {
    next.temperatures = {
      ...next.temperatures,
      heaterBed: mergeHeater(prev.temperatures.heaterBed, update.heater_bed),
    };
  }
  // Generic heaters (chamber, dryers) under this printer's own names. Merged
  // by name off the full list, then the slots are re-derived from it — a delta
  // that mentions only the chamber must not blank the dryer.
  const genericKeys = Object.keys(update).filter(isGenericHeaterKey);
  if (genericKeys.length > 0) {
    const byName = new Map(prev.temperatures.genericHeaters.map((h) => [h.name, h]));
    for (const key of genericKeys) {
      const val = update[key];
      if (!val || typeof val !== 'object') continue;
      const label = genericHeaterLabel(key);
      byName.set(key, {
        name: key,
        label,
        kind: classifyGenericHeater(label),
        ...mergeHeater(byName.get(key) ?? null, val),
      });
    }
    const genericHeaters = [...byName.values()];
    next.temperatures = {
      ...next.temperatures,
      genericHeaters,
      ...genericHeaterSlots(genericHeaters),
    };
  }
  // Dryers 3-4 have no slot in the picker; they stay on the CD400 names.
  if (update['heater_generic Drying_Chamber_3']) {
    next.temperatures = {
      ...next.temperatures,
      dryingChamber3: mergeHeater(prev.temperatures.dryingChamber3, update['heater_generic Drying_Chamber_3']),
    };
  }
  if (update['heater_generic Drying_Chamber_4']) {
    next.temperatures = {
      ...next.temperatures,
      dryingChamber4: mergeHeater(prev.temperatures.dryingChamber4, update['heater_generic Drying_Chamber_4']),
    };
  }
  if (update['temperature_sensor bed_glass']) {
    next.temperatures = {
      ...next.temperatures,
      bedGlass: mergeHeater(prev.temperatures.bedGlass, update['temperature_sensor bed_glass']),
    };
  }

  // Part cooling fan
  if (update.fan) {
    const f = update.fan;
    const prevFan = prev.fan ?? { speed: 0, rpm: null };
    next.fan = {
      speed: f.speed !== undefined ? Number(f.speed) : prevFan.speed,
      rpm: f.rpm !== undefined
        ? (f.rpm === null ? null : Number(f.rpm))
        : prevFan.rpm,
    };
  }

  // Generic fans, merged by name like the generic heaters. The IDEX second
  // head's part fan is one: while T1 prints M106 drives it instead of `fan`,
  // and once the socket is up these deltas are its live value.
  const fanKeys = Object.keys(update).filter(isGenericFanKey);
  if (fanKeys.length > 0) {
    const byName = new Map((prev.genericFans ?? []).map((f) => [f.name, f]));
    let fansTouched = false;
    for (const key of fanKeys) {
      const val = update[key];
      if (!val || typeof val !== 'object') continue;
      const merged = mergeGenericFan(key, byName.get(key), val);
      if (!merged) continue;
      byName.set(key, merged);
      fansTouched = true;
    }
    if (fansTouched) next.genericFans = [...byName.values()];
  }

  // Toolhead. homed_axes must be merged here too, not just parsed on the REST
  // poll: while the WS is live that poll backs off to a 15 s heartbeat, so
  // homing left every homed-gated control (presets, "go to coordinates") stuck
  // disabled long after the machine had physically parked. The same goes for
  // `extruder`, the active tool: a panel showing the active head's part fan
  // read the previous head for up to 15 s after a tool change.
  if (update.toolhead) {
    const th = update.toolhead;
    const extruder =
      typeof th.extruder === 'string' && th.extruder !== '' ? th.extruder : undefined;
    if (th.position || th.homed_axes !== undefined || extruder !== undefined) {
      next.toolhead = {
        ...prev.toolhead,
        ...(th.position && {
          position: {
            x: th.position[0] ?? prev.toolhead.position.x,
            y: th.position[1] ?? prev.toolhead.position.y,
            z: th.position[2] ?? prev.toolhead.position.z,
            e: th.position[3] ?? prev.toolhead.position.e,
          },
        }),
        ...(th.homed_axes !== undefined && {
          homed: ['x', 'y', 'z'].map((a) => String(th.homed_axes).includes(a)),
        }),
        ...(extruder !== undefined && { activeExtruder: extruder }),
      };
    }
  }

  // Filament sensors — update existing by name, append new ones (immutable)
  let sensorsTouched = false;
  const nextSensors = prev.filamentSensors.map((s) => {
    const raw = update[`filament_switch_sensor ${s.name}`] ?? update[`filament_motion_sensor ${s.name}`];
    if (!raw) return s;
    sensorsTouched = true;
    return {
      name: s.name,
      enabled: raw.enabled ?? s.enabled,
      filamentDetected: raw.filament_detected ?? raw.filament_present ?? s.filamentDetected,
    };
  });
  const known = new Set(prev.filamentSensors.map((s) => s.name));
  for (let i = 1; i <= 10; i++) {
    const name = `FS${i}`;
    if (known.has(name)) continue;
    const raw = update[`filament_switch_sensor ${name}`] ?? update[`filament_motion_sensor ${name}`];
    if (raw) {
      sensorsTouched = true;
      nextSensors.push({
        name,
        enabled: raw.enabled ?? true,
        filamentDetected: raw.filament_detected ?? raw.filament_present ?? false,
      });
    }
  }
  if (sensorsTouched) next.filamentSensors = nextSensors;

  // save_variables — merge partial variables map (immutable)
  if (update.save_variables?.variables) {
    next.saveVariables = {...prev.saveVariables, ...update.save_variables.variables};
  }

  // Recompute ETA
  const progress = next.progress;
  const elapsed = next.elapsedSeconds;
  const etaSeconds = progress > 0
    ? Math.max(0, Math.round(elapsed * (1 / progress - 1)))
    : null;
  next.eta = etaSeconds !== null ? new Date(Date.now() + etaSeconds * 1000) : null;

  return next;
}

function mergeHeater(
  prev: { temperature: number; target: number; power: number } | null,
  update: any,
) {
  if (!prev) {
    return {
      temperature: update.temperature ?? 0,
      target: update.target ?? 0,
      power: update.power ?? 0,
    };
  }
  return {
    temperature: update.temperature ?? prev.temperature,
    target: update.target ?? prev.target,
    power: update.power ?? prev.power,
  };
}
