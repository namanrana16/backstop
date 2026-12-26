import { database } from './db';
import { readBody } from './engine/receive';
import type { EventMatch } from './events';
import { findWorkspace, type Workspace } from './now';
import { readInstant } from './time';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);

/** A problem worth telling the visitor about, in words they can use. */
export class Problem extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

type Params = Record<string, string>;
type Handler = (context: { request: Request; workspace: Workspace; params: Params }) => Promise<unknown>;

/** What Postgres says to a NUL character, which it takes in no text. Only a hand-made request has one. */
const NUL_REFUSED = '22021';

/** Wraps a route under /api/w/[ws]: finds the workspace, answers in JSON, never leaks an error, is never cached. */
export function route(handler: Handler) {
  return async (request: Request, { params }: { params: Promise<Params> }): Promise<Response> => {
    const response = await answer(handler, request, await params);
    // Secrets and customers. Nothing may stay behind on a shared computer, or after the link was replaced.
    response.headers.set('cache-control', 'no-store');
    return response;
  };
}

async function answer(handler: Handler, request: Request, params: Params): Promise<Response> {
  try {
    requireSameOrigin(request);
    const workspace = await findWorkspace(database(), params.ws ?? '');
    if (!workspace) throw new Problem(404, "This workspace doesn't exist or was cleared.");
    const result = await handler({ request, workspace, params });
    return result instanceof Response ? result : Response.json(result);
  } catch (error) {
    if (error instanceof Problem) return Response.json({ error: error.message }, { status: error.status });
    if ((error as { code?: string }).code === NUL_REFUSED) return Response.json({ error: "We can't read that. It has a character that no text has." }, { status: 400 });
    console.error('Request failed:', nameOf(error));
    return Response.json({ error: "Backstop couldn't do that. Try again in a moment." }, { status: 500 });
  }
}

/** Enough to find the cause. The message of a database error can include the entire offending row, with credentials. */
export function nameOf(error: unknown): string {
  const { name = 'Unknown error', code } = (error ?? {}) as { name?: string; code?: string };
  return code ? `${name} ${code}` : name;
}

export function requireId(value: unknown, what: string): string {
  if (!isId(value)) throw new Problem(404, `There is no such ${what}.`);
  return value;
}

/** CLI clients may omit browser headers. */
export function requireSameOrigin(request: Request) {
  if (request.method === 'GET' || request.method === 'HEAD') return;
  const site = request.headers.get('sec-fetch-site');
  // The browser's own word. Behind a proxy our idea of our address may be wrong, and then every button would answer 403.
  if (site === 'same-origin') return;
  const origin = request.headers.get('origin');
  const expected = new URL(request.url).origin;
  const publicOrigin = URL.parse(process.env.PUBLIC_URL ?? '')?.origin;
  if ((site && site !== 'none') ||
      (origin !== null && origin !== expected && origin !== publicOrigin)) {
    throw new Problem(403, 'Open Backstop directly to do that.');
  }
}

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  const raw = await readBody(request, 16 * 1024);
  if (!raw) throw new Problem(413, 'This request is too large. Keep it under 16 KB.');
  let body: unknown;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new Problem(400, 'Expected a JSON object.');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new Problem(400, 'Expected a JSON object.');
  return body as Record<string, unknown>;
}

export function deliveryVersion(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 100 || value.includes('\0')) {
    throw new Problem(400, 'Refresh the event and check the latest try.');
  }
  return value;
}

/** The search and the times of the Events page. One that can't be read is refused: leaving it out would match more. */
export function readMatch({ q = '', from = '', to = '' }: Record<string, unknown>): EventMatch {
  if (typeof q !== 'string') throw new Problem(400, "We can't read that search.");
  if (q.length > 200) throw new Problem(400, 'Search for up to 200 characters.');
  const time = (value: unknown) => {
    if (value === '') return undefined;
    const instant = readInstant(value);
    if (!instant) throw new Problem(400, "We can't read that time. Pick it again.");
    return instant;
  };
  return { search: q, from: time(from), to: time(to) };
}
