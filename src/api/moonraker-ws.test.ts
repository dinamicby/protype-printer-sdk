import { MoonrakerClient } from './moonraker-client';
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

describe('команды через WebSocket', () => {
  function setup() {
    vi.useFakeTimers();
    const {ws, sock} = subscribedClient();
    const client = new MoonrakerClient({baseUrl: 'http://x', mode: 'local', timeout: 1234});
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"result":"ok"}')));
    client.attachSocket(ws);
    // Живой сокет — тот, что приносит кадры, а не просто открытый.
    deliver(sock, {method: 'notify_proc_stat_update'});
    const last = () => JSON.parse(sock.sent[sock.sent.length - 1]);
    return {client, ws, sock, last};
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test('шесть команд не занимают HTTP и не задерживают аварийную остановку', async () => {
    const {client, sock, last, ws} = setup();
    const pending = Array.from({length: 6}, () => client.sendGcode('G28'));
    expect(sock.sent.slice(1).map(s => JSON.parse(s))).toEqual(Array(6).fill(
      expect.objectContaining({method: 'printer.gcode.script', params: {script: 'G28'}})));
    const stop = client.emergencyStop();
    expect(last().method).toBe('printer.emergency_stop');
    deliver(sock, {id: last().id, result: 'ok'});
    expect((await stop).success).toBe(true);
    ws.disconnect();
    for (const result of await Promise.all(pending)) expect(result.kind).toBe('transport');
    expect(fetch).not.toHaveBeenCalled();
  });

  test.each([[400, 'Must home', 400], [-32601, 'blocked by RBAC: printer:console', 403]] as const)(
    'отказ %i сохраняет сообщение и не дублирует команду', async (code, message, status) => {
      const {client, sock, last} = setup();
      const pending = client.sendGcode('G28');
      deliver(sock, {id: last().id, error: {code, message}});
      expect(await pending).toEqual({success: false, kind: 'rejected', error: `HTTP ${status}: ${message}`});
      expect(fetch).not.toHaveBeenCalled();
    });

  test('сокет закрылся перед отправкой — HTTP для скрипта и перезапуска', async () => {
    const {client, sock} = setup();
    sock.readyState = 3;
    expect((await client.sendGcode('G28')).success).toBe(true);
    expect((await client.firmwareRestart()).success).toBe(true);
    expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([
      'http://x/printer/gcode/script', 'http://x/printer/firmware_restart',
    ]);
  });

  test('открытый, но замолчавший сокет: команда и остановка сразу идут по HTTP', async () => {
    const {client, sock} = setup();
    const before = sock.sent.length;
    await vi.advanceTimersByTimeAsync(10_001);
    expect((await client.sendGcode('G28')).success).toBe(true);
    expect((await client.emergencyStop()).success).toBe(true);
    expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([
      'http://x/printer/gcode/script', 'http://x/printer/emergency_stop',
    ]);
    expect(sock.sent.length).toBe(before);
  });

  // Мастера калибровки узнают потерянный ответ по этим словам (LOST_REPLY в панели).
  test('обрыв и срок называются как у HTTP, а не словами сокета', async () => {
    const {client, ws} = setup();
    const late = client.sendGcode('SAVE_CONFIG', {timeoutMs: 100});
    await vi.advanceTimersByTimeAsync(100);
    expect((await late).error).toBe('Request timed out after 100ms');
    const cut = client.sendGcode('SAVE_CONFIG');
    ws.disconnect();
    expect((await cut).error).toMatch(/^Network error: /);
  });

  test('ошибка с неизвестным исходом отправки не разрешает повтор', async () => {
    const {client, sock} = setup();
    sock.send = (frame) => {
      sock.sent.push(frame);
      throw new Error('write failed');
    };
    expect(await client.sendGcode('G28')).toMatchObject({success: false, kind: 'transport'});
    expect(fetch).not.toHaveBeenCalled();
  });

  test('срок RPC для G-code — два часа без повтора', async () => {
    const {client} = setup();
    const done = vi.fn();
    const pending = client.sendGcode('PID_CALIBRATE').then(done);
    await vi.advanceTimersByTimeAsync(7_199_999);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(done).toHaveBeenCalledWith(expect.objectContaining({success: false, kind: 'timeout'}));
    expect(fetch).not.toHaveBeenCalled();
  });

  test('отказ RPC аварийной остановки сразу включает HTTP', async () => {
    const {client, sock, last} = setup();
    const stop = client.emergencyStop();
    deliver(sock, {id: last().id, error: {code: 500, message: 'failed'}});
    expect((await stop).success).toBe(true);
    expect(fetch).toHaveBeenCalledWith('http://x/printer/emergency_stop', expect.anything());
  });

  test('таймаут вызывающего не завершает команду в очереди', async () => {
    const {client, sock, last} = setup();
    const done = vi.fn();
    client.onGcodeSent(({completion}) => { void completion.then(done); });
    const result = client.sendGcode('PID_CALIBRATE', {timeoutMs: 5000});
    const {id} = last();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await result).toMatchObject({success: false, kind: 'timeout'});
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(done).not.toHaveBeenCalled();
    deliver(sock, {id, result: 'ok'});
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toHaveBeenCalledWith(expect.objectContaining({success: true}));
    expect(fetch).not.toHaveBeenCalled();
  });

  test('перезапуск не дублируется после срока HTTP', async () => {
    const {client, last} = setup();
    const result = client.firmwareRestart();
    expect(last().method).toBe('printer.firmware_restart');
    await vi.advanceTimersByTimeAsync(1234);
    expect((await result).kind).toBe('timeout');
    expect(fetch).not.toHaveBeenCalled();
  });

  test('при тишине через две секунды остановка повторяется по HTTP', async () => {
    const {client} = setup();
    const result = client.emergencyStop();
    await vi.advanceTimersByTimeAsync(1999);
    expect(fetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledWith('http://x/printer/emergency_stop', expect.objectContaining({method: 'POST'}));
    expect((await result).success).toBe(true);
  });

  test('активность на текущем соединении учитывает и proc-stat', () => {
    vi.useFakeTimers();
    const {ws, sock} = subscribedClient();
    expect(ws.isLive()).toBe(false);
    deliver(sock, {method: 'notify_proc_stat_update'});
    vi.advanceTimersByTime(10_000);
    expect(ws.isLive()).toBe(true);
    expect(ws.isLive(9999)).toBe(false);
    vi.advanceTimersByTime(1);
    expect(ws.isLive()).toBe(false);
    deliver(sock, {id: 999});
    expect(ws.isLive()).toBe(true);
    ws.disconnect();
    expect(ws.isLive()).toBe(false);
  });

  test('статистика Moonraker — не статус Klipper', () => {
    vi.useFakeTimers();
    const {ws, sock} = subscribedClient();
    deliver(sock, {method: 'notify_proc_stat_update'});
    expect(ws.hasFreshStatus()).toBe(false);
    deliver(sock, {method: 'notify_status_update', params: [{}, 1]});
    expect(ws.hasFreshStatus()).toBe(true);
    vi.advanceTimersByTime(10_001);
    deliver(sock, {method: 'notify_proc_stat_update'});
    expect(ws.isLive()).toBe(true);
    expect(ws.hasFreshStatus()).toBe(false);
  });

  test('M112 сценарием — это аварийная остановка мимо очереди', async () => {
    const {client, sock, last} = setup();
    const stop = client.sendGcode('M112');
    expect(last().method).toBe('printer.emergency_stop');
    deliver(sock, {id: last().id, result: 'ok'});
    expect((await stop).success).toBe(true);
    for (const script of ['M1120', 'M112\nG28']) {
      void client.sendGcode(script);
      expect(last()).toMatchObject({method: 'printer.gcode.script', params: {script}});
    }
  });

  test('право только на консоль: отказ в остановке отправляет M112 прежним путём', async () => {
    const {client, sock, last} = setup();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', {status: 403})));
    void client.sendGcode('M112');
    deliver(sock, {id: last().id, error: {code: -32601, message: 'blocked by RBAC: printer.control'}});
    await vi.waitFor(() => expect(last().method).toBe('printer.gcode.script'));
  });

  test('новая подписка дополняет прежнюю, а не заменяет', () => {
    const {ws, sock} = subscribedClient();
    void ws.subscribeObjects({'filament_switch_sensor FS1': null}).catch(() => {});
    const sent = JSON.parse(sock.sent.at(-1)!).params.objects;
    expect(Object.keys(sent)).toEqual(['extruder', 'filament_switch_sensor FS1']);
  });

  test('вид ошибки RPC и исходный код сохраняются', async () => {
    const {ws, sock, last} = setup();
    const call = ws.call('test');
    deliver(sock, {id: last().id, error: {code: -32601, message: 'blocked'}});
    await expect(call).rejects.toMatchObject({kind: 'rejected', code: -32601, message: 'blocked'});
    const sent = ws.call('test');
    sock.onclose!();
    await expect(sent).rejects.toMatchObject({kind: 'closed', message: 'WebSocket closed'});
    sock.readyState = 3;
    await expect(ws.call('test')).rejects.toMatchObject({kind: 'not-sent'});
  });
});
