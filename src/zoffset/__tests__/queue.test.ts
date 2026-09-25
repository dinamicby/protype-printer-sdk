/**
 * Очередь SAVE_CONFIG: стоит ли в ней наше число, что ещё запишется вместе с
 * ним и с чем сверить конфиг после записи.
 *
 * «Готово» говорится только по очереди: ответ на G-code может не дойти, а
 * команда — выполниться позже (мьютекс занят нагревом). Команды абсолютные,
 * поэтому очередь читается без гаданий, а повтор ничего не удваивает.
 */
import { describe, expect, test } from 'vitest';
import {
  isStaged,
  otherPendingSections,
  pendingSignature,
  pendingTargets,
  stagedFor,
  unmetExpectations,
  writeExpectations,
} from '..';
import { fab1, qidi, targetOf, targetsOf } from './printers';

const T1_QUEUE = { idex_probe: { probe1_z_offset: '-8.101' } };

describe('isStaged — наше ли число в очереди', () => {
  const T1 = targetOf(fab1(), 1);

  test('очередь отдаёт строки — сверяем как числа, с точностью до половины знака', () => {
    expect(isStaged(T1_QUEUE, T1, -8.101)).toBe(true);
    expect(isStaged(T1_QUEUE, T1, -8.1014)).toBe(true);
    expect(isStaged(T1_QUEUE, T1, -8.102)).toBe(false);
    expect(stagedFor(T1_QUEUE, T1)).toBe(-8.101);
  });

  test('в очереди соседняя голова — наша не стоит', () => {
    expect(isStaged(T1_QUEUE, targetOf(fab1(), 0), -8.101)).toBe(false);
  });

  test('очередь пуста или не пришла — не засчитано', () => {
    expect(isStaged({}, T1, -8.101)).toBe(false);
    expect(isStaged(null, T1, -8.101)).toBe(false);
  });

  test('число не знали заранее — достаточно, что опция встала в очередь', () => {
    const probe = targetOf(qidi({ settings: {} }));

    expect(isStaged({ probe_air: { z_offset: '-0.150' } }, probe, null)).toBe(true);
    expect(isStaged({}, probe, null)).toBe(false);
  });
});

describe('pendingTargets — о чём напоминать', () => {
  test('только о новых числах: то же, что в конфиге, — не новость', () => {
    const targets = targetsOf(
      fab1({ pending: { idex_probe: { probe0_z_offset: '-7.640', probe1_z_offset: '-8.101' } } }),
    );

    expect(pendingTargets(targets).map((t) => t.tool)).toEqual([1]);
  });

  test('числа в конфиге нет — любое число в очереди новое', () => {
    const targets = targetsOf(qidi({ settings: {}, pending: { probe_air: { z_offset: '-0.150' } } }));

    expect(pendingTargets(targets)).toHaveLength(1);
  });
});

describe('pendingSignature — подпись очереди для «Позже»', () => {
  const sign = (pending: unknown) => pendingSignature(targetsOf(fab1({ pending })));

  test('меняется вместе с числом', () => {
    expect(sign({ idex_probe: { probe1_z_offset: '-8.101' } })).not.toBe(
      sign({ idex_probe: { probe1_z_offset: '-8.130' } }),
    );
  });

  test('ключ и число в три знака; очереди нет — пустая', () => {
    expect(sign({ idex_probe: { probe1_z_offset: '-8.1' } })).toBe('idex_probe.probe1_z_offset=-8.100');
    expect(sign({})).toBe('');
  });
});

describe('otherPendingSections — что SAVE_CONFIG запишет вместе с нашим', () => {
  test('карта стола попадает, наши опции нет; удаление секции — тоже запись', () => {
    const pending = { ...T1_QUEUE, bed_mesh: { version: '1' }, 'bed_mesh default': null };

    expect(otherPendingSections(pending, targetsOf(fab1({ pending })))).toEqual(['bed_mesh', 'bed_mesh default']);
  });

  test('чужая опция в нашей секции — секция чужая', () => {
    const pending = { idex_probe: { probe1_z_offset: '-8.101', speed: '5' } };

    expect(otherPendingSections(pending, targetsOf(fab1({ pending })))).toEqual(['idex_probe']);
  });
});

describe('ожидания записи', () => {
  test('очередь плюс только что поставленное', () => {
    const targets = targetsOf(fab1({ pending: { idex_probe: { probe0_z_offset: '-8.040' } } }));

    expect(writeExpectations(targets, { target: targets[1], value: -8.101 })).toEqual([
      { target: targets[0], value: -8.04 },
      { target: targets[1], value: -8.101 },
    ]);
  });

  test('только что поставленное заменяет свою же голову из очереди', () => {
    const targets = targetsOf(fab1({ pending: { idex_probe: { probe1_z_offset: '-8.000' } } }));

    expect(writeExpectations(targets, { target: targets[1], value: -8.101 })).toEqual([
      { target: targets[1], value: -8.101 },
    ]);
  });

  test('несбывшееся ожидание видно', () => {
    const expected = [{ target: targetOf(fab1(), 1), value: -8.101 }];

    expect(unmetExpectations({ idex_probe: { probe1_z_offset: -7.711 } }, expected)).toEqual(expected);
    expect(unmetExpectations({ idex_probe: { probe1_z_offset: -8.101 } }, expected)).toEqual([]);
    expect(unmetExpectations(null, expected)).toEqual(expected);
  });

  test('секция в статусе щупа и в настройках в разном регистре — всё равно сверяется', () => {
    const expected = [{ target: targetOf(qidi({ probe: { name: 'Probe_Air' } })), value: -0.15 }];

    expect(unmetExpectations({ probe_air: { z_offset: -0.15 } }, expected)).toEqual([]);
  });
});
