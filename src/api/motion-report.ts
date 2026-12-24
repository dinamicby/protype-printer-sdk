import type { MotionReport } from './types';

/** `undefined` when the payload carries no position: zeros would be a position. */
export function parseMotionReport(raw: unknown): MotionReport | undefined {
  const live = (raw as { live_position?: unknown } | null | undefined)?.live_position;
  if (!Array.isArray(live) || live.length < 3) return undefined;
  const [x, y, z] = live.map(Number);
  return { livePosition: { x, y, z } };
}
