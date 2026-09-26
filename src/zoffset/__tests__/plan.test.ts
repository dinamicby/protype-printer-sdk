/**
 * Куда у принтера сохраняется Z-offset и какой командой.
 *
 * Модель решает по свежему чтению, а не по разовой пробе: проба `objects/list`
 * хаба не пережила перезагрузку Fab 1 (2026-09-25) и отправила принтеру со
 * щупом Z_OFFSET_APPLY_ENDSTOP — «Unknown command». Киоск же искал щуп по
 * списку стоковых имён и не видел `[probe_air]` у QIDI X-Max 4 вовсе.
 */
import { describe, expect, test } from 'vitest';
import { defaultTarget, planSave } from '..';
import {
  APPLY_ENDSTOP,
  APPLY_PROBE,
  cd400,
  endstopPrinter,
  fab1,
  fab1OldModule,
  idexProbe,
  qidi,
  targetOf,
  targetsOf,
} from './printers';

describe('planSave — что умеет принтер', () => {
  test('IDEX с командой постановки — две головы, по одной на щуп', () => {
    expect(planSave(fab1())).toEqual({
      kind: 'ready',
      method: 'idex-stage',
      targets: [
        {
          key: 'idex_probe.probe0_z_offset',
          method: 'idex-stage',
          tool: 0,
          section: 'idex_probe',
          option: 'probe0_z_offset',
          configured: -7.64,
          running: -7.64,
          staged: null,
        },
        {
          key: 'idex_probe.probe1_z_offset',
          method: 'idex-stage',
          tool: 1,
          section: 'idex_probe',
          option: 'probe1_z_offset',
          configured: -7.711,
          running: -7.711,
          staged: null,
        },
      ],
    });
  });

  test('QIDI: секция щупа из статуса probe — probe_air, а не стоковый список имён', () => {
    expect(planSave(qidi())).toEqual({
      kind: 'ready',
      method: 'probe',
      targets: [
        {
          key: 'probe_air.z_offset',
          method: 'probe',
          tool: null,
          section: 'probe_air',
          option: 'z_offset',
          configured: -0.05,
          running: null,
          staged: null,
        },
      ],
    });
  });

  test('стоковый [probe] — одна цель на машину', () => {
    expect(targetsOf(cd400())).toEqual([
      expect.objectContaining({ key: 'probe.z_offset', method: 'probe', tool: null, configured: 1.25 }),
    ]);
  });

  test('статус probe без имени (старый Klipper) — щуп находится по секции конфига', () => {
    expect(targetOf(cd400({ probe: { last_query: false } }))).toMatchObject({
      section: 'probe',
      option: 'z_offset',
      configured: 1.25,
    });
  });

  /**
   * Запасной список стоковых имён нужен именно здесь: без него `[bltouch]` на
   * таком Klipper получил бы цель `probe.z_offset` без числа, и проверка
   * очереди не нашла бы поставленное — «значение не встало».
   */
  test('статус без имени, щуп [bltouch] — секция из списка стоковых, число из конфига', () => {
    const snapshot = cd400({ settings: { bltouch: { z_offset: 2.1 } }, probe: {} });

    expect(targetOf(snapshot)).toMatchObject({
      key: 'bltouch.z_offset',
      method: 'probe',
      section: 'bltouch',
      configured: 2.1,
    });
  });

  test('статус называет секцию не в том регистре, что ключи настроек, — число всё равно находится', () => {
    expect(targetOf(qidi({ probe: { name: 'Probe_Air' } }))).toMatchObject({
      section: 'Probe_Air',
      configured: -0.05,
    });
  });

  test('концевик — Z_OFFSET_APPLY_ENDSTOP в position_endstop', () => {
    expect(planSave(endstopPrinter())).toEqual({
      kind: 'ready',
      method: 'endstop',
      targets: [
        expect.objectContaining({
          key: 'stepper_z.position_endstop',
          tool: null,
          section: 'stepper_z',
          option: 'position_endstop',
          configured: 0.5,
        }),
      ],
    });
  });

  test('обе обычные команды, Z хоумится концевиком — сохраняем в концевик', () => {
    const plan = planSave(
      endstopPrinter({
        commands: [APPLY_PROBE, APPLY_ENDSTOP],
        settings: { probe: { z_offset: 1.2 }, stepper_z: { endstop_pin: 'PG10', position_endstop: 0.3 } },
        probe: { name: 'probe' },
      }),
    );

    expect(plan).toMatchObject({ kind: 'ready', method: 'endstop' });
  });

  test('обе обычные команды, Z хоумится щупом — сохраняем в щуп', () => {
    const plan = planSave(
      endstopPrinter({
        commands: [APPLY_PROBE, APPLY_ENDSTOP],
        settings: {
          probe: { z_offset: 1.2 },
          stepper_z: { endstop_pin: 'probe:z_virtual_endstop', position_endstop: 0.3 },
        },
        probe: { name: 'probe' },
      }),
    );

    expect(plan).toMatchObject({ kind: 'ready', method: 'probe' });
  });

  test('ни одной команды сохранения — так и говорим, ничего не угадываем', () => {
    expect(planSave(endstopPrinter({ commands: ['SAVE_CONFIG'] }))).toEqual({ kind: 'unsupported' });
  });

  test('значение в конфиге не нашлось — команда есть, число посчитает принтер', () => {
    expect(targetOf(qidi({ settings: {} }))).toMatchObject({ section: 'probe_air', configured: null });
  });

  test('настройки не пришли вовсе — сохранять некуда', () => {
    expect(planSave(fab1({ settings: null }))).toEqual({ kind: 'unsupported' });
    expect(planSave(qidi({ settings: undefined }))).toEqual({ kind: 'unsupported' });
  });

  test('в очереди уже стоит число — оно видно у своей головы', () => {
    const targets = targetsOf(fab1({ pending: { idex_probe: { probe1_z_offset: '-8.111' } } }));

    expect(targets.map((t) => t.staged)).toEqual([null, -8.111]);
  });
});

