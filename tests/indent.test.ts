import { expect, test } from 'vitest';
import { indentJson } from '@/lib/indent';
import { SAMPLES } from './indent-samples';

test.each(SAMPLES)('laid out like JSON.stringify would: %j', (value) => {
  expect(indentJson(JSON.stringify(value))).toBe(JSON.stringify(value, null, 2));
});

test('numbers and escapes stay exactly as they were sent', () => {
  expect(indentJson('{"id":9007199254740993,"price":1.00,"big":1E400,"text":"a\\u0041\\"{,}"}')).toBe(
    '{\n  "id": 9007199254740993,\n  "price": 1.00,\n  "big": 1E400,\n  "text": "a\\u0041\\"{,}"\n}',
  );
});

test.each(['', 'not json', '{"cut":', 'a=1&b=2'])('text that is not JSON is left alone: %j', (text) => {
  expect(indentJson(text)).toBe(text);
});

test('a 4 MB body takes well under a second', () => {
  const body = JSON.stringify(Array.from({ length: 60_000 }, (_, id) => ({ id, name: 'x'.repeat(40), list: [] })));
  const start = performance.now();
  indentJson(body);
  expect(performance.now() - start).toBeLessThan(1_000);
});
