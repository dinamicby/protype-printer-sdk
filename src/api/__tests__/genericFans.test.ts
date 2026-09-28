/**
 * `fan_generic` helpers and fan limits. On the IDEX Fabs the second head's part
 * fan is `fan_generic Fan_Tool1`: KlipperModules' M106 wrapper silences `[fan]`
 * while T1 prints and drives this one, so a panel reading only `fan` shows the
 * wrong head. Fixtures are the live answers of 2026-09-28.
 */
import { describe, expect, test } from 'vitest';
import {
  DEFAULT_FAN_LIMITS,
  TOOL1_PART_FAN,
  commandedFanSpeed,
  discoverGenericFanObjects,
  fanLimitsFor,
  fanLimitsFromSettings,
  genericFanLabel,
  genericFansToQuery,
  isGenericFanKey,
  mergeGenericFan,
  parseGenericFans,
} from '../generic-fans';

/** Fab 2 objects.list, trimmed to the fan family and the M106 wrapper. */
const FAB2_OBJECTS = [
  'fan',
  'heater_fan hotend_fan',
  'heater_fan hotend_fan1',
  'gcode_macro M106',
  'gcode_macro M107',
  'fan_generic Fan_Tool1',
  'heater_fan Fan_Active_Chamber',
];

/** Fab 1 configfile.settings — section names lower-cased, off_below 0.2 on both part fans. */
const FAB1_SETTINGS: Record<string, unknown> = {
  fan: { max_power: 1.0, kick_start_time: 0.3, off_below: 0.2, cycle_time: 0.0003, pin: 'PD13' },
  'fan_generic fan_tool1': { max_power: 1.0, kick_start_time: 0.3, off_below: 0.2, cycle_time: 0.0003, pin: 'PD12' },
  'heater_fan hotend_fan': { heater: ['extruder'], heater_temp: 50.0, max_power: 1.0, off_below: 0.0, pin: 'Tool_0: PA0' },
  'gcode_macro m106': { rename_existing: 'M106.1', gcode: '' },
};

describe('fan_generic names', () => {
  test('recognises a fan_generic key and its bare name', () => {
    expect(isGenericFanKey('fan_generic Fan_Tool1')).toBe(true);
    expect(isGenericFanKey('fan')).toBe(false);
    expect(isGenericFanKey('heater_fan hotend_fan')).toBe(false);
    expect(isGenericFanKey('fan_generic ')).toBe(false);
    expect(genericFanLabel('fan_generic Fan_Tool1')).toBe('Fan_Tool1');
  });

  test('discovers only fan_generic objects in objects.list', () => {
    expect(discoverGenericFanObjects(FAB2_OBJECTS)).toEqual(['fan_generic Fan_Tool1']);
  });

  test('always asks for the IDEX T1 fan, even when objects.list said nothing', () => {
    expect(genericFansToQuery(null)).toEqual([TOOL1_PART_FAN]);
    expect(genericFansToQuery(['fan', 'extruder'])).toEqual([TOOL1_PART_FAN]);
  });

  test('asks for the T1 fan once when discovery already found it', () => {
    expect(genericFansToQuery(FAB2_OBJECTS)).toEqual([TOOL1_PART_FAN]);
    expect(genericFansToQuery(['fan_generic exhaust'])).toEqual(['fan_generic exhaust', TOOL1_PART_FAN]);
  });
});

describe('parseGenericFans', () => {
  test('reads a fan_generic under its real Klipper name (Fab 2)', () => {
    expect(
      parseGenericFans({
        fan: { speed: 0, rpm: null },
        'fan_generic Fan_Tool1': { speed: 0.6, rpm: null },
        toolhead: { extruder: 'extruder1' },
      }),
    ).toEqual([{ name: 'fan_generic Fan_Tool1', label: 'Fan_Tool1', speed: 0.6, rpm: null }]);
  });

  test('drops an absent object — Moonraker answers it with {} (CD400)', () => {
    expect(parseGenericFans({ fan: { speed: 0, rpm: null }, 'fan_generic Fan_Tool1': {} })).toEqual([]);
  });

  test('keeps a tachometer reading', () => {
    expect(parseGenericFans({ 'fan_generic exhaust': { speed: 1, rpm: 4200 } })[0].rpm).toBe(4200);
  });
});

