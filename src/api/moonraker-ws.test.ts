import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  MoonrakerWebSocket,
  STALE_SUBSCRIPTION_MS,
  SubscriptionHealth,
} from './moonraker-ws';

class FakeWebSocket {
  static OPEN = 1;
  readyState = 3; // CLOSED — call() внутри subscribeObjects мгновенно реджектит
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((e: unknown) => void) | null = null;
  close() {}
  send() {}
}

test('reconnect with stale subscriptions does not emit unhandledrejection', async () => {
  vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);
  const unhandled = vi.fn();
  process.on('unhandledRejection', unhandled);

  const ws = new MoonrakerWebSocket({ url: 'ws://x/websocket', autoReconnect: false });
  await ws.subscribeObjects({ extruder: null }).catch(() => {}); // seed subscribedObjects
  ws.connect();
  // Симулируем открытие сокета: onopen дёргает ресабскрайб, который реджектит,
  // т.к. readyState !== OPEN.
  (ws as any).ws.onopen();
  await new Promise((r) => setTimeout(r, 20));

  process.off('unhandledRejection', unhandled);
  vi.unstubAllGlobals();
  expect(unhandled).not.toHaveBeenCalled(); // сегодня: FAIL
});

test('notify_gcode_response is aliased to gcode_response with the string payload', () => {
  const ws = new MoonrakerWebSocket({ url: 'ws://x/websocket', autoReconnect: false });
  const handler = vi.fn();
  ws.on('gcode_response', handler);
  // Moonraker frame: params is [text]. Consumers listen for 'gcode_response'.
  (ws as any).handleMessage({
    jsonrpc: '2.0',
    method: 'notify_gcode_response',
    params: ['// echo: probe ok'],
  });
  expect(handler).toHaveBeenCalledWith('// echo: probe ok');
});

test('a locally-raised command failure reaches gcode_error subscribers', () => {
  // Klippy-shutdown / printer-not-ready rejections come back as an HTTP error
  // from the send call and are NEVER broadcast as notify_gcode_response, so
  // subscribers to that stream see nothing. This is the channel that carries
  // them, keeping one place for the UI to listen for "the command failed".
  const ws = new MoonrakerWebSocket({ url: 'ws://x/websocket', autoReconnect: false });
  const handler = vi.fn();
  ws.on('gcode_error', handler);

  ws.notifyLocalGcodeError('Klippy has shutdown');

  expect(handler).toHaveBeenCalledWith('Klippy has shutdown');
});

test('gcode_error subscribers are not woken by ordinary broadcasts', () => {
  const ws = new MoonrakerWebSocket({ url: 'ws://x/websocket', autoReconnect: false });
  const handler = vi.fn();
  ws.on('gcode_error', handler);
  (ws as any).handleMessage({
    jsonrpc: '2.0',
    method: 'notify_gcode_response',
    params: ['!! Must home axis first'],
  });
  expect(handler).not.toHaveBeenCalled();
});

// ─── Переподписка после переподключения Moonraker к Klipper ───────────────
//
// Moonraker (`klippy_connection.py`, `_on_connection_closed`) при потере
// СВОЕГО сокета к Klipper обнуляет `subscriptions` всех websocket-клиентов, не
// закрывая их соединений. Сокет клиента остаётся живым и продолжает получать
// `notify_proc_stat_update` раз в секунду, а статусов не приносит никогда.
// Клиент обязан подписаться заново по `notify_klippy_ready` — так делают
// Fluidd и Mainsail. 2026-09-08 на Fab 2 так ослепли и ядро, и вебвью киоска:
// сессия жила сутки, отдавая только proc-stat, а приложение скатилось на
// 15-секундный REST-подстраховщик вместо ~4 обновлений в секунду.

/** Сокет, который можно открыть и у которого видно отправленные кадры. */
class OpenFakeSocket {
  static OPEN = 1;
  readyState = 1;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onclose: ((e?: unknown) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((e: {data: string}) => void) | null = null;
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
  }
}

/** Подписанный клиент на открытом сокете — исходная точка всех тестов ниже. */
function subscribedClient(objects: Record<string, string[] | null> = {extruder: null}) {
  vi.stubGlobal('WebSocket', OpenFakeSocket as unknown as typeof WebSocket);
  const ws = new MoonrakerWebSocket({url: 'ws://x/websocket', autoReconnect: false});
  ws.connect();
  const sock = (ws as any).ws as OpenFakeSocket;
  sock.onopen!();
  // Реджект RPC-ответа никого не интересует: проверяем отправленные кадры.
  void ws.subscribeObjects(objects).catch(() => {});
  return {ws, sock};
}

