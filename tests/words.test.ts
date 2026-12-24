import { expect, test } from 'vitest';
import { typeName } from '@/lib/words';

test('known types get a name people use', () => {
  expect(typeName('payment_intent.succeeded')).toBe('Payment');
});

test.each(['invoice.paid', '', '__proto__', 'constructor', 'toString', 'hasOwnProperty'])('any other type keeps its own name: %j', (type) => {
  expect(typeName(type)).toBe(type);
});