/**
 * Старый idex_probe (до 1.2.0) команды постановки не знает, а его
 * Z_OFFSET_APPLY_PROBE меняет рабочий офсет сразу: второе нажатие удваивает
 * поправку, печать до записи получает её дважды. Спека киоска этот путь
 * отвергла — там головы остаются целями, а постановку закрывает «модуль
 * устарел». Хаб по решению Влада сохраняет тем, что у принтера есть.
 */
describe('planSave — старый idex_probe', () => {
  test('по умолчанию головы остаются целями постановки — её закроет «модуль устарел»', () => {
    const plan = planSave(fab1OldModule());

    expect(plan).toMatchObject({ kind: 'ready', method: 'idex-stage' });
    expect(targetsOf(fab1OldModule()).map((t) => t.tool)).toEqual([0, 1]);
  });

  test('legacyIdexApply — старый Z_OFFSET_APPLY_PROBE в активную голову', () => {
    const plan = planSave(fab1OldModule({ probe: idexProbe({ active_tool: 1 }) }), { legacyIdexApply: true });

    expect(plan).toEqual({
      kind: 'ready',
      method: 'probe',
      targets: [
        {
          key: 'idex_probe.probe1_z_offset',
          method: 'probe',
          tool: 1,
          section: 'idex_probe',
          option: 'probe1_z_offset',
          configured: -7.711,
          running: -7.711,
          staged: null,
        },
      ],
    });
  });

  test('legacyIdexApply, активная голова не определилась — модуль пишет в default_tool', () => {
    const snapshot = fab1OldModule({ probe: idexProbe({ active_tool: null, default_tool: 1 }) });

    expect(targetOf(snapshot, 1, { legacyIdexApply: true }).tool).toBe(1);
  });

  test('legacyIdexApply, голову модуля не узнать — сохранять некуда', () => {
    const snapshot = fab1OldModule({ probe: idexProbe({ active_tool: null, default_tool: null }) });

    expect(planSave(snapshot, { legacyIdexApply: true })).toEqual({ kind: 'unsupported' });
  });

  test('новый модуль — постановка при любой политике', () => {
    expect(planSave(fab1(), { legacyIdexApply: true })).toMatchObject({ kind: 'ready', method: 'idex-stage' });
  });
});

/**
 * gcode/help не ответил, а снимок пришёл. Версию idex_probe так не узнать —
 * головы видны, постановку закроет «версия модуля неизвестна». Обычные
 * команды Klipper регистрирует по конфигу: Z_OFFSET_APPLY_PROBE — вместе со
 * щупом, Z_OFFSET_APPLY_ENDSTOP — при `position_endstop` оси Z.
 */
describe('planSave — список команд неизвестен', () => {
  test('IDEX — головы видны при любой политике', () => {
    expect(planSave(fab1({ commands: null }))).toMatchObject({ kind: 'ready', method: 'idex-stage' });
    expect(planSave(fab1({ commands: null }), { legacyIdexApply: true })).toMatchObject({ method: 'idex-stage' });
  });

  test('стоковый щуп — по конфигу', () => {
    expect(planSave(cd400({ commands: null }))).toMatchObject({ kind: 'ready', method: 'probe' });
  });

  test('QIDI — щуп по статусу probe', () => {
    expect(targetOf(qidi({ commands: null }))).toMatchObject({ method: 'probe', section: 'probe_air', configured: -0.05 });
  });

  test('концевик — по position_endstop', () => {
    expect(planSave(endstopPrinter({ commands: null }))).toMatchObject({ kind: 'ready', method: 'endstop' });
  });

  test('щуп есть, а Z хоумится концевиком — сохраняем в концевик', () => {
    const plan = planSave({
      commands: null,
      settings: { probe: { z_offset: 1 }, stepper_z: { endstop_pin: 'PG10', position_endstop: 0.3 } },
      pending: {},
      probe: { name: 'probe' },
    });

    expect(plan).toMatchObject({ kind: 'ready', method: 'endstop' });
  });

  test('ни щупа, ни position_endstop — сохранять некуда', () => {
    const plan = planSave({ commands: null, settings: { stepper_z: { endstop_pin: '^PG10' } }, pending: {}, probe: null });

    expect(plan).toEqual({ kind: 'unsupported' });
  });
});

describe('defaultTarget — голова по умолчанию', () => {
  const targets = targetsOf(fab1());

  test('активный extruder1 → T1', () => {
    expect(defaultTarget(targets, 'extruder1')).toBe(targets[1]);
  });

  test('активный extruder → T0', () => {
    expect(defaultTarget(targets, 'extruder')).toBe(targets[0]);
  });

  test('экструдер неизвестен — выбора по умолчанию нет', () => {
    expect(defaultTarget(targets, undefined)).toBeNull();
    expect(defaultTarget(targets, null)).toBeNull();
  });

  test('цель одна — она и есть', () => {
    const [probe] = targetsOf(qidi());

    expect(defaultTarget([probe], 'extruder1')).toBe(probe);
  });
});
