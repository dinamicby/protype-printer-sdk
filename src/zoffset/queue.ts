/**
 * Очередь SAVE_CONFIG: стоит ли в ней наше число, о чём напоминать, что ещё
 * запишется вместе с ним и с чем сверить конфиг после записи.
 *
 * «Готово» говорится только по очереди: ответ на G-code может не дойти, а
 * команда — выполниться позже (мьютекс занят нагревом).
 */
import { sameOffset } from './numbers';
import type { Target } from './plan';
import { asNumber, asRecord, pendingValue, settingsSection } from './read';

/** Цель, у которой в очереди стоит число. */
export type StagedTarget = Target & { staged: number };

/** Что должно оказаться в конфиге после SAVE_CONFIG. */
export interface Expectation {
  target: Target;
  value: number;
}

/** Что сейчас стоит в очереди для этой цели. */
export function stagedFor(pending: unknown, target: Target): number | null {
  return pendingValue(pending, target.section, target.option);
}

/** В очереди наше число? null — число не знали заранее: достаточно, что опция встала. */
export function isStaged(pending: unknown, target: Target, value: number | null): boolean {
  const staged = stagedFor(pending, target);
  return staged !== null && (value === null || sameOffset(staged, value));
}

/**
 * Цели, у которых в очереди новое число, — о них напоминают. Числа в конфиге
 * нет — любое число в очереди новое (`sameOffset` с неизвестным не равен).
 */
export function pendingTargets(targets: readonly Target[]): StagedTarget[] {
  return targets.filter((t): t is StagedTarget => t.staged !== null && !sameOffset(t.staged, t.configured));
}

/** Подпись очереди для «Позже»: другое число в очереди — снова напомнить. */
export function pendingSignature(targets: readonly Target[]): string {
  return pendingTargets(targets)
    .map((t) => `${t.key}=${t.staged.toFixed(3)}`)
    .sort()
    .join('|');
}

/** Прочие секции очереди: SAVE_CONFIG запишет их вместе с нашим числом. */
export function otherPendingSections(pending: unknown, targets: readonly Target[]): string[] {
  const ours = new Set(targets.map((t) => t.key));
  return Object.entries(asRecord(pending) ?? {})
    .filter(([section, options]) => {
      const opts = asRecord(options);
      // null — секцию удаляют (например, профиль сетки): это тоже запись.
      return opts === null || Object.keys(opts).some((option) => !ours.has(`${section}.${option}`));
    })
    .map(([section]) => section)
    .sort();
}

/** Что сверить после SAVE_CONFIG: всё наше из очереди плюс только что поставленное. */
export function writeExpectations(targets: readonly Target[], just?: Expectation): Expectation[] {
  const queued = pendingTargets(targets)
    .filter((t) => !just || t.key !== just.target.key)
    .map((t) => ({ target: t, value: t.staged }));
  return just ? [...queued, { target: just.target, value: just.value }] : queued;
}

/** Что из ожидаемого в настройках так и не появилось. */
export function unmetExpectations(settings: unknown, expectations: readonly Expectation[]): Expectation[] {
  return expectations.filter((e) => {
    const actual = asNumber(settingsSection(settings, e.target.section)?.[e.target.option]);
    return actual === null || !sameOffset(actual, e.value);
  });
}
