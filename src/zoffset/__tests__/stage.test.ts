/**
 * Постановка Z-offset в очередь SAVE_CONFIG: формула, запреты, команда и
 * решение по свежему чтению.
 *
 * Главное — знак. Пользователь ничего не считает, а подстройка +0.39 обязана
 * превратиться в −7.5 → −7.89, а не в −7.11: сопло ушло бы на 0.78 мм мимо
 * подстроенного. Так считают и сток Klipper, и idex_probe (`new_z = old_z - offset`).
 */
import { describe, expect, test } from 'vitest';
import {
  formatOffset,
  gapDirection,
  plannedOffset,
  recheckStage,
  roundMm,
  sameOffset,
  stageBlock,
  stageCommand,
  staleValue,
  type Snapshot,
} from '..';
import { endstopPrinter, fab1, fab1OldModule, idexProbe, qidi, targetOf, targetsOf } from './printers';

/** Пример из спеки: в конфиге −7.5, подстройка «0.39 дальше от стола». */
const SPEC_T0 = targetOf(fab1({ settings: { idex_probe: { probe0_z_offset: -7.5 } } }), 0);

describe('plannedOffset — новое = стартовое − подстройка', () => {
  test('−7.5 и «0.39 дальше от стола» → −7.890', () => {
    expect(plannedOffset(SPEC_T0, 0.39)).toBe(-7.89);
  });

  test('−7.5 и «0.2 ближе к столу» → −7.300', () => {
    expect(plannedOffset(SPEC_T0, -0.2)).toBe(-7.3);
  });

  test('без float-мусора в хвосте', () => {
    expect(plannedOffset(SPEC_T0, 0.1 + 0.05)).toBe(-7.65);
  });

  test('концевик считается так же: старое минус подстройка', () => {
    expect(plannedOffset(targetOf(endstopPrinter()), 0.2)).toBe(0.3);
  });

  test('три знака, как пишет Klipper, и без «−0»', () => {
    const probe = targetOf(qidi());

    expect(plannedOffset(probe, -0.0504)).toBe(0);
    expect(Object.is(plannedOffset(probe, -0.05), -0)).toBe(false);
    expect(plannedOffset(probe, 0.12345)).toBe(-0.173);
  });

  test('числа в конфиге нет — его посчитает сам принтер', () => {
    expect(plannedOffset(targetOf(qidi({ settings: {} })), 0.1)).toBeNull();
  });
});

describe('gapDirection — куда ушло сопло', () => {
  test('плюс — дальше от стола, минус — ближе', () => {
    expect(gapDirection(0.39)).toBe('farther');
    expect(gapDirection(-0.05)).toBe('closer');
  });

  test('в пределах точности Klipper — подстройки нет', () => {
    expect(gapDirection(0.0004)).toBe('none');
    expect(gapDirection(-0.0005)).toBe('none');
  });
});

describe('stageBlock — когда ставить в очередь нельзя', () => {
  const READY = { babystepMm: 0.39, klipperReady: true, commands: fab1().commands };
  const T0 = targetOf(fab1(), 0);

  test('подстройки нет или её ещё не сообщили', () => {
    expect(stageBlock(T0, { ...READY, babystepMm: 0 })).toEqual({ reason: 'no-babystep' });
    expect(stageBlock(T0, { ...READY, babystepMm: 0.0004 })).toEqual({ reason: 'no-babystep' });
    expect(stageBlock(T0, { ...READY, babystepMm: null })).toEqual({ reason: 'no-babystep' });
  });

  test('Klipper не готов', () => {
    expect(stageBlock(T0, { ...READY, klipperReady: false })).toEqual({ reason: 'not-ready' });
  });

  test('модуль без команды постановки — просим обновить', () => {
    expect(stageBlock(T0, { ...READY, commands: fab1OldModule().commands })).toEqual({ reason: 'module-outdated' });
  });

  test('список команд не пришёл — не «принтер не готов» и не «обновите модуль»', () => {
    expect(stageBlock(T0, { ...READY, commands: null })).toEqual({ reason: 'module-unknown' });
  });

  test('Klipper не готов — это важнее версии модуля', () => {
    expect(stageBlock(T0, { ...READY, klipperReady: false, commands: fab1OldModule().commands })).toEqual({
      reason: 'not-ready',
    });
  });

  test('обычной команде версия idex_probe не нужна', () => {
    const probe = targetOf(qidi());

    expect(stageBlock(probe, { babystepMm: -0.1, klipperReady: true, commands: qidi().commands })).toBeNull();
    expect(stageBlock(probe, { babystepMm: -0.1, klipperReady: true, commands: null })).toBeNull();
  });

  test('рабочий офсет уже изменён без записи — двойной поправки не будет', () => {
    const snapshot = fab1({
      probe: idexProbe({
        tools: [
          { index: 0, z_offset: -8.04 },
          { index: 1, z_offset: -7.711 },
        ],
      }),
    });

    expect(stageBlock(targetOf(snapshot, 0), READY)).toEqual({
      reason: 'running-changed',
      configured: -7.64,
      running: -8.04,
    });
    expect(stageBlock(targetOf(snapshot, 1), READY)).toBeNull();
  });

  test('старый модуль после первого нажатия закрывает второе — иначе поправка удвоится', () => {
    const snapshot = fab1OldModule({
      probe: idexProbe({
        tools: [
          { index: 0, z_offset: -8.04 },
          { index: 1, z_offset: -7.711 },
        ],
      }),
    });
    const legacy = targetOf(snapshot, 0, { legacyIdexApply: true });

    expect(stageBlock(legacy, { ...READY, commands: snapshot.commands })).toMatchObject({
      reason: 'running-changed',
    });
  });

  test('всё в порядке — открыто', () => {
    expect(stageBlock(targetOf(fab1(), 1), READY)).toBeNull();
  });
});

