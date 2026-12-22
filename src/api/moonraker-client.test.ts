import { describe, expect, test, vi, afterEach } from 'vitest';
import { MoonrakerClient } from './moonraker-client';

afterEach(() => vi.unstubAllGlobals());

function clientWith(timeoutMs: number) {
  return new MoonrakerClient({ baseUrl: 'http://x', mode: 'local', timeout: timeoutMs, maxRetries: 2 });
}

describe('request retry timeout', () => {
  test('retry succeeds after first attempt times out', async () => {
    let call = 0;
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => {
      call++;
      if (call === 1) {
        // Первая попытка висит до аборта — как зависший Moonraker.
        return new Promise((_res, rej) => {
          init.signal!.addEventListener('abort', () =>
            rej(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        });
      }
      return Promise.resolve(new Response(JSON.stringify({ result: { ok: true } }), { status: 200 }));
    }));

    const res = await clientWith(50).getServerInfo();
    // Сегодня: FAIL — контроллер один на все попытки; после аборта попытки 2-3
    // мгновенно падают AbortError и результат { success: false }.
    expect(res.success).toBe(true);
    expect(call).toBe(2);
  });

  test('slow-network retries still enforce a deadline', async () => {
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) =>
      new Promise((_res, rej) => {
        init.signal!.addEventListener('abort', () =>
          rej(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      })));

    const started = Date.now();
    const res = await clientWith(50).getServerInfo();
    expect(res.success).toBe(false);
    // 3 попытки × 50мс + бэкоффы (500+1000) < 2.5с; без пофиксенного дедлайна зависло бы навсегда.
    expect(Date.now() - started).toBeLessThan(2500);
  });
});

describe('blocking gcode sends: send-once, no duplicate execution', () => {
  // A homing/calibration POST holds Moonraker's /printer/gcode/script response
  // open until the move physically finishes (seconds→minutes). The generic
  // retry loop must NOT re-POST it on a slow/failed attempt — Moonraker does
  // not cancel the in-flight move when the client disconnects, so a re-send
  // queues a SECOND homing. One tap on «Парковка» became three back-to-back
  // homings on the kiosk (mode=local, timeout=5s < homing duration).

  test('sendGcode issues exactly one request and never retries on failure', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(() => {
      calls++;
      return Promise.reject(new Error('transient network glitch'));
    }));
    const client = new MoonrakerClient({ baseUrl: 'http://x', mode: 'local', timeout: 50, maxRetries: 2 });

    const res = await client.sendGcode('G28');

    expect(res.success).toBe(false);
    // Before fix: 3 (attempts 0,1,2) → two extra G28s queued on the printer.
    expect(calls).toBe(1);
  });

  test('a slow homing is not aborted at the short base timeout (so it never trips a re-send)', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => {
      calls++;
      return new Promise((res, rej) => {
        const t = setTimeout(
          () => res(new Response(JSON.stringify({ result: 'ok' }), { status: 200 })),
          120,
        );
        init.signal?.addEventListener('abort', () => {
          clearTimeout(t);
          rej(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        });
      });
    }));
    // base timeout 50ms ≪ 120ms blocking response; a gcode send must outlast it.
    const client = new MoonrakerClient({ baseUrl: 'http://x', mode: 'local', timeout: 50, maxRetries: 2 });

    const res = await client.sendGcode('G28');

    expect(res.success).toBe(true);
    expect(calls).toBe(1);
  });

  test('idempotent GET polling still retries transient failures', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(() => {
      calls++;
      return Promise.reject(new Error('glitch'));
    }));
    const client = new MoonrakerClient({ baseUrl: 'http://x', mode: 'local', timeout: 20, maxRetries: 2 });

    const res = await client.getServerInfo();

    expect(res.success).toBe(false);
    // GETs are safe to re-send; only non-idempotent writes must not be.
    expect(calls).toBe(3);
  });
});

