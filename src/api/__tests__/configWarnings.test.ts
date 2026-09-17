/**
 * Предупреждения конфига опрашиваются панелью ошибок раз в несколько секунд.
 * Голый `?configfile` отдаёт весь объект — config и settings целиком, на CD400
 * это 449 КБ, — а разбираются из него два поля. Через VPN-релей на ~3 Мбит/с
 * один открытый принтер съедал на этом почти мегабит.
 *
 * Форма предупреждения снята с живого CD400 (Klipper v0.13).
 */
import {describe, expect, test, vi, afterEach} from 'vitest';
import {MoonrakerClient} from '../moonraker-client';

afterEach(() => vi.unstubAllGlobals());

function client() {
  return new MoonrakerClient({baseUrl: 'http://printer', mode: 'local', maxRetries: 0});
}

/** Ответ Moonraker с телом `result`, как его разворачивает `request`. */
function answers(body: unknown) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn((url: string) => {
    calls.push(url);
    return Promise.resolve(new Response(JSON.stringify({result: body}), {status: 200}));
  }));
  return calls;
}

const MCU_WARNING = {
  type: 'deprecated_mcu_code',
  message: "MCU 'mcu' has deprecated code (it is missing feature 'get_canbus_status').",
  mcu: 'mcu',
  feature: 'get_canbus_status',
};

describe('getConfigWarnings', () => {
  test('спрашивает у configfile только два поля, которые разбирает', async () => {
    const calls = answers({status: {configfile: {warnings: [], save_config_pending: false}}});

    await client().getConfigWarnings();

    expect(calls).toEqual([
      'http://printer/printer/objects/query?configfile=warnings,save_config_pending',
    ]);
  });

  test('предупреждение-объект отдаёт свой message, строка — себя', async () => {
    answers({
      status: {
        configfile: {
          warnings: [MCU_WARNING, 'Option foo is deprecated', {type: 'x'}, '  '],
          save_config_pending: true,
        },
      },
    });

    const res = await client().getConfigWarnings();

    expect(res).toEqual({
      success: true,
      data: {
        warnings: [MCU_WARNING.message, 'Option foo is deprecated'],
        saveConfigPending: true,
      },
    });
  });

  test('configfile без полей — пустой список и нет отложенного SAVE_CONFIG', async () => {
    answers({status: {configfile: {}}});

    const res = await client().getConfigWarnings();

    expect(res).toEqual({success: true, data: {warnings: [], saveConfigPending: false}});
  });
});
