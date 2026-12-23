import { route } from '@/lib/api';
import { database } from '@/lib/db';
import { readNow } from '@/lib/now';

export const GET = route(({ workspace }) => readNow(database(), workspace));
