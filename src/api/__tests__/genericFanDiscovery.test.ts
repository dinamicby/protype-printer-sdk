/**
 * The status poll must read the IDEX second head's part fan. While T1 prints,
 * KlipperModules' M106 wrapper silences `[fan]` and drives `fan_generic
 * Fan_Tool1`; a poll that asks only for `fan` reports 0 % for a fan that is
 * blowing. Fixtures are the live answers of Fab 1, Fab 2 and CD400, 2026-09-28.
 */
import { describe, expect, test, vi, afterEach } from 'vitest';
import { MoonrakerClient } from '../moonraker-client';

afterEach(() => vi.unstubAllGlobals());

const FAB2_OBJECTS = [
  'extruder',
  'extruder1',
  'heater_bed',
  'fan',
  'fan_generic Fan_Tool1',
  'heater_fan hotend_fan',
  'gcode_macro M106',
];

/** Fab 2 printing T1: the wrapper holds [fan] at 0 and drives Fan_Tool1. */
const FAB2_STATUS = {
  toolhead: { extruder: 'extruder1' },
  fan: { speed: 0, rpm: null },
  'fan_generic Fan_Tool1': { speed: 0.6, rpm: null },
};

/** CD400: IDEX with one part fan and no wrapper — Fan_Tool1 answers {}. */
const CD400_STATUS = {
  toolhead: { extruder: 'extruder1' },
  fan: { speed: 0.5, rpm: null },
  'fan_generic Fan_Tool1': {},
};

function client() {
  return new MoonrakerClient({ baseUrl: 'http://x', mode: 'local', timeout: 500, maxRetries: 1 });
}

/**
 * Stub Moonraker: objects.list answers `objects` (null = no list),
 * `configfile=settings` answers `settings` (null = no settings), anything else
 * answers `status`. Records every requested URL.
 */
function stubMoonraker(
  objects: string[] | null,
  status: Record<string, unknown>,
  settings: Record<string, unknown> | null = null,
) {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      urls.push(url);
      let body: unknown = { result: { status } };
      if (url.includes('/printer/objects/list')) {
        body = { result: objects === null ? {} : { objects } };
      } else if (url.includes('configfile=settings')) {
        body = { result: { status: settings === null ? {} : { configfile: { settings } } } };
      }
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    }),
  );
  return urls;
}

const statusQuery = (urls: string[]) =>
  decodeURIComponent(urls.find((u) => u.includes('objects/query')) ?? '');

describe('generic fans in the status poll', () => {
  test('reads the T1 part fan under its real Klipper name (Fab 2)', async () => {
    stubMoonraker(FAB2_OBJECTS, FAB2_STATUS);
    const res = await client().getPrinterStatus();

    expect(res.data!.genericFans).toEqual([
      { name: 'fan_generic Fan_Tool1', label: 'Fan_Tool1', speed: 0.6, rpm: null },
    ]);
    expect(res.data!.fan).toEqual({ speed: 0, rpm: null });
  });

  test('asks for the T1 fan even when objects.list says nothing', async () => {
    const urls = stubMoonraker(null, FAB2_STATUS);
    await client().getPrinterStatus();

    expect(statusQuery(urls)).toContain('fan_generic Fan_Tool1');
  });

  test('queries every fan_generic the printer has, and the T1 fan once', async () => {
    const urls = stubMoonraker([...FAB2_OBJECTS, 'fan_generic exhaust'], FAB2_STATUS);
    await client().getPrinterStatus();

    const query = statusQuery(urls);
    expect(query).toContain('fan_generic exhaust');
    expect(query.split('fan_generic Fan_Tool1')).toHaveLength(2);
  });

  test('a machine without the T1 fan reports none — its {} is not a 0 % fan (CD400)', async () => {
    stubMoonraker(['extruder', 'extruder1', 'fan'], CD400_STATUS);
    const res = await client().getPrinterStatus();

    expect(res.data!.genericFans).toEqual([]);
    expect(res.data!.fan).toEqual({ speed: 0.5, rpm: null });
  });

  test('asks a silent objects.list once per poll — heaters and fans share it', async () => {
    const urls = stubMoonraker(null, FAB2_STATUS);
    await client().getPrinterStatus();

    expect(urls.filter((u) => u.includes('objects/list'))).toHaveLength(1);
  });

  test('another base URL asks objects.list again — another printer has other objects', async () => {
    const urls = stubMoonraker(FAB2_OBJECTS, FAB2_STATUS);
    const c = client();
    await c.getPrinterStatus();
    c.setBaseUrl('http://y');
    await c.getPrinterStatus();

    const lists = urls.filter((u) => u.includes('objects/list'));
    expect(lists).toHaveLength(2);
    expect(lists[1]).toContain('http://y');
  });
});

describe('getFanLimits', () => {
  test('reads max_power and off_below of the part fans (Fab 1)', async () => {
    stubMoonraker(null, {}, {
      fan: { max_power: 1.0, off_below: 0.2, pin: 'PD13' },
      'fan_generic fan_tool1': { max_power: 1.0, off_below: 0.2, pin: 'PD12' },
      'heater_fan hotend_fan': { max_power: 1.0, off_below: 0.0 },
    });
    const res = await client().getFanLimits();

    expect(res).toEqual({
      success: true,
      data: {
        fan: { maxPower: 1, offBelow: 0.2 },
        'fan_generic fan_tool1': { maxPower: 1, offBelow: 0.2 },
      },
    });
  });

  test('passes a failed read through instead of inventing limits', async () => {
    stubMoonraker(null, {}, null);
    const res = await client().getFanLimits();

    expect(res.success).toBe(false);
  });
});
