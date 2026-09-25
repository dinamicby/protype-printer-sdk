/**
 * Куда у принтера сохраняется Z-offset и какой командой — по свежему чтению:
 * `configfile.settings`, очередь SAVE_CONFIG, статус `probe` и список команд
 * из `/printer/gcode/help`.
 *
 * Порядок выбора:
 * 1. `IDEX_PROBE_STAGE_Z_OFFSET` (idex_probe ≥ 1.2.0): голову выбирают, в
 *    очередь встаёт абсолютное число, рабочий офсет не меняется.
 * 2. Иначе обычная команда из тех, что у принтера есть: `Z_OFFSET_APPLY_PROBE`
 *    или `Z_OFFSET_APPLY_ENDSTOP`. Есть обе — решает, чем хоумится Z
 *    (`stepper_z.endstop_pin`), как у Mainsail.
 *
 * Секцию щупа называет сам статус `probe` (`name`): у QIDI X-Max 4 это
 * `[probe_air]`, которого нет ни в одном списке стоковых имён. Список — лишь
 * запасной путь для Klipper, чей статус имени не отдаёт.
 */
import { asNumber, asRecord, pendingValue, settingsSection } from './read';

export type Tool = 0 | 1;

/** Чем значение ставится в очередь SAVE_CONFIG. */
export type Method = 'idex-stage' | 'probe' | 'endstop';

export interface Target {
  /** `section.option` — одна опция на цель. */
  key: string;
  method: Method;
  /** Голова у idex_probe; null — одно значение на машину. */
  tool: Tool | null;
  section: string;
  option: string;
  /** С каким значением Klipper стартовал (`configfile.settings`); null — не нашлось. */
  configured: number | null;
  /** Рабочий офсет головы — есть только у idex_probe (`probe.tools[i].z_offset`). */
  running: number | null;
  /** Что стоит в очереди SAVE_CONFIG, или null. */
  staged: number | null;
}

/** Сырые ответы принтера, из которых решается сохранение. */
export interface Snapshot {
  /** Имена команд из `/printer/gcode/help`; null — список не получили. */
  commands: readonly string[] | null;
  /** `configfile.settings`. */
  settings: unknown;
  /** `configfile.save_config_pending_items`. */
  pending: unknown;
  /** Статус объекта `probe`; null или `{}`, когда щупа нет. */
  probe: unknown;
}

export interface PlanOptions {
  /**
   * idex_probe без `IDEX_PROBE_STAGE_Z_OFFSET` (модуль до 1.2.0).
   *
   * false (по умолчанию) — головы остаются целями постановки, а её закрывает
   * «модуль устарел». true — сохранять старым `Z_OFFSET_APPLY_PROBE` модуля в
   * ту голову, куда он пишет. Эта команда меняет и рабочий офсет: второе
   * нажатие ловит только запрет running-changed, а печать, начатая до записи,
   * получит поправку дважды.
   */
  legacyIdexApply?: boolean;
}

export type Plan =
  | { kind: 'unsupported' }
  | { kind: 'ready'; method: Method; targets: Target[] };

export const STAGE_COMMAND = 'IDEX_PROBE_STAGE_Z_OFFSET';
export const APPLY_PROBE_COMMAND = 'Z_OFFSET_APPLY_PROBE';
export const APPLY_ENDSTOP_COMMAND = 'Z_OFFSET_APPLY_ENDSTOP';

const IDEX_SECTION = 'idex_probe';
const ENDSTOP_SECTION = 'stepper_z';
const ENDSTOP_OPTION = 'position_endstop';
/** Стоковые щупы — когда статус `probe` не назвал свою секцию. */
const STOCK_PROBE_SECTIONS = ['probe', 'bltouch', 'smart_effector'] as const;
const VIRTUAL_ENDSTOP = 'probe:z_virtual_endstop';
const TOOLS: readonly Tool[] = [0, 1];

const asTool = (v: unknown): Tool | null => (v === 0 || v === 1 ? v : null);

function makeTarget(fields: Omit<Target, 'key' | 'staged'>, pending: unknown): Target {
  return {
    key: `${fields.section}.${fields.option}`,
    ...fields,
    staged: pendingValue(pending, fields.section, fields.option),
  };
}

/** Рабочие офсеты голов из статуса idex_probe: `tools: [{index, z_offset}]`. */
function runningOffsets(probe: unknown): Map<number, number> {
  const tools = asRecord(probe)?.tools;
  if (!Array.isArray(tools)) return new Map();
  return new Map(
    tools.flatMap((tool): Array<[number, number]> => {
      const rec = asRecord(tool);
      const index = asNumber(rec?.index);
      const z = asNumber(rec?.z_offset);
      return index === null || z === null ? [] : [[index, z]];
    }),
  );
}

