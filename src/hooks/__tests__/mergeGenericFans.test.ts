/**
 * WebSocket merge for `fan_generic` objects. The IDEX second head's part fan
 * (`fan_generic Fan_Tool1`) is one: while T1 prints the kiosk's fan tile reads
 * it, and once the socket is up these deltas ARE its live value — the REST
 * poll backs off to a 15 s heartbeat.
 */
import {describe, test, expect} from 'vitest';
import {mergeStatusUpdate} from '../MoonrakerProvider';
import type {PrinterStatus} from '../../api/types';

const T1_FAN = {name: 'fan_generic Fan_Tool1', label: 'Fan_Tool1', speed: 0.6, rpm: null};

function baseStatus(): PrinterStatus {
  return {
    klipperState: 'ready',
    printStats: {state: 'printing', filename: '', totalDuration: 0, printDuration: 0, filamentUsed: 0, message: '', info: {totalLayer: null, currentLayer: null}},
    temperatures: {extruder: null, extruder1: null, heaterBed: null, heaterChamber: null, dryingChamber1: null, dryingChamber2: null, dryingChamber3: null, dryingChamber4: null, genericHeaters: [], bedGlass: null},
    toolhead: {position: {x: 0, y: 0, z: 0, e: 0}, homed: [true, true, true], maxVelocity: 0, maxAccel: 0, printTime: 0, estimatedPrintTime: 0, activeExtruder: 'extruder1', axisMinimum: null, axisMaximum: null},
    virtualSdCard: {filePath: '', progress: 0, isActive: true, filePosition: 0, fileSize: 0},
    displayStatus: {progress: 0, message: ''},
    gcodeMove: {speedFactor: 1, extrudeFactor: 1, speed: 0},
    fan: {speed: 0, rpm: null},
    genericFans: [T1_FAN],
    filamentSensors: [],
    saveVariables: {},
    bedMesh: null,
    progress: 0,
    eta: null,
    elapsedSeconds: 0,
    isConnected: true,
  };
}

describe('generic fans over the WebSocket', () => {
  test('updates a known fan by name', () => {
    const next = mergeStatusUpdate(baseStatus(), {'fan_generic Fan_Tool1': {speed: 0.8}});
    expect(next.genericFans).toEqual([{...T1_FAN, speed: 0.8}]);
  });

  test('keeps the fields a delta leaves out', () => {
    const prev = {...baseStatus(), genericFans: [{...T1_FAN, rpm: 1500}]};
    const next = mergeStatusUpdate(prev, {'fan_generic Fan_Tool1': {speed: 0.8}});
    expect(next.genericFans[0].rpm).toBe(1500);
  });

  test('adds a fan first seen in a delta', () => {
    const next = mergeStatusUpdate(baseStatus(), {'fan_generic exhaust': {speed: 1, rpm: null}});
    expect(next.genericFans.map((f) => f.name)).toEqual(['fan_generic Fan_Tool1', 'fan_generic exhaust']);
  });

  test("does not invent a fan from an absent object's {}", () => {
    const prev = {...baseStatus(), genericFans: []};
    const next = mergeStatusUpdate(prev, {'fan_generic Fan_Tool1': {}});
    expect(next.genericFans).toEqual([]);
  });

  test('leaves the fan list reference alone when the delta has no fans', () => {
    const prev = baseStatus();
    const next = mergeStatusUpdate(prev, {print_stats: {state: 'paused'}});
    expect(next.genericFans).toBe(prev.genericFans);
  });

  test('copes with a status built without genericFans (consumers cast fixtures into shape)', () => {
    const {genericFans: _dropped, ...legacy} = baseStatus();
    const next = mergeStatusUpdate(legacy as PrinterStatus, {'fan_generic Fan_Tool1': {speed: 0.5}});
    expect(next.genericFans).toEqual([{...T1_FAN, speed: 0.5}]);
  });
});
