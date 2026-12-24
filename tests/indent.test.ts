import { expect, test } from 'vitest';
import { indentJson } from '@/lib/indent';
import { SAMPLES } from './indent-samples';

const LIMIT = 300_000;

test.each(SAMPLES)('laid out like JSON.stringify would: %j', (value) => {
  expect(indentJson(JSON.stringify(value), LIMIT)).toEqual({ text: JSON.stringify(value, null, 2), cut: false });
});

test('numbers and escapes stay exactly as they were sent', () => {
  expect(indentJson('{"id":9007199254740993,"price":1.00,"big":1E400,"text":"a\\u0041\\"{,}"}', LIMIT).text).toBe(
    '{\n  "id": 9007199254740993,\n  "price": 1.00,\n  "big": 1E400,\n  "text": "a\\u0041\\"{,}"\n}',
  );
});

test.each(['', 'not json', '{"cut":', 'a=1&b=2'])('text that is not JSON is left alone: %j', (text) => {
  expect(indentJson(text, LIMIT)).toEqual({ text, cut: false });
});

test.each([
  ['arrays', '['.repeat(20_000) + ']'.repeat(20_000)],
  ['objects', '{"a":'.repeat(7_000) + '1' + '}'.repeat(7_000)],
  ['one long string', JSON.stringify({ a: 'x'.repeat(4_000_000) })],
  ['many small values', JSON.stringify(Array.from({ length: 60_000 }, (_, id) => ({ id, name: 'x'.repeat(40), list: [] })))],
  ['not JSON', 'x'.repeat(4_000_000)],
])('stops at the limit, and quickly: %s', (_, body) => {
  const start = performance.now();
  const { text, cut } = indentJson(body, LIMIT);
  expect(performance.now() - start).toBeLessThan(500);
  expect(text.length).toBe(LIMIT);
  expect(cut).toBe(true);
});

test('indents no deeper than 50 levels, and keeps every bracket', () => {
  const { text, cut } = indentJson('['.repeat(200) + ']'.repeat(200), LIMIT);
  expect(cut).toBe(false);
  expect(text.replace(/\s/g, '')).toBe('['.repeat(200) + ']'.repeat(200));
  expect(Math.max(...text.split('\n').map((line) => line.search(/\S/)))).toBe(100);
});
