/**
 * MoonrakerWebSocket — real-time JSON-RPC 2.0 WebSocket client for Moonraker.
 *
 * Moonraker uses a JSON-RPC over WebSocket protocol:
 * - Client subscribes to printer objects → receives status updates
 * - Client can call any Moonraker API method via JSON-RPC
 * - Server pushes events: gcode responses, klippy state changes, etc.
 */
import type { MoonrakerEventType } from './types';
import {
  apiKeyHeader,
  bearerHeader,
  type ApiKeyProvider,
  type AuthTokenProvider,
} from '../utils/auth';

// ─── Types ─────────────────────────────────────────────────

type EventCallback = (data: any) => void;

interface JsonRpcRequest {
  jsonrpc: '2.0';
  method: string;
  params?: Record<string, any>;
  id: number;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id?: number;
  result?: any;
  error?: { code: number; message: string };
  method?: string;
  params?: any[];
}

/** `not-sent` — кадр точно не ушёл, повтор безопасен; остальное — исход неизвестен. */
export type MoonrakerRpcErrorKind = 'rejected' | 'timeout' | 'closed' | 'not-sent';

export class MoonrakerRpcError extends Error {
  constructor(
    message: string,
    readonly kind: MoonrakerRpcErrorKind,
    readonly code?: number,
  ) {
    super(message);
    this.name = 'MoonrakerRpcError';
  }
}

interface PendingRequest {
  resolve: (value: any) => void;
  reject: (reason: any) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface MoonrakerWsConfig {
  /** WebSocket URL, e.g. "ws://192.168.1.2:7200/websocket" (ProControl proxy) */
  url: string;
  /** Auto-reconnect on disconnect. Default: true */
  autoReconnect?: boolean;
  /** Reconnect delay in ms. Default: 2000 */
  reconnectDelay?: number;
  /** Max reconnect attempts. Default: Infinity */
  maxReconnects?: number;
  /** RPC call timeout in ms. Default: 10000 */
  rpcTimeout?: number;
  /**
   * Resolves the current bearer token, sent as an `Authorization: Bearer`
   * header on the WebSocket upgrade so the ProControl proxy authorizes the
   * connection. Read fresh on every (re)connect so a refreshed token is used
   * automatically. React Native's WebSocket supports per-connection headers;
   * on platforms that don't (browsers), the header is silently ignored.
   */
  getAuthToken?: AuthTokenProvider;
  /**
   * Resolves the current `X-Api-Key` for a Moonraker with `[authorization]`
   * enabled, sent as a header on the WebSocket upgrade. Read fresh on every
   * (re)connect, like the bearer.
   *
   * A third-party Klipper needs this and has no ProControl proxy in front of
   * it; a Protype printer is the other way round. Both are sent when both are
   * configured — they authorize against different things.
   */
  getApiKey?: ApiKeyProvider;
}

/**
 * The WebSocket constructor as React Native actually exposes it — with the
 * third `{ headers }` argument the DOM lib does not declare. See `connect()`
 * for why this is a cast rather than a suppression comment.
 */
type WebSocketWithHeaders = new (
  url: string,
  protocols: string | string[] | undefined,
  options: {headers: Record<string, string>},
) => WebSocket;

/** Maximum reconnect backoff (ms). */
const MAX_RECONNECT_DELAY_MS = 30000;

/**
 * Exponential reconnect backoff capped at {@link MAX_RECONNECT_DELAY_MS}.
 * Pure (no jitter) so it is deterministically unit-testable; the caller adds
 * jitter. Replaces the old `delay * min(count+1, 5)` curve that capped at ~10s
 * and hammered an offline printer forever (C1).
 */
export function computeReconnectDelay(
  attempt: number,
  baseDelay: number,
): number {
  return Math.min(baseDelay * Math.pow(2, attempt), MAX_RECONNECT_DELAY_MS);
}

// ─── Diagnostics (gated) ───────────────────────────────────

/**
 * Без `notify_status_update` дольше этого при ЖИВОМ сокете подписка считается
 * потерянной и отправляется заново.
 *
 * Moonraker хранит подписки клиентов в `KlippyConnection.subscriptions` и
 * обнуляет словарь, когда теряет свой сокет к Klipper (перезапуск Klipper,
 * зависшие webhooks). Сокет клиента при этом остаётся открытым и продолжает
 * получать `notify_proc_stat_update` раз в секунду — статусов не приносит
 * никогда. Штатный сигнал подписаться заново — `notify_klippy_ready` (по нему
 * это делают Fluidd и Mainsail); тишина — страховка на случай, когда подписка
 * пропала без него.
 */
export const STALE_SUBSCRIPTION_MS = 90_000;

/** Как часто сторож смотрит на отметку последнего статуса. */
const HEALTH_CHECK_MS = 15_000;

/**
 * Здоровье подписки на одном соединении: когда последний раз приходил статус.
 * Время передаётся снаружи, чтобы правило проверялось без часов.
 */
export class SubscriptionHealth {
  private lastStatus: number;

