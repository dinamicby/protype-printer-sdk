/**
 * useMotion — toolhead motion controls and position tracking.
 *
 * Provides jog (relative move), home, position readout, speed/flow
 * overrides, and emergency stop.
 *
 * Usage:
 *   const { position, jog, home, emergencyStop } = useMotion();
 *   await jog({ x: 10 });      // move X +10mm
 *   await home('x', 'y');       // home X and Y
 */
import { useMemo, useCallback } from 'react';
import { useMoonraker } from './MoonrakerProvider';
import type { ApiResult, Position } from '../api/types';

/**
 * Pure `isHomed` computation, extracted for direct unit testing.
 * `homed` is the `[x, y, z]` boolean tuple written by the status parser
 * (see `moonraker-client.ts`); all three must be true.
 */
export function computeIsHomed(homed: readonly boolean[] | undefined): boolean {
  return (homed?.length ?? 0) === 3 && (homed as boolean[]).every(Boolean);
}

export interface MotionValue {
  /** Current toolhead position */
  position: Position;

  // ─── Jog Controls ─────────────────────────────────
  /** Relative move (G91 + G1) */
  jog: (params: JogParams) => Promise<void>;
  /** Absolute move (G90 + G1) */
  moveTo: (params: JogParams) => Promise<void>;

  // ─── Homing ───────────────────────────────────────
  /** Home specified axes (or all if none specified) */
  home: (...axes: ('x' | 'y' | 'z')[]) => Promise<void>;
  /** Whether printer is homed (from Klipper status) */
  isHomed: boolean;

  // ─── Emergency ────────────────────────────────────
  /** Emergency stop (M112) */
  emergencyStop: () => Promise<ApiResult<void>>;
  /** Firmware restart */
  firmwareRestart: () => Promise<void>;
  /** Disable steppers */
  disableSteppers: () => Promise<void>;

  // ─── Speed / Flow ─────────────────────────────────
  /** Set speed override factor (100 = normal) */
  setSpeedFactor: (percent: number) => Promise<void>;
  /** Set extrusion flow factor (100 = normal) */
  setFlowFactor: (percent: number) => Promise<void>;

  // ─── Fan ──────────────────────────────────────────
  /** Set part cooling fan speed (M106), 0..100 percent. 0 sends M107. */
  setFanSpeed: (percent: number) => Promise<void>;
}

export interface JogParams {
  x?: number;
  y?: number;
  z?: number;
  /** Feed rate in mm/min */
  speed?: number;
}

export function useMotion(): MotionValue {
  const { status, client } = useMoonraker();

  const position: Position = useMemo(
    () =>
      status?.toolhead?.position ?? { x: 0, y: 0, z: 0, e: 0 },
    [status?.toolhead?.position],
  );

  const isHomed = useMemo(
    () => computeIsHomed(status?.toolhead?.homed),
    [status?.toolhead?.homed],
  );

  const jog = useCallback(
    async (params: JogParams) => {
      const speed = params.speed ?? 3000;
      await client.moveRelative({
        x: params.x,
        y: params.y,
        z: params.z,
        speed,
      });
    },
    [client],
  );

  const moveTo = useCallback(
    async (params: JogParams) => {
      const speed = params.speed ?? 3000;
      await client.moveAbsolute({
        x: params.x,
        y: params.y,
        z: params.z,
        speed,
      });
    },
    [client],
  );

  const home = useCallback(
    async (...axes: ('x' | 'y' | 'z')[]) => {
      await client.home(axes.length > 0 ? axes : undefined);
    },
    [client],
  );

  // Исход отдаём вызывающему: недошедшую остановку оператор обязан увидеть.
  const emergencyStop = useCallback(() => client.emergencyStop(), [client]);

  const firmwareRestart = useCallback(async () => {
    await client.firmwareRestart();
  }, [client]);

  const disableSteppers = useCallback(async () => {
    await client.sendGcode('M84');
  }, [client]);

  const setSpeedFactor = useCallback(
    async (percent: number) => {
      await client.sendGcode(`M220 S${Math.round(percent)}`);
    },
    [client],
  );

  const setFlowFactor = useCallback(
    async (percent: number) => {
      await client.sendGcode(`M221 S${Math.round(percent)}`);
    },
    [client],
  );

  const setFanSpeed = useCallback(
    async (percent: number) => {
      const clamped = Math.max(0, Math.min(100, percent));
      if (clamped === 0) {
        await client.sendGcode('M107');
      } else {
        const s = Math.round((clamped / 100) * 255);
        await client.sendGcode(`M106 S${s}`);
      }
    },
    [client],
  );

  return {
    position,
    jog,
    moveTo,
    home,
    isHomed,
    emergencyStop,
    firmwareRestart,
    disableSteppers,
    setSpeedFactor,
    setFlowFactor,
    setFanSpeed,
  };
}