/** Головы idex_probe, у которых в конфиге есть свой z_offset. */
function idexTargets(
  idex: Record<string, unknown>,
  snapshot: Snapshot,
  method: Method,
  tools: readonly Tool[],
): Target[] {
  const running = runningOffsets(snapshot.probe);
  return tools.flatMap((tool) => {
    const option = `probe${tool}_z_offset`;
    const configured = asNumber(idex[option]);
    if (configured === null) return [];
    const fields = { method, tool, section: IDEX_SECTION, option, configured, running: running.get(tool) ?? null };
    return [makeTarget(fields, snapshot.pending)];
  });
}

/**
 * Голова, в которую пишет `Z_OFFSET_APPLY_PROBE` старого idex_probe: активная,
 * а если модуль её не определил — `default_tool` (`_active_tool_or_default`).
 */
function legacyIdexTool(probe: unknown): Tool | null {
  const status = asRecord(probe);
  return asTool(status?.active_tool) ?? asTool(status?.default_tool);
}

/** Секция щупа: её называет статус `probe`; без имени — стоковая, что есть в конфиге. */
function probeSection(settings: Record<string, unknown>, probe: unknown): string | null {
  const name = asRecord(probe)?.name;
  if (typeof name === 'string' && name !== '') return name;
  return STOCK_PROBE_SECTIONS.find((s) => settingsSection(settings, s)?.z_offset !== undefined) ?? null;
}

function probeTargets(settings: Record<string, unknown>, snapshot: Snapshot, options: PlanOptions): Target[] {
  const section = probeSection(settings, snapshot.probe) ?? 'probe';
  if (section.toLowerCase() === IDEX_SECTION) {
    const idex = settingsSection(settings, IDEX_SECTION);
    const tool = legacyIdexTool(snapshot.probe);
    return options.legacyIdexApply && idex && tool !== null ? idexTargets(idex, snapshot, 'probe', [tool]) : [];
  }
  const configured = asNumber(settingsSection(settings, section)?.z_offset);
  return [makeTarget({ method: 'probe', tool: null, section, option: 'z_offset', configured, running: null }, snapshot.pending)];
}

function endstopTargets(settings: Record<string, unknown>, snapshot: Snapshot): Target[] {
  const configured = asNumber(settingsSection(settings, ENDSTOP_SECTION)?.[ENDSTOP_OPTION]);
  const fields = { method: 'endstop' as const, tool: null, section: ENDSTOP_SECTION, option: ENDSTOP_OPTION, configured, running: null };
  return [makeTarget(fields, snapshot.pending)];
}

/**
 * Обычная команда — та, что у принтера есть. Список команд не пришёл — по
 * конфигу, как их регистрирует Klipper: APPLY_PROBE вместе со щупом,
 * APPLY_ENDSTOP при `position_endstop` оси Z. Есть обе — туда, чем хоумится Z.
 */
function regularMethod(settings: Record<string, unknown>, snapshot: Snapshot): Method | null {
  const { commands } = snapshot;
  const endstopSection = settingsSection(settings, ENDSTOP_SECTION);
  const hasProbe = commands
    ? commands.includes(APPLY_PROBE_COMMAND)
    : probeSection(settings, snapshot.probe) !== null;
  const hasEndstop = commands
    ? commands.includes(APPLY_ENDSTOP_COMMAND)
    : asNumber(endstopSection?.[ENDSTOP_OPTION]) !== null;
  if (hasProbe && hasEndstop) {
    const pin = endstopSection?.endstop_pin;
    return typeof pin === 'string' && pin.includes(VIRTUAL_ENDSTOP) ? 'probe' : 'endstop';
  }
  if (hasProbe) return 'probe';
  if (hasEndstop) return 'endstop';
  return null;
}

/** Куда у этого принтера можно сохранить Z-offset и какой командой. */
export function planSave(snapshot: Snapshot, options: PlanOptions = {}): Plan {
  const settings = asRecord(snapshot.settings);
  if (!settings) return { kind: 'unsupported' };

  const idex = settingsSection(settings, IDEX_SECTION);
  if (idex) {
    const targets = idexTargets(idex, snapshot, 'idex-stage', TOOLS);
    // Список команд не пришёл — версию модуля не узнать, и откат на старую
    // команду был бы догадкой: головы остаются целями постановки.
    const staging =
      snapshot.commands === null || snapshot.commands.includes(STAGE_COMMAND) || !options.legacyIdexApply;
    if (targets.length > 0 && staging) return { kind: 'ready', method: 'idex-stage', targets };
  }

  const method = regularMethod(settings, snapshot);
  if (method === null) return { kind: 'unsupported' };
  const targets = method === 'probe' ? probeTargets(settings, snapshot, options) : endstopTargets(settings, snapshot);
  return targets.length > 0 ? { kind: 'ready', method, targets } : { kind: 'unsupported' };
}

/** Голова по умолчанию — активного экструдера; цель одна — она и есть. */
export function defaultTarget(targets: readonly Target[], activeExtruder: string | null | undefined): Target | null {
  if (targets.length === 1) return targets[0];
  const tool = activeExtruder === 'extruder' ? 0 : activeExtruder === 'extruder1' ? 1 : null;
  return tool === null ? null : targets.find((t) => t.tool === tool) ?? null;
}
