/**
 * Снимки принтеров для модели сохранения Z-offset.
 *
 * Fab 1 (idex_probe до и после обновления до 1.2.0) и QIDI X-Max 4 сняты с
 * живых машин 2026-09-25: у QIDI щуп объявлен `[probe_air]`, статус `probe`
 * называет его `name: 'probe_air'`, в gcode/help есть Z_OFFSET_APPLY_PROBE.
 * CD400 со стоковым `[probe]` и принтер с концевиком — по конфигам парка.
 */
import { planSave, type PlanOptions, type Snapshot, type Target } from '..';

export const STAGE = 'IDEX_PROBE_STAGE_Z_OFFSET';
export const APPLY_PROBE = 'Z_OFFSET_APPLY_PROBE';
export const APPLY_ENDSTOP = 'Z_OFFSET_APPLY_ENDSTOP';

/** Fab 1 после обновления idex_probe до 1.2.0. */
export function fab1(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    commands: [STAGE, APPLY_PROBE, 'PROBE_CALIBRATE', 'SAVE_CONFIG'],
    settings: {
      idex_probe: { probe0_z_offset: -7.64, probe1_z_offset: -7.711, selection: 'auto' },
      stepper_z: { endstop_pin: 'probe:z_virtual_endstop' },
    },
    pending: {},
    probe: {
      name: 'idex_probe',
      active_tool: 0,
      default_tool: 0,
      tools: [
        { index: 0, x_offset: 0, y_offset: 0, z_offset: -7.64 },
        { index: 1, x_offset: 0, y_offset: 0, z_offset: -7.711 },
      ],
    },
    ...overrides,
  };
}

/** Fab 1 до обновления: модуль без команды постановки. */
export function fab1OldModule(overrides: Partial<Snapshot> = {}): Snapshot {
  return fab1({ commands: [APPLY_PROBE, 'PROBE_CALIBRATE', 'SAVE_CONFIG'], ...overrides });
}

/** Статус idex_probe с другими рабочими офсетами или другой активной головой. */
export function idexProbe(fields: Record<string, unknown>): Record<string, unknown> {
  return { ...(fab1().probe as Record<string, unknown>), ...fields };
}

/** QIDI X-Max 4: щуп объявлен `[probe_air]`, не `[probe]`. */
export function qidi(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    commands: [APPLY_PROBE, 'PROBE_CALIBRATE', 'SAVE_CONFIG', 'SAVE_CONFIG_QD'],
    settings: {
      probe_air: { z_offset: -0.05, speed: 5 },
      stepper_z: { endstop_pin: 'probe:z_virtual_endstop', position_min: -5 },
    },
    pending: {},
    probe: { name: 'probe_air', last_query: false, last_z_result: 0 },
    ...overrides,
  };
}

/** CD400: один стоковый `[probe]` на обе головы. */
export function cd400(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    commands: [APPLY_PROBE, 'PROBE_CALIBRATE', 'SAVE_CONFIG'],
    settings: {
      probe: { z_offset: 1.25 },
      stepper_z: { endstop_pin: 'probe:z_virtual_endstop' },
    },
    pending: {},
    probe: { name: 'probe', last_query: false, last_z_result: 0 },
    ...overrides,
  };
}

/** Принтер без щупа: Z хоумится физическим концевиком. */
export function endstopPrinter(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    commands: [APPLY_ENDSTOP, 'Z_ENDSTOP_CALIBRATE', 'SAVE_CONFIG'],
    settings: { stepper_z: { endstop_pin: '^PG10', position_endstop: 0.5 } },
    pending: {},
    probe: null,
    ...overrides,
  };
}

/** Цели готового плана; план не готов — тест падает с понятной причиной. */
export function targetsOf(snapshot: Snapshot, options?: PlanOptions): Target[] {
  const plan = planSave(snapshot, options);
  if (plan.kind !== 'ready') throw new Error(`план не готов: ${plan.kind}`);
  return plan.targets;
}

/** Цель головы (null — одна цель на машину). */
export function targetOf(snapshot: Snapshot, tool: 0 | 1 | null = null, options?: PlanOptions): Target {
  const target = targetsOf(snapshot, options).find((t) => t.tool === tool);
  if (!target) throw new Error(`нет цели для головы ${tool}`);
  return target;
}