/** Объекты каждого отправленного `printer.objects.subscribe`. */
function subscribeFrames(sock: OpenFakeSocket): unknown[] {
  return sock.sent
    .map((s) => JSON.parse(s))
    .filter((m) => m.method === 'printer.objects.subscribe')
    .map((m) => m.params.objects);
}

/** Кадр Moonraker так, как его отдаёт сокет. */
function deliver(sock: OpenFakeSocket, msg: Record<string, unknown>) {
  sock.onmessage!({data: JSON.stringify(msg)});
}

describe('переподписка после перезапуска Klipper', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test('notify_klippy_ready отправляет подписку заново, с теми же объектами', () => {
    const {sock} = subscribedClient({extruder: null, print_stats: null});
    expect(subscribeFrames(sock)).toHaveLength(1);

    deliver(sock, {jsonrpc: '2.0', method: 'notify_klippy_ready'});

    expect(subscribeFrames(sock)).toEqual([
      {extruder: null, print_stats: null},
      {extruder: null, print_stats: null},
    ]);
  });

  test('без подписок notify_klippy_ready не шлёт пустую подписку', () => {
    vi.stubGlobal('WebSocket', OpenFakeSocket as unknown as typeof WebSocket);
    const ws = new MoonrakerWebSocket({url: 'ws://x/websocket', autoReconnect: false});
    ws.connect();
    const sock = (ws as any).ws as OpenFakeSocket;
    sock.onopen!();

    deliver(sock, {jsonrpc: '2.0', method: 'notify_klippy_ready'});

    expect(subscribeFrames(sock)).toHaveLength(0);
  });

  test('молчание статусов при живом сокете лечится переподпиской', () => {
    vi.useFakeTimers();
    const {sock} = subscribedClient();

    // Ровно то, что видели на принтере: proc-stat идёт, статусов нет.
    for (let i = 0; i < 120; i++) {
      vi.advanceTimersByTime(1000);
      deliver(sock, {jsonrpc: '2.0', method: 'notify_proc_stat_update', params: [{}]});
    }

    expect(subscribeFrames(sock).length).toBeGreaterThan(1);
  });

  test('пока статусы идут, подписка не переотправляется', () => {
    vi.useFakeTimers();
    const {sock} = subscribedClient();

    for (let i = 0; i < 120; i++) {
      vi.advanceTimersByTime(1000);
      deliver(sock, {
        jsonrpc: '2.0',
        method: 'notify_status_update',
        params: [{extruder: {temperature: 200}}, 1000 + i],
      });
    }

    expect(subscribeFrames(sock)).toHaveLength(1);
  });

  test('закрытый сокет сторож не трогает: переподключением занимается reconnect', () => {
    vi.useFakeTimers();
    const {ws, sock} = subscribedClient();
    ws.disconnect();
    const before = subscribeFrames(sock).length;

    vi.advanceTimersByTime(300_000);

    expect(subscribeFrames(sock)).toHaveLength(before);
  });
});

describe('SubscriptionHealth', () => {
  test('свежая подписка переотправки не требует', () => {
    const h = new SubscriptionHealth(0);
    expect(h.needsResubscribe(STALE_SUBSCRIPTION_MS)).toBe(false);
  });

  test('тишина дольше порога требует переотправки', () => {
    const h = new SubscriptionHealth(0);
    expect(h.needsResubscribe(STALE_SUBSCRIPTION_MS + 1)).toBe(true);
  });

  test('пришедший статус сдвигает отметку', () => {
    const h = new SubscriptionHealth(0);
    h.statusSeen(60_000);
    expect(h.needsResubscribe(60_000 + STALE_SUBSCRIPTION_MS)).toBe(false);
    expect(h.needsResubscribe(60_000 + STALE_SUBSCRIPTION_MS + 1)).toBe(true);
  });

  test('переподписке дают время принести статус, иначе следующая проверка повторит её сразу', () => {
    const h = new SubscriptionHealth(0);
    h.resubscribed(100_000);
    expect(h.needsResubscribe(100_000 + 1)).toBe(false);
    expect(h.silentFor(100_000 + 5_000)).toBe(5_000);
  });
});
