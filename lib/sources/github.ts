import { clean, cleanId, hmac, noCustomer, safeEqual } from './signature';
import type { SourceAdapter } from './types';

const signature = (secret: string, raw: Buffer) => `sha256=${hmac(secret, raw, 'hex')}`;

export const github: SourceAdapter = {
  kind: 'github',

  verify({ raw, headers }, secret) {
    const header = headers.get('x-hub-signature-256');
    if (!secret || !header) return false;
    return safeEqual(header, signature(secret, raw));
  },

  describe(_body, headers) {
    return {
      id: cleanId(headers.get('x-github-delivery')),
      type: clean(headers.get('x-github-event')) ?? 'unknown',
      ...noCustomer,
    };
  },

  sign(raw, secret, _now, { id, type }) {
    return {
      'x-github-event': type,
      'x-github-delivery': id,
      ...(secret ? { 'x-hub-signature-256': signature(secret, raw) } : {}),
    };
  },
};
