import type { SourceKind } from '../types';
import { custom } from './custom';
import { github } from './github';
import { shopify } from './shopify';
import { stripe } from './stripe';
import type { SourceAdapter } from './types';

export { clean } from './signature';

export const adapters: Record<SourceKind, SourceAdapter> = { stripe, shopify, github, custom };
