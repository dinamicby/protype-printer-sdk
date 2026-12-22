import { expect, test } from 'vitest';
import { connectedAfterPoll } from './MoonrakerProvider';

test('успешный опрос — связь есть и без сокета', () => {
  expect(connectedAfterPoll(null, false)).toBe(true);
});

test.each(['timeout', 'transport'] as const)('%s: связь держит только живой сокет', (failure) => {
  expect(connectedAfterPoll(failure, true)).toBe(true);
  expect(connectedAfterPoll(failure, false)).toBe(false);
});

test('Klipper мёртв, плата отвечает отказом — живой сокет этого не прикрывает', () => {
  expect(connectedAfterPoll('rejected', true)).toBe(false);
});
