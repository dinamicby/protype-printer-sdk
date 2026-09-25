/**
 * Постановка Z-offset в очередь SAVE_CONFIG: во что превратится подстройка,
 * когда ставить нельзя, какой командой и что решает нажатие.
 *
 * Формула одна для всех: новое = с чем Klipper стартовал − подстройка.
 * Подстройка +0.39 — сопло на 0.39 мм дальше от стола, значит z_offset щупа
 * уходит на 0.39 в минус: −7.5 → −7.89. Так считают сток Klipper и idex_probe
 * (`new_z = old_z - offset`). Человек этой формулы не видит — ему показывают
 * готовое «−7.500 → −7.890».
 */
import { gapDirection, roundMm, sameOffset, TOLERANCE_MM } from './numbers';
import { APPLY_ENDSTOP_COMMAND, APPLY_PROBE_COMMAND, STAGE_COMMAND, type Target } from './plan';

export type Block =
  | { reason: 'no-babystep' }
  | { reason: 'not-ready' }
  /** idex_probe не знает команды постановки — модуль до 1.2.0. */
  | { reason: 'module-outdated' }
  /** gcode/help не ответил: модуль, может, и новый — но проверить не удалось. */
  | { reason: 'module-unknown' }
  | { reason: 'running-changed'; configured: number; running: number };

/** Живое состояние принтера на момент решения. */
export interface Live {
  /** `gcode_move.homing_origin[2]`; null — принтер ещё не сообщил. */
  babystepMm: number | null;
  /** `webhooks.state` — ready. */
  klipperReady: boolean;
}

/** Свежее чтение: цели плана и список команд, по которому он решён. */
export interface Fresh {
  targets: readonly Target[];
  commands: readonly string[] | null;
}

/** Решение по нажатию: что ставить в очередь, или почему ничего. */
export type Recheck =
  | { status: 'ok'; target: Target; value: number | null }
  | { status: 'unavailable' }
  | { status: 'blocked'; target: Target; block: Block }
  | { status: 'changed' };

/** Что станет в конфиге: с чем Klipper стартовал − подстройка; null — число посчитает принтер. */
export function plannedOffset(target: Target, babystepMm: number): number | null {
  return target.configured === null ? null : roundMm(target.configured - babystepMm);
}

/** Почему сейчас нельзя ставить в очередь, или null. */
export function stageBlock(target: Target, ctx: Live & { commands: readonly string[] | null }): Block | null {
  if (ctx.babystepMm === null || gapDirection(ctx.babystepMm) === 'none') return { reason: 'no-babystep' };
  if (!ctx.klipperReady) return { reason: 'not-ready' };
  if (target.method === 'idex-stage') {
    // Список команд не пришёл — не гнать человека обновлять модуль, который,
    // может, и новый, и не валить на «принтер не готов», когда Klipper готов.
    if (ctx.commands === null) return { reason: 'module-unknown' };
    if (!ctx.commands.includes(STAGE_COMMAND)) return { reason: 'module-outdated' };
  }
  // Рабочий офсет разошёлся со стартовым — его уже меняли без записи (старый
  // Z_OFFSET_APPLY_PROBE модуля, калибровка). Часть подстройки «вшита», и
  // новый расчёт дал бы двойную поправку.
  const { running, configured } = target;
  if (running !== null && configured !== null && Math.abs(running - configured) > TOLERANCE_MM) {
    return { reason: 'running-changed', configured, running };
  }
  return null;
}

/** Команда постановки. Голове IDEX нужно число; обычные команды Klipper считают его сами. */
export function stageCommand(target: Target, value: number | null): string {
  switch (target.method) {
    case 'idex-stage':
      if (value === null) throw new Error(`${STAGE_COMMAND} требует число`);
      return `${STAGE_COMMAND} TOOL=${target.tool} Z=${value.toFixed(3)}`;
    case 'probe':
      return APPLY_PROBE_COMMAND;
    case 'endstop':
      return APPLY_ENDSTOP_COMMAND;
  }
}

/**
 * Что ставить в очередь по нажатию — по свежему чтению, а не по экрану.
 *
 * Экран мог устареть: полоса киоска висит на главной часами, SAVE_CONFIG из
 * другого клиента меняет «было» у неё за спиной, модуль обновляют или
 * откатывают. Поэтому запреты и число считаются заново; `shown` — цель и
 * число, которые человек видел, нажимая. Разошлось — не шлём ничего: он
 * подтверждал не это.
 */
export function recheckStage(fresh: Fresh | null, shown: { target: Target; value: number | null }, live: Live): Recheck {
  if (fresh === null) return { status: 'unavailable' };
  const target = fresh.targets.find((t) => t.key === shown.target.key);
  if (!target || target.method !== shown.target.method) return { status: 'changed' };
  const { babystepMm, klipperReady } = live;
  if (babystepMm === null) return { status: 'blocked', target, block: { reason: 'no-babystep' } };
  const block = stageBlock(target, { babystepMm, klipperReady, commands: fresh.commands });
  if (block !== null) return { status: 'blocked', target, block };
  const value = plannedOffset(target, babystepMm);
  if (!sameOffset(value, shown.value)) return { status: 'changed' };
  return { status: 'ok', target, value };
}

/** Подстройку поменяли после постановки: какое число встало бы теперь, иначе null. */
export function staleValue(target: Target, babystepMm: number | null): number | null {
  if (target.staged === null || babystepMm === null || gapDirection(babystepMm) === 'none') return null;
  const planned = plannedOffset(target, babystepMm);
  return planned !== null && !sameOffset(planned, target.staged) ? planned : null;
}
