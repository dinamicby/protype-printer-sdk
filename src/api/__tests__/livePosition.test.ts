/**
 * motion_report.live_position — где голова сейчас, пока она едет.
 *
 * `gcode_move.gcode_position` и `toolhead.position` — цель принятой команды:
 * при шаге они прыгают в конец хода сразу, а при хоуме и касании щупом стоят
 * до самого конца. Живую позицию Klipper отдаёт отдельным объектом, и брать её
 * надо обоими путями: поле, разобранное только в WebSocket, стирает REST-снимок.
 */
import {afterEach, describe, test, expect, vi} from 'vitest';
import {MoonrakerClient} from '../moonraker-client';
import {mergeStatusUpdate, statusSubscription} from '../../hooks/MoonrakerProvider';
import type {PrinterStatus} from '../types';

function makeClient() {
  return new MoonrakerClient({baseUrl: 'http://localhost:7125', mode: 'local'});
}

function parse(objects: Record<string, unknown>): PrinterStatus {
  return (makeClient() as unknown as {
    parsePrinterStatus: (o: Record<string, unknown>) => PrinterStatus;
  }).parsePrinterStatus(objects);
}

afterEach(() => vi.unstubAllGlobals());

describe('живая позиция', () => {
  test('REST-снимок разбирает live_position и машинную позицию gcode_move', () => {
    const status = parse({
      motion_report: {live_position: [200, 200, 57.5, 12]},
      gcode_move: {position: [200, 200, 149.28, 0], gcode_position: [200, 200, 150, 0]},
    });
    expect(status.motionReport?.livePosition).toEqual({x: 200, y: 200, z: 57.5});
    expect(status.gcodeMove.position).toEqual({x: 200, y: 200, z: 149.28, e: 0});
  });

  test('принтер без motion_report — поля нет, а не нули', () => {
    const status = parse({gcode_move: {speed_factor: 1}, motion_report: {}});
    expect(status.motionReport).toBeUndefined();
    expect(status.gcodeMove.position).toBeUndefined();
  });

  test('WebSocket обновляет обе позиции и не теряет их на чужом обновлении', () => {
    const start = parse({
      motion_report: {live_position: [200, 200, 50, 0]},
      gcode_move: {position: [200, 200, 50, 0], gcode_position: [200, 200, 50, 0]},
    });
    const moving = mergeStatusUpdate(start, {
      gcode_move: {position: [200, 200, 150, 0], gcode_position: [200, 200, 150, 0]},
      motion_report: {live_position: [200, 200, 52.5, 0]},
    });
    expect(moving.motionReport?.livePosition).toEqual({x: 200, y: 200, z: 52.5});
    expect(moving.gcodeMove.position?.z).toBe(150);

    const heat = mergeStatusUpdate(moving, {extruder: {temperature: 25}});
    expect(heat.motionReport).toBe(moving.motionReport);
    expect(heat.gcodeMove.position?.z).toBe(150);
  });

  test('подписка просит только live_position', () => {
    expect(statusSubscription([])).toHaveProperty(['motion_report'], ['live_position']);
  });

  test('REST-запрос просит live_position, иначе снимок стирал бы поле раз в 15 с', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      urls.push(String(url));
      return new Response(JSON.stringify({result: {objects: [], status: {}}}), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      });
    }));
    await makeClient().getPrinterStatus();
    const query = urls.find((u) => u.includes('/printer/objects/query'));
    expect(query).toMatch(/[?&]motion_report=live_position(&|$)/);
  });
});
