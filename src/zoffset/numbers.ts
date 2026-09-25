/**
 * Числа Z-offset: точность Klipper, округление, сравнение, запись для экрана
 * и то, куда подстройка увела сопло.
 */

/** Klipper пишет три знака — совпадение с точностью до половины последнего. */
export const TOLERANCE_MM = 0.0005;

const MINUS = '−';

/** Куда подстройка увела сопло относительно конфига. */
export type Gap = 'closer' | 'farther' | 'none';

/** Три знака, как пишет Klipper, и без «−0». */
export function roundMm(v: number): number {
  return Number(v.toFixed(3)) || 0;
}

/** Одно ли это число для Klipper. null — «неизвестно»: равно только неизвестному. */
export function sameOffset(a: number | null, b: number | null): boolean {
  if (a === null || b === null) return a === b;
  return Math.abs(a - b) <= TOLERANCE_MM;
}

/** Число конфига с типографским минусом: «−7.890». */
export function formatOffset(v: number): string {
  const text = roundMm(v).toFixed(3);
  return text.startsWith('-') ? `${MINUS}${text.slice(1)}` : text;
}

/** Подстройка → куда ушло сопло. Минус в SET_GCODE_OFFSET приближает сопло к столу. */
export function gapDirection(babystepMm: number): Gap {
  if (babystepMm > TOLERANCE_MM) return 'farther';
  if (babystepMm < -TOLERANCE_MM) return 'closer';
  return 'none';
}