  constructor(now: number) {
    this.lastStatus = now;
  }

  statusSeen(now: number): void {
    this.lastStatus = now;
  }

  /** Переподписке надо дать время принести статус, иначе следующая проверка
   * повторила бы её сразу же. */
  resubscribed(now: number): void {
    this.lastStatus = now;
  }

  needsResubscribe(now: number): boolean {
    return now - this.lastStatus > STALE_SUBSCRIPTION_MS;
  }

  silentFor(now: number): number {
    return Math.max(0, now - this.lastStatus);
  }
}

/**
 * WS lifecycle tracing, OFF unless `globalThis.__WSDIAG__ === true`. Routed
 * through console.warn so the kiosk shell's console→shell.log bridge captures
 * it (WebKitGTK doesn't surface console otherwise). Temporary: used to root-
 * cause the kiosk "connected but silent WS" latency; strip once resolved.
 */
export function wsdiag(msg: string): void {
  try {
    if (typeof globalThis !== 'undefined' && (globalThis as any).__WSDIAG__ === true) {
      // eslint-disable-next-line no-console
      console.warn(`[WSDIAG] ${msg}`);
    }
  } catch { /* logging must never break the socket */ }
}

// ─── Client ────────────────────────────────────────────────

export class MoonrakerWebSocket {
  private ws: WebSocket | null = null;
  private config: Required<MoonrakerWsConfig>;
  private requestId = 0;
  private pending = new Map<number, PendingRequest>();
  private listeners = new Map<string, Set<EventCallback>>();
  private reconnectCount = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private _isConnected = false;
  private lastFrameAt: number | null = null;
  private lastStatusAt: number | null = null;
  private subscribedObjects: Record<string, string[] | null> = {};
  private statusUpdateCount = 0; // WSDIAG: pushes actually received
  private health = new SubscriptionHealth(0);
  private healthTimer: ReturnType<typeof setInterval> | null = null;

  constructor(config: MoonrakerWsConfig) {
    this.config = {
      autoReconnect: true,
      reconnectDelay: 2000,
      maxReconnects: Infinity,
      rpcTimeout: 10000,
      getAuthToken: () => undefined,
      getApiKey: () => undefined,
      ...config,
    };
  }

  get isConnected(): boolean {
    return this._isConnected;
  }

  /**
   * Сокет открыт и кадр был недавно. Moonraker сам шлёт notify_proc_stat_update
   * раз в секунду, поэтому тишина — это обрыв: у обесточенной платы сокет за
   * прокси ещё долго числится открытым.
   */
  isLive(maxSilenceMs = 10_000): boolean {
    return this._isConnected && this.ws?.readyState === WebSocket.OPEN &&
      this.lastFrameAt !== null && Date.now() - this.lastFrameAt <= maxSilenceMs;
  }