describe('mergeGenericFan', () => {
  const prev = { name: TOOL1_PART_FAN, label: 'Fan_Tool1', speed: 0.6, rpm: 1500 };

  test('a delta with only speed keeps the previous rpm', () => {
    expect(mergeGenericFan(TOOL1_PART_FAN, prev, { speed: 0.8 })).toEqual({ ...prev, speed: 0.8 });
  });

  test('a delta with only rpm keeps the previous speed', () => {
    expect(mergeGenericFan(TOOL1_PART_FAN, prev, { rpm: null })).toEqual({ ...prev, rpm: null });
  });

  test('a fan first seen needs a speed to count as a reading', () => {
    expect(mergeGenericFan(TOOL1_PART_FAN, undefined, { rpm: 100 })).toBeNull();
    expect(mergeGenericFan(TOOL1_PART_FAN, undefined, {})).toBeNull();
    expect(mergeGenericFan(TOOL1_PART_FAN, undefined, { speed: 0.3 })).toEqual({
      name: TOOL1_PART_FAN,
      label: 'Fan_Tool1',
      speed: 0.3,
      rpm: null,
    });
  });
});

describe('fan limits from configfile.settings', () => {
  test('reads the part fans under the lower-cased section names settings use (Fab 1)', () => {
    expect(fanLimitsFromSettings(FAB1_SETTINGS)).toEqual({
      fan: { maxPower: 1, offBelow: 0.2 },
      'fan_generic fan_tool1': { maxPower: 1, offBelow: 0.2 },
    });
  });

  test('looks a fan up by its status name, case-insensitively', () => {
    const limits = fanLimitsFromSettings(FAB1_SETTINGS);
    expect(fanLimitsFor(limits, 'fan_generic Fan_Tool1')).toEqual({ maxPower: 1, offBelow: 0.2 });
  });

  test('gives Klipper defaults for unread limits and unknown fans', () => {
    expect(fanLimitsFor(null, 'fan')).toEqual(DEFAULT_FAN_LIMITS);
    expect(fanLimitsFor({}, 'fan_generic Fan_Tool1')).toEqual({ maxPower: 1, offBelow: 0 });
  });

  test('replaces a value Klipper would refuse with its default', () => {
    expect(
      fanLimitsFromSettings({
        fan: { max_power: 0, off_below: 1.5 },
        'fan_generic a': { max_power: 'x', off_below: -0.1 },
        'fan_generic b': { max_power: 0.5 },
      }),
    ).toEqual({
      fan: { maxPower: 1, offBelow: 0 },
      'fan_generic a': { maxPower: 1, offBelow: 0 },
      'fan_generic b': { maxPower: 0.5, offBelow: 0 },
    });
  });

  test('hands out frozen defaults — one consumer cannot change them for everyone', () => {
    const limits = fanLimitsFor(null, 'fan');
    expect(limits).toBe(DEFAULT_FAN_LIMITS);
    expect(Object.isFrozen(limits)).toBe(true);
  });
});

describe('commandedFanSpeed', () => {
  test('is the reading as is at max_power 1 — all three machines today', () => {
    expect(commandedFanSpeed(0.6, { maxPower: 1, offBelow: 0.2 })).toBe(0.6);
    expect(commandedFanSpeed(0.6)).toBe(0.6);
  });

  test('undoes max_power: a full M106 S255 at 0.8 reads 0.8 and means 100 %', () => {
    expect(commandedFanSpeed(0.8, { maxPower: 0.8, offBelow: 0 })).toBeCloseTo(1);
    expect(commandedFanSpeed(0.4, { maxPower: 0.5, offBelow: 0 })).toBeCloseTo(0.8);
  });

  test('never reports more than full power', () => {
    expect(commandedFanSpeed(0.9, { maxPower: 0.8, offBelow: 0 })).toBe(1);
  });
});
