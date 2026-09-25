/**
 * Модель доступна клиентам из корня SDK одним пространством имён — киоск,
 * хаб и мобилка импортируют одно и то же, а не каждый свою копию.
 */
import { describe, expect, test } from 'vitest';
import { zOffset } from '../..';

describe('zOffset из корня SDK', () => {
  test('модель и команды на месте', () => {
    expect(typeof zOffset.planSave).toBe('function');
    expect(typeof zOffset.recheckStage).toBe('function');
    expect(typeof zOffset.isStaged).toBe('function');
    expect(zOffset.STAGE_COMMAND).toBe('IDEX_PROBE_STAGE_Z_OFFSET');
    expect(zOffset.APPLY_PROBE_COMMAND).toBe('Z_OFFSET_APPLY_PROBE');
    expect(zOffset.APPLY_ENDSTOP_COMMAND).toBe('Z_OFFSET_APPLY_ENDSTOP');
    expect(zOffset.TOLERANCE_MM).toBe(0.0005);
  });
});
