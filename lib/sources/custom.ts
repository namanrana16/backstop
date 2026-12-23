import { clean, cleanId, field, noCustomer } from './signature';
import type { SourceAdapter } from './types';

export const custom: SourceAdapter = {
  kind: 'custom',

  // The unguessable address is the only protection.
  verify: () => true,

  describe(body, headers) {
    return {
      id: cleanId(headers.get('idempotency-key')),
      type: clean(field(body, 'type')) ?? 'custom',
      ...noCustomer,
    };
  },

  sign: (_raw, _secret, _now, { id }) => ({ 'idempotency-key': id }),
};