describe('stageCommand', () => {
  test('IDEX — абсолютное значение и явная голова, три знака', () => {
    expect(stageCommand(targetOf(fab1(), 1), -8.111)).toBe('IDEX_PROBE_STAGE_Z_OFFSET TOOL=1 Z=-8.111');
    expect(stageCommand(targetOf(fab1(), 0), -8.1)).toBe('IDEX_PROBE_STAGE_Z_OFFSET TOOL=0 Z=-8.100');
  });

  test('щуп — стоковая команда, число считает сам Klipper', () => {
    expect(stageCommand(targetOf(qidi()), -0.15)).toBe('Z_OFFSET_APPLY_PROBE');
    expect(stageCommand(targetOf(fab1OldModule(), 0, { legacyIdexApply: true }), -8.04)).toBe(
      'Z_OFFSET_APPLY_PROBE',
    );
  });

  test('концевик — Z_OFFSET_APPLY_ENDSTOP', () => {
    expect(stageCommand(targetOf(endstopPrinter()), 0.3)).toBe('Z_OFFSET_APPLY_ENDSTOP');
  });

  test('постановке в голову число обязательно', () => {
    expect(() => stageCommand(targetOf(fab1(), 1), null)).toThrow();
  });
});

/**
 * Экран мог устареть: SAVE_CONFIG из хаба меняет «было», пока полоса киоска
 * висит на главной, подстройку крутят во время печати, модуль обновляют. Число
 * и запреты считаются заново по свежему чтению; разошлось с показанным — не
 * шлём ничего: человек подтверждал не это.
 */