  /**
   * Недавно приходил статус от самого Klipper. Это строже, чем {@link isLive}:
   * notify_proc_stat_update шлёт Moonraker, и при зависшем Klipper эти кадры идут
   * как ни в чём не бывало — доказательством живого принтера они не служат.
   */
  hasFreshStatus(maxSilenceMs = 10_000): boolean {
    return this.isLive(maxSilenceMs) && this.lastStatusAt !== null &&
      Date.now() - this.lastStatusAt <= maxSilenceMs;
  }

  // ─── Connection Lifecycle ──────────────────────────────

  connect(): void {
    if (this.ws) this.disconnect();

    wsdiag(`connect() -> ${this.config.url}`);
    try {
      // Read both fresh on every (re)connect: the token may have been
      // refreshed and the key corrected since the last connection. React
      // Native's WebSocket accepts a headers option as the 3rd arg; the
      // ProControl proxy requires the Bearer header on the upgrade request for
      // remote (VPN) clients, a third-party Moonraker with [authorization]
      // requires X-Api-Key instead.
      const headers = {
        ...bearerHeader(this.config.getAuthToken()),
        ...apiKeyHeader(this.config.getApiKey?.()),
      };
      // React Native's WebSocket takes a 3rd `{ headers }` options arg that the
      // DOM lib's constructor type doesn't model. A `@ts-expect-error` cannot
      // express this: it is required under the DOM lib (this package's own
      // tsconfig) and *unused* under React Native's types (the consuming app's),
      // so whichever we pick, one of the two typechecks fails. Casting the
      // constructor satisfies both.
      this.ws =
        Object.keys(headers).length > 0
          ? new (WebSocket as unknown as WebSocketWithHeaders)(
              this.config.url,
              undefined,
              {headers},
            )
          : new WebSocket(this.config.url);
    } catch (e) {
      wsdiag(`WebSocket ctor threw: ${e}`);
      this.scheduleReconnect();
      return;
    }

    this.lastFrameAt = null;
    this.lastStatusAt = null;
    this.ws.onopen = () => {
      this._isConnected = true;
      this.reconnectCount = 0;
      this.statusUpdateCount = 0;
      wsdiag('OPEN');
      this.emit('connection', { connected: true });

      // Re-subscribe if we had previous subscriptions.
      this.health = new SubscriptionHealth(Date.now());
      this.startHealthWatch();
      this.resubscribe('socket open');
    };

    // Parameter type left to inference: the DOM lib hands this handler a
    // `CloseEvent`, React Native a `WebSocketCloseEvent`, and naming either one
    // breaks the other's typecheck. Every field read below is optional-guarded.
    this.ws.onclose = ev => {
      // Read through a widened shape: `wasClean` exists on the DOM's
      // CloseEvent but not on React Native's WebSocketCloseEvent, and this is
      // a diagnostic line — an absent field should print `undefined`, not fail
      // one of the two typechecks.
      const closed = ev as {code?: number; reason?: string; wasClean?: boolean} | undefined;
      wsdiag(`CLOSE code=${closed?.code} reason=${closed?.reason || '-'} clean=${closed?.wasClean} statusUpdates=${this.statusUpdateCount}`);
      this._isConnected = false;
      this.stopHealthWatch();
      this.rejectAllPending('WebSocket closed');
      this.emit('connection', { connected: false });
      this.scheduleReconnect();
    };

    this.ws.onerror = () => {
      wsdiag('ERROR (onclose follows)');
      // onclose will fire after onerror
    };

    this.ws.onmessage = (event) => {
      this.lastFrameAt = Date.now();
      try {
        const msg: JsonRpcResponse = JSON.parse(event.data as string);
        this.handleMessage(msg);
      } catch {
        // ignore malformed messages
      }
    };
  }

  disconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onclose = null;
      this.ws.onerror = null;
      this.ws.onmessage = null;
      this.ws.close();
      this.ws = null;
    }
    this._isConnected = false;
    this.stopHealthWatch();
    this.rejectAllPending('Disconnected');
  }

  /**
   * Отправить подписку заново — теми же объектами, что были у соединения.
   *
   * Реджект не выпускаем наружу: он становится глобальным
   * unhandledrejection, а bootstrap-обработчик шелла превращает такой в
   * фатальную ошибку во весь экран (см. историю App.tsx).
   */
  private resubscribe(reason: string): void {
    if (Object.keys(this.subscribedObjects).length === 0) return;
    wsdiag(`resubscribe (${reason})`);
    this.health.resubscribed(Date.now());
    this.subscribeObjects(this.subscribedObjects).catch(() => {});
  }

  /**
   * Сторож тишины: сокет жив, а статусов нет — значит Moonraker обнулил
   * подписку и `notify_klippy_ready` до нас не дошёл. Подписываемся заново.
   */
  private startHealthWatch(): void {
    this.stopHealthWatch();
    this.healthTimer = setInterval(() => {
      if (!this._isConnected) return;
      const now = Date.now();
      if (!this.health.needsResubscribe(now)) return;
      wsdiag(`no status for ${Math.round(this.health.silentFor(now) / 1000)}s — resubscribing`);
      this.resubscribe('status silence');
    }, HEALTH_CHECK_MS);
  }

  private stopHealthWatch(): void {
    if (this.healthTimer) {
      clearInterval(this.healthTimer);
      this.healthTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (!this.config.autoReconnect) return;
    if (this.reconnectCount >= this.config.maxReconnects) return;
    // Don't stack timers: if a reconnect is already pending, leave it.
    if (this.reconnectTimer) return;

    // Exponential backoff capped at 30s + up to 30% jitter, so a permanently
    // offline printer (and many open printer screens at once) backs off
    // gracefully instead of reopening a socket every 10s forever.
    const base = computeReconnectDelay(
      this.reconnectCount,
      this.config.reconnectDelay,
    );
    const delay = base + base * 0.3 * Math.random();
    wsdiag(`reconnect in ${Math.round(delay)}ms (attempt ${this.reconnectCount})`);

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.reconnectCount++;
      this.connect();
    }, delay);
  }

  // ─── JSON-RPC Calls ────────────────────────────────────

  /** Call any Moonraker JSON-RPC method */
  call<T = any>(
    method: string,
    params?: Record<string, any>,
    {timeoutMs = this.config.rpcTimeout}: {timeoutMs?: number} = {},
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        return reject(new MoonrakerRpcError('WebSocket not connected', 'not-sent'));
      }

      const id = ++this.requestId;
      const request: JsonRpcRequest = {
        jsonrpc: '2.0',
        method,
        id,
        ...(params ? { params } : {}),
      };

      let frame: string;
      try {
        frame = JSON.stringify(request);
      } catch (err) {
        return reject(new MoonrakerRpcError(err instanceof Error ? err.message : String(err), 'not-sent'));
      }

      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new MoonrakerRpcError(`RPC timeout: ${method}`, 'timeout'));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(frame);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        // Только InvalidStateError гарантирует отказ до записи кадра.
        const kind = (err as Error)?.name === 'InvalidStateError' ? 'not-sent' : 'closed';
        reject(new MoonrakerRpcError(err instanceof Error ? err.message : String(err), kind));
      }
    });
  }

  // ─── Object Subscriptions ──────────────────────────────

  /**
   * Subscribe to Moonraker printer object updates.
   *
   * @param objects - Map of object names to field arrays.
   *   Use null to subscribe to all fields.
   *   Example: { "extruder": null, "heater_bed": ["temperature", "target"] }
   */
  async subscribeObjects(
    objects: Record<string, string[] | null>,
  ): Promise<any> {
    this.subscribedObjects = { ...this.subscribedObjects, ...objects };
    // Новая подписка у Moonraker заменяет прежнюю целиком, поэтому шлём весь набор:
    // иначе датчики филамента оставляли панель без остального статуса.
    return this.call('printer.objects.subscribe', { objects: this.subscribedObjects });
  }

  /**
   * Query printer objects without subscribing.
   */
  async queryObjects(
    objects: Record<string, string[] | null>,
  ): Promise<any> {
    return this.call('printer.objects.query', { objects });
  }

  /**
   * Every printer object this Klipper config defines.
   *
   * The names of chambers, dryers and sensors are chosen by the printer's own
   * config, so this is the only way to reach the ones a vendor spells its own
   * way. Returns `[]` rather than throwing, so a printer that never answers
   * still gets the hardcoded base subscription.
   */
  async listObjects(): Promise<string[]> {
    const res: any = await this.call('printer.objects.list');
    return Array.isArray(res?.objects) ? res.objects : [];
  }

  // ─── Events ────────────────────────────────────────────

  on(
    event: MoonrakerEventType | 'connection' | 'status_update' | 'gcode_response' | 'gcode_error',
    callback: EventCallback,
  ): void {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set());
    }
    this.listeners.get(event)!.add(callback);
  }

  off(event: string, callback: EventCallback): void {
    this.listeners.get(event)?.delete(callback);
  }

  /**
   * Report a command WE sent that the printer refused.
   *
   * Deliberately narrow rather than a public `emit`: this is the one kind of
   * event the SDK raises locally, and nothing else should be able to forge
   * Moonraker traffic through this class.
   *
   * It exists because a rejection is not always broadcast. Klipper puts
   * «!! …» on `notify_gcode_response` when it refuses a command it accepted
   * for execution — but a Klippy shutdown, a not-ready printer or a Moonraker
   * level rejection never reaches that stream at all. Those failures come back
   * only as the send call's own error, so without this channel the UI has
   * nothing to show and the button looks dead.
   */
  notifyLocalGcodeError(text: string): void {
    this.emit('gcode_error', text);
  }

  private emit(event: string, data: any): void {
    this.listeners.get(event)?.forEach((cb) => {
      try { cb(data); } catch { /* ignore listener errors */ }
    });
  }

  // ─── Message Handling ──────────────────────────────────

  private handleMessage(msg: JsonRpcResponse): void {
    // RPC response (has id)
    if (msg.id !== undefined) {
      const pending = this.pending.get(msg.id);
      if (pending) {
        clearTimeout(pending.timer);
        this.pending.delete(msg.id);
        if (msg.error) {
          pending.reject(new MoonrakerRpcError(msg.error.message, 'rejected', msg.error.code));
        } else {
          pending.resolve(msg.result);
        }
      }
      return;
    }

    // Server-pushed event (has method)
    if (msg.method) {
      const eventName = msg.method as MoonrakerEventType;
      const params = msg.params;

      this.emit(eventName, params);

      // Special handling for status updates — emit parsed data
      if (eventName === 'notify_status_update' && Array.isArray(params)) {
        this.lastStatusAt = Date.now();
        this.health.statusSeen(this.lastStatusAt);
        this.statusUpdateCount++;
        if (this.statusUpdateCount === 1 || this.statusUpdateCount % 25 === 0) {
          wsdiag(`status_update #${this.statusUpdateCount}`);
        }
        this.emit('status_update', params[0]);
      }
      // Moonraker sends console output as notify_gcode_response with params
      // [text]. Consumers (useGcode's console, PID capture) subscribe to the
      // friendly 'gcode_response' event with the string payload — alias it
      // here, mirroring status_update. Without this the live G-code response
      // stream is dead app-wide (empty console, PID auto-capture never fires).
      if (eventName === 'notify_gcode_response' && Array.isArray(params)) {
        this.emit('gcode_response', params[0]);
      }
      // Moonraker только что пересоздал своё соединение с Klipper, а значит
      // обнулил подписки всех клиентов, не закрывая их сокетов. Наша в том
      // числе: без этого сокет живёт, а статусы не приходят больше никогда.
      if (eventName === 'notify_klippy_ready') {
        this.resubscribe('klippy ready');
      }
    }
  }

  private rejectAllPending(reason: string): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new MoonrakerRpcError(reason, 'closed'));
      this.pending.delete(id);
    }
  }
}

/** Helper to derive WebSocket URL from HTTP base URL */
export function wsUrlFromHttp(httpUrl: string): string {
  const url = new URL(httpUrl);
  const wsProto = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${wsProto}//${url.host}/websocket`;
}
