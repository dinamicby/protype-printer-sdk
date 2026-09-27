/**
 * What the live WebSocket subscription asks for. A value that is not
 * subscribed refreshes only on the 15 s REST heartbeat, so the IDEX T1 part
 * fan must be in it on every printer — including one whose objects.list did
 * not answer.
 */
import {describe, test, expect} from 'vitest';
import {statusSubscription} from '../MoonrakerProvider';

describe('statusSubscription', () => {
  test('always subscribes the part fan and the IDEX T1 part fan', () => {
    const sub = statusSubscription([]);
    expect(sub).toHaveProperty(['fan'], null);
    expect(sub).toHaveProperty(['fan_generic Fan_Tool1'], null);
  });

  test("adds this printer's own heater_generic and fan_generic objects, nothing else", () => {
    const sub = statusSubscription([
      'extruder',
      'heater_generic chamber',
      'fan_generic exhaust',
      'heater_fan hotend_fan',
    ]);
    expect(sub).toHaveProperty(['heater_generic chamber'], null);
    expect(sub).toHaveProperty(['fan_generic exhaust'], null);
    expect(sub).not.toHaveProperty(['heater_fan hotend_fan']);
  });

  test('keeps the fixed set a silent objects.list must not cost', () => {
    expect(Object.keys(statusSubscription([]))).toEqual(
      expect.arrayContaining([
        'print_stats',
        'toolhead',
        'extruder',
        'extruder1',
        'heater_bed',
        'heater_generic Active_Chamber',
        'save_variables',
        'filament_switch_sensor FS1',
        'filament_motion_sensor FS10',
      ]),
    );
  });
});
