/**
 * Макросы Klipper: разбор `/printer/objects/list` и описаний из
 * `/printer/gcode/help`.
 *
 * Чистые функции, без сети — MoonrakerClient только подаёт им сырые ответы.
 */
import type { GcodeMacro } from './types';

const OBJECT_PREFIX = 'gcode_macro ';

/**
 * Строка, под которой Klipper регистрирует `gcode_macro` без `description:`
 * (`klippy/extras/gcode_macro.py`). Это не описание, а отсутствие описания:
 * показать её пользователю — значит соврать, что подсказка есть.
 *
 * Отбрасывание живёт ТОЛЬКО здесь. Потребители получают description уже либо
 * настоящим, либо undefined, и про эту строку ничего не знают: две копии
 * проверки разойдутся, когда дефолт в Klipper изменится.
 */
export const KLIPPER_DEFAULT_MACRO_DESC = 'G-Code macro';

/** Описание одного макроса, или undefined — если Klipper сказать нечего. */
export function macroDescription(
  help: Record<string, string> | undefined,
  name: string,
): string | undefined {
  const raw = help?.[name.toUpperCase()];
  if (typeof raw !== 'string') return undefined;
  const text = raw.trim();
  if (!text || text === KLIPPER_DEFAULT_MACRO_DESC) return undefined;
  return text;
}

/** Список макросов из ответа objects/list, с описаниями из gcode/help. */
export function buildMacroList(
  objects: unknown[],
  help?: Record<string, string>,
): GcodeMacro[] {
  return objects
    .filter((o): o is string => typeof o === 'string' && o.startsWith(OBJECT_PREFIX))
    .map((o) => o.slice(OBJECT_PREFIX.length).trim())
    .filter((name) => name.length > 0)
    .sort((a, b) => a.localeCompare(b))
    .map((name) => {
      const description = macroDescription(help, name);
      return description ? { name, description } : { name };
    });
}