describe('motion mode prefixes', () => {
  // Захватываем именно ту G-code строку, что уходит в /printer/gcode/script.
  function clientRecordingScripts() {
    const scripts: string[] = [];
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => {
      if (init?.body) {
        try { scripts.push(JSON.parse(init.body as string).script); } catch { /* не gcode-POST */ }
      }
      return Promise.resolve(new Response(JSON.stringify({ result: 'ok' }), { status: 200 }));
    }));
    const client = new MoonrakerClient({ baseUrl: 'http://x', mode: 'local', timeout: 1000, maxRetries: 0 });
    return { client, scripts };
  }

  test('moveAbsolute prefixes G90 so an absolute target is never applied as a relative delta', async () => {
    const { client, scripts } = clientRecordingScripts();

    const res = await client.moveAbsolute({ x: 10, y: 20, speed: 3000 });

    expect(res.success).toBe(true);
    // Если станок остался в G91 (relative) после прерванного макроса, без явного G90
    // «абсолютный» ход применится как дельта и обойдёт клампы position_max.
    expect(scripts).toEqual(['G90\nG1 X10 Y20 F3000']);
  });

  test('moveRelative brackets its move in G91/G90 (регресс-замок для симметрии)', async () => {
    const { client, scripts } = clientRecordingScripts();

    await client.moveRelative({ z: 5, speed: 600 });

    expect(scripts).toEqual(['G91\nG1 Z5 F600\nG90']);
  });
});

describe('listMacros: описания из gcode/help', () => {
  /** Отвечает на objects/list и gcode/help разными телами, 5xx — по списку. */
  function stubFetch(opts: { helpStatus?: number; help?: Record<string, string> }) {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).includes('/printer/gcode/help')) {
        const status = opts.helpStatus ?? 200;
        if (status !== 200) return new Response('klippy not ready', { status });
        return new Response(JSON.stringify({ result: opts.help ?? {} }), { status: 200 });
      }
      return new Response(
        JSON.stringify({ result: { objects: ['gcode_macro CLEAN_NOZZLE', 'extruder'] } }),
        { status: 200 },
      );
    }));
  }

  test('описание из help доезжает до GcodeMacro', async () => {
    stubFetch({ help: { CLEAN_NOZZLE: 'Очистка сопла' } });
    const res = await clientWith(200).listMacros();
    expect(res.success).toBe(true);
    expect(res.data).toEqual([{ name: 'CLEAN_NOZZLE', description: 'Очистка сопла' }]);
  });

  test('отказ help не валит список макросов', async () => {
    // Klippy отключён: Moonraker отдаёт 503 на gcode/help. Подсказок нет,
    // но раздел «Макросы» обязан работать.
    stubFetch({ helpStatus: 503 });
    const res = await clientWith(200).listMacros();
    expect(res.success).toBe(true);
    expect(res.data).toEqual([{ name: 'CLEAN_NOZZLE' }]);
  });
});

describe('запасной HTTP', () => {
  afterEach(() => { vi.useRealTimers(); });

  test('четвёртая команда не отправляется, остановка доступна, место освобождается', async () => {
    const client = clientWith(5000);
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/script')) await pending;
      return new Response('{"result":"ok"}');
    }));
    const first = Array.from({length: 3}, () => client.sendGcode('G28'));
    const extra = client.sendGcode('M105');
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(await extra).toMatchObject({success: false, kind: 'busy'});
    expect((await client.emergencyStop()).success).toBe(true);
    expect(fetch).toHaveBeenLastCalledWith('http://x/printer/emergency_stop', expect.anything());
    finish();
    await Promise.all(first);
    expect((await client.sendGcode('M105')).success).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  test('различает таймаут, обрыв и отказ без повторов', async () => {
    vi.useFakeTimers();
    const client = clientWith(5000);
    vi.stubGlobal('fetch', vi.fn()
      .mockImplementationOnce((_, init: RequestInit) => new Promise((_, reject) =>
        init.signal!.addEventListener('abort', () => reject(init.signal!.reason))))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(new Response('{"error":{"message":"bad"}}', {status: 400})));
    const result = client.sendGcode('G28', {timeoutMs: 100});
    await vi.advanceTimersByTimeAsync(100);
    expect((await result).kind).toBe('timeout');
    expect((await client.sendGcode('G28')).kind).toBe('transport');
    expect(await client.sendGcode('G28')).toEqual({success: false, kind: 'rejected', error: 'HTTP 400: bad'});
    expect(fetch).toHaveBeenCalledTimes(3);
  }, 1000);
});
