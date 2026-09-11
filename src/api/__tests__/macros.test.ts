import { describe, test, expect } from 'vitest';
import { KLIPPER_DEFAULT_MACRO_DESC, macroDescription, buildMacroList } from '../macros';

describe('macroDescription', () => {
  test('возвращает текст, который Klipper взял из description:', () => {
    const help = { BED_MESH_CALIBRATE: 'Perform Mesh Bed Leveling' };
    expect(macroDescription(help, 'BED_MESH_CALIBRATE')).toBe('Perform Mesh Bed Leveling');
  });

  test('заглушку Klipper описанием не считает', () => {
    // gcode_macro без description: регистрируется с дефолтной строкой.
    // Она не описание, и до UI доезжать не должна.
    const help = { MY_MACRO: KLIPPER_DEFAULT_MACRO_DESC };
    expect(macroDescription(help, 'MY_MACRO')).toBeUndefined();
  });

  test('пустую строку и пробелы описанием не считает', () => {
    expect(macroDescription({ A: '' }, 'A')).toBeUndefined();
    expect(macroDescription({ A: '   ' }, 'A')).toBeUndefined();
  });

  test('обрезает края текста', () => {
    expect(macroDescription({ A: '  Пролив сопла  ' }, 'A')).toBe('Пролив сопла');
  });

  test('ищет по верхнему регистру: Klipper регистрирует команды капсом', () => {
    const help = { CLEAN_NOZZLE: 'Очистка сопла' };
    expect(macroDescription(help, 'clean_nozzle')).toBe('Очистка сопла');
  });

  test('без карты help описания нет, но и падения нет', () => {
    expect(macroDescription(undefined, 'CLEAN_NOZZLE')).toBeUndefined();
  });

  test('незнакомое имя описания не даёт', () => {
    expect(macroDescription({ A: 'текст' }, 'B')).toBeUndefined();
  });
});

describe('buildMacroList', () => {
  const objects = [
    'gcode_macro CLEAN_NOZZLE',
    'gcode_macro BED_MESH_CALIBRATE',
    'extruder',
    'heater_bed',
    'gcode_macro ',
    42,
  ];

  test('берёт только gcode_macro, режет префикс и сортирует по имени', () => {
    expect(buildMacroList(objects).map((m) => m.name)).toEqual([
      'BED_MESH_CALIBRATE',
      'CLEAN_NOZZLE',
    ]);
  });

  test('подставляет описания из help', () => {
    const help = { CLEAN_NOZZLE: 'Очистка сопла', BED_MESH_CALIBRATE: KLIPPER_DEFAULT_MACRO_DESC };
    const byName = Object.fromEntries(buildMacroList(objects, help).map((m) => [m.name, m.description]));
    expect(byName.CLEAN_NOZZLE).toBe('Очистка сопла');
    // Заглушка отброшена — поле остаётся пустым, а не строкой-заглушкой.
    expect(byName.BED_MESH_CALIBRATE).toBeUndefined();
  });

  test('без help список тот же, просто без описаний', () => {
    const list = buildMacroList(objects);
    expect(list).toHaveLength(2);
    expect(list.every((m) => m.description === undefined)).toBe(true);
  });

  test('пустой список объектов даёт пустой список макросов', () => {
    expect(buildMacroList([])).toEqual([]);
  });
});
