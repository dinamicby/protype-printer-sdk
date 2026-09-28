/**
 * generic-fans — pure helpers for `fan_generic <name>` Klipper objects, and for
 * the config options that decide what any part fan's `speed` reads.
 *
 * A `fan_generic` is a fan G-code drives by name (`SET_FAN_SPEED FAN=<name>`)
 * instead of M106. On Protype's IDEX machines the second head's part fan is
 * one: KlipperModules' `idex_macros` wraps M106 and, while `extruder1` is
 * active, silences `[fan]` (`M106.1 S0`) and drives `fan_generic Fan_Tool1` —
 * so during a T1 print `fan.speed` reads 0 and the live value is here.
 *
 * Not `fans.ts`: ProtypeHubTauri's copy of this SDK already has an
 * `api/fans.ts` with a different model, and the two copies are yet to be
 * reconciled.
 */
import type { FanLimits, GenericFanState } from './types';

const GENERIC_FAN_PREFIX = 'fan_generic ';

/**
 * The IDEX second head's part fan, as KlipperModules names it
 * (`config/idex_fans.cfg`; the M106 wrapper in `idex_macros.cfg` hardcodes the
 * same name). Queried and subscribed on every printer, whatever objects.list
 * says: Moonraker answers an absent object with `{}`, which parses to nothing,
 * so its absence from the status means "this machine has no such fan" — the
 * CD400, an IDEX with one part fan for both heads.
 */
export const TOOL1_PART_FAN = 'fan_generic Fan_Tool1';

/**
 * Klipper's defaults for a fan section that sets neither option. Frozen:
 * `fanLimitsFor` hands it out by reference.
 */
export const DEFAULT_FAN_LIMITS: FanLimits = Object.freeze({ maxPower: 1, offBelow: 0 });

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function isGenericFanKey(key: string): boolean {
  return key.startsWith(GENERIC_FAN_PREFIX) && key.length > GENERIC_FAN_PREFIX.length;
}

/** Bare config name `SET_FAN_SPEED FAN=` wants: "fan_generic Fan_Tool1" → "Fan_Tool1". */
export function genericFanLabel(name: string): string {
  return name.startsWith(GENERIC_FAN_PREFIX) ? name.slice(GENERIC_FAN_PREFIX.length) : name;
}

/** Pick the generic fans out of a printer.objects.list result. */
export function discoverGenericFanObjects(names: string[]): string[] {
  return names.filter(isGenericFanKey);
}

/**
 * The generic fans a status query and a subscription ask for: every one
 * objects.list names, plus {@link TOOL1_PART_FAN} — once. `null` means the
 * list did not answer.
 */
export function genericFansToQuery(objectNames: string[] | null): string[] {
  const found = objectNames ? discoverGenericFanObjects(objectNames) : [];
  return found.includes(TOOL1_PART_FAN) ? found : [...found, TOOL1_PART_FAN];
}

function toRpm(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value);
}

/**
 * Generic fans in a full or partial status object.
 *
 * An object without `speed` is not a reading: a queried but absent object
 * comes back as `{}` (live CD400 answer for `fan_generic Fan_Tool1`), and a
 * 0 % row for a fan the machine does not have would be a lie.
 */
export function parseGenericFans(status: Record<string, unknown>): GenericFanState[] {
  const out: GenericFanState[] = [];
  for (const [key, val] of Object.entries(status)) {
    if (!isGenericFanKey(key) || !isRecord(val) || val.speed === undefined) continue;
    out.push({ name: key, label: genericFanLabel(key), speed: Number(val.speed), rpm: toRpm(val.rpm) });
  }
  return out;
}

/**
 * One WebSocket delta applied to a generic fan. Moonraker sends only what
 * changed, so a field the delta leaves out keeps its previous value.
 *
 * `null` when there is still nothing to show: a fan first seen in a delta
 * without `speed`, or an absent object's `{}`.
 */
export function mergeGenericFan(
  name: string,
  prev: GenericFanState | undefined,
  delta: Record<string, unknown>,
): GenericFanState | null {
  const speed = delta.speed !== undefined ? Number(delta.speed) : prev?.speed;
  if (speed === undefined) return null;
  const rpm = delta.rpm !== undefined ? toRpm(delta.rpm) : (prev?.rpm ?? null);
  return { name, label: genericFanLabel(name), speed, rpm };
}

function fractionOr(value: unknown, fallback: number, isValid: (n: number) => boolean): number {
  return typeof value === 'number' && Number.isFinite(value) && isValid(value) ? value : fallback;
}

/**
 * `max_power` / `off_below` of every commandable part fan (`fan`,
 * `fan_generic *`) in `configfile.settings`, keyed by the section name as
 * settings spell it — lower-cased (`fan_generic fan_tool1`, checked on Fab 1,
 * Fab 2 and CD400), unlike the object name the status reports. Look one up
 * with {@link fanLimitsFor}.
 *
 * A value Klipper itself refuses (`max_power` outside (0, 1], `off_below`
 * outside [0, 1]) or a non-number becomes Klipper's default instead of
 * skewing every reading.
 */
export function fanLimitsFromSettings(settings: Record<string, unknown>): Record<string, FanLimits> {
  const out: Record<string, FanLimits> = {};
  for (const [section, raw] of Object.entries(settings)) {
    const key = section.toLowerCase();
    if ((key !== 'fan' && !isGenericFanKey(key)) || !isRecord(raw)) continue;
    out[key] = {
      maxPower: fractionOr(raw.max_power, DEFAULT_FAN_LIMITS.maxPower, (n) => n > 0 && n <= 1),
      offBelow: fractionOr(raw.off_below, DEFAULT_FAN_LIMITS.offBelow, (n) => n >= 0 && n <= 1),
    };
  }
  return out;
}

/**
 * One fan's limits by its status object name ("fan", "fan_generic Fan_Tool1"),
 * case-insensitively. Limits not read (yet), a failed read or a fan the
 * settings do not list all give Klipper's defaults — the reading taken as is.
 */
export function fanLimitsFor(
  limits: Readonly<Record<string, FanLimits>> | null | undefined,
  objectName: string,
): FanLimits {
  return limits?.[objectName.toLowerCase()] ?? DEFAULT_FAN_LIMITS;
}

/**
 * The share of full power that M106 / SET_FAN_SPEED asked for, from `speed`
 * as the status reports it.
 *
 * Klipper's `fan.py` (`_apply_speed`) zeroes a request below `off_below`, then
 * multiplies it by `max_power`, and `get_status()` reports the product
 * (`last_req_value`) — read on Fab 2's Klipper `ce7002be`. With `max_power:
 * 0.8` a full `M106 S255` reads 0.8; a panel stepping from that would shrink
 * the fan by a fifth on every tap. Clamped to 0..1.
 */
export function commandedFanSpeed(speed: number, limits: FanLimits = DEFAULT_FAN_LIMITS): number {
  const requested = limits.maxPower > 0 ? speed / limits.maxPower : speed;
  return Math.min(1, Math.max(0, requested));
}