describe('recheckStage — нажатие решается по свежему чтению', () => {
  const LIVE = { babystepMm: 0.39, klipperReady: true };
  // T1: в конфиге −7.711, подстройка «0.39 дальше» — на экране −8.101.
  const T1 = targetOf(fab1(), 1);
  const SHOWN = { target: T1, value: -8.101 };
  const fresh = (snapshot: Snapshot = fab1()) => ({ targets: targetsOf(snapshot), commands: snapshot.commands });

  test('всё как на экране — ставим ровно показанное число', () => {
    expect(recheckStage(fresh(), SHOWN, LIVE)).toEqual({ status: 'ok', target: T1, value: -8.101 });
  });

  test('принтер не ответил — не шлём', () => {
    expect(recheckStage(null, SHOWN, LIVE)).toEqual({ status: 'unavailable' });
  });

  test('«было» сменилось (SAVE_CONFIG из другого клиента) — «изменилось»', () => {
    const rewritten = fab1({
      settings: { idex_probe: { probe0_z_offset: -7.64, probe1_z_offset: -8.101 } },
      probe: idexProbe({
        tools: [
          { index: 0, z_offset: -7.64 },
          { index: 1, z_offset: -8.101 },
        ],
      }),
    });

    expect(recheckStage(fresh(rewritten), SHOWN, LIVE)).toEqual({ status: 'changed' });
  });

  test('подстройку поменяли, пока шло чтение, — тоже «изменилось»', () => {
    expect(recheckStage(fresh(), SHOWN, { ...LIVE, babystepMm: 0.44 })).toEqual({ status: 'changed' });
  });

  test('расхождение в пределах точности Klipper — не перемена', () => {
    expect(recheckStage(fresh(), { target: T1, value: -8.101 + 0.0004 }, LIVE)).toMatchObject({
      status: 'ok',
      value: -8.101,
    });
  });

  test('головы в свежем чтении нет — «изменилось»', () => {
    const onlyT0 = fab1({ settings: { idex_probe: { probe0_z_offset: -7.64 } } });

    expect(recheckStage(fresh(onlyT0), SHOWN, LIVE)).toEqual({ status: 'changed' });
  });

  test('та же опция, но другой командой (модуль откатили) — «изменилось»', () => {
    const downgraded = fab1OldModule({ probe: idexProbe({ active_tool: 1 }) });
    const legacy = { targets: targetsOf(downgraded, { legacyIdexApply: true }), commands: downgraded.commands };

    expect(recheckStage(legacy, SHOWN, LIVE)).toEqual({ status: 'changed' });
  });

  test('модуль по свежему чтению старый — запрет с причиной', () => {
    expect(recheckStage(fresh(fab1OldModule()), SHOWN, LIVE)).toEqual({
      status: 'blocked',
      target: T1,
      block: { reason: 'module-outdated' },
    });
  });

  test('версию модуля не узнали — не шлём', () => {
    expect(recheckStage(fresh(fab1({ commands: null })), SHOWN, LIVE)).toMatchObject({
      status: 'blocked',
      block: { reason: 'module-unknown' },
    });
  });

  test('сторож расхождения — по свежему рабочему офсету', () => {
    const drifted = fab1({
      probe: idexProbe({
        tools: [
          { index: 0, z_offset: -7.64 },
          { index: 1, z_offset: -8.101 },
        ],
      }),
    });

    expect(recheckStage(fresh(drifted), SHOWN, LIVE)).toEqual({
      status: 'blocked',
      target: targetOf(drifted, 1),
      block: { reason: 'running-changed', configured: -7.711, running: -8.101 },
    });
  });

  test('подстройки уже нет — «нечего сохранять»', () => {
    expect(recheckStage(fresh(), SHOWN, { ...LIVE, babystepMm: null })).toMatchObject({
      status: 'blocked',
      block: { reason: 'no-babystep' },
    });
  });

  test('число не знали и не знаем — ставим, его посчитает принтер', () => {
    const snapshot = qidi({ settings: {} });
    const probe = targetOf(snapshot);

    expect(
      recheckStage(fresh(snapshot), { target: probe, value: null }, { babystepMm: -0.1, klipperReady: true }),
    ).toEqual({ status: 'ok', target: probe, value: null });
  });
});

describe('staleValue — подстройку поменяли после постановки', () => {
  const staged = targetOf(fab1({ pending: { idex_probe: { probe1_z_offset: '-8.101' } } }), 1);

  test('новое число, если оно другое', () => {
    expect(staleValue(staged, 0.42)).toBe(-8.131);
  });

  test('то же число, подстройки нет или она неизвестна — null', () => {
    expect(staleValue(staged, 0.39)).toBeNull();
    expect(staleValue(staged, 0)).toBeNull();
    expect(staleValue(staged, null)).toBeNull();
  });

  test('в очереди ничего — null', () => {
    expect(staleValue(targetOf(fab1(), 1), 0.42)).toBeNull();
  });

  test('числа в конфиге нет — посчитать нечем', () => {
    const unknown = targetOf(qidi({ settings: {}, pending: { probe_air: { z_offset: '-0.150' } } }));

    expect(staleValue(unknown, 0.2)).toBeNull();
  });
});

describe('числа', () => {
  test('конфиг — типографский минус и три знака', () => {
    expect(formatOffset(-7.89)).toBe('−7.890');
    expect(formatOffset(1.25)).toBe('1.250');
    expect(formatOffset(-0.0004)).toBe('0.000');
  });

  test('округление без «−0»', () => {
    expect(roundMm(-7.8904)).toBe(-7.89);
    expect(Object.is(roundMm(-0.0004), -0)).toBe(false);
  });

  test('сравнение с точностью до половины последнего знака Klipper', () => {
    expect(sameOffset(-8.101, -8.1014)).toBe(true);
    expect(sameOffset(-8.101, -8.102)).toBe(false);
    expect(sameOffset(null, null)).toBe(true);
    expect(sameOffset(null, 0)).toBe(false);
  });
});
