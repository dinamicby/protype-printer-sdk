/**
 * Разбор сырых ответов Moonraker для модели Z-offset. Внутренний модуль:
 * наружу его функции не отдаются.
 */

export const asRecord = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** Настройки Klipper отдаёт числами, очередь SAVE_CONFIG — строками. */
export function asNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string' || v.trim() === '') return null;
  const n = Number(v.trim());
  return Number.isFinite(n) ? n : null;
}

/**
 * Секция `configfile.settings` без оглядки на регистр: статус щупа называет
 * её так, как она написана в конфиге, а ключи настроек Klipper приводит к
 * нижнему.
 */
export function settingsSection(settings: unknown, name: string): Record<string, unknown> | null {
  const all = asRecord(settings);
  if (!all) return null;
  const exact = asRecord(all[name]);
  if (exact) return exact;
  const lower = name.toLowerCase();
  const key = Object.keys(all).find((k) => k.toLowerCase() === lower);
  return key === undefined ? null : asRecord(all[key]);
}

/** Число опции в очереди SAVE_CONFIG; null — опция там не стоит. */
export function pendingValue(pending: unknown, section: string, option: string): number | null {
  return asNumber(asRecord(asRecord(pending)?.[section])?.[option]);
}
