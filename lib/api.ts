import { database } from './db';
import { findWorkspace, type Workspace } from './now';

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

/** Wraps a route under /api/w/[ws]: finds the workspace, answers in JSON, never leaks an error. */
export function route(handler: Handler) {
  return async (request: Request, { params }: { params: Promise<Params> }): Promise<Response> => {
    try {
      const resolved = await params;
      const workspace = await findWorkspace(database(), resolved.ws ?? '');
      if (!workspace) throw new Problem(404, "This workspace doesn't exist or was cleared.");
      const result = await handler({ request, workspace, params: resolved });
      return result instanceof Response ? result : Response.json(result);
    } catch (error) {
      if (error instanceof Problem) return Response.json({ error: error.message }, { status: error.status });
      console.error('Request failed:', error);
      return Response.json({ error: "Backstop couldn't do that. Try again in a moment." }, { status: 500 });
    }
  };
}

export function requireId(value: unknown, what: string): string {
  if (!isId(value)) throw new Problem(404, `There is no such ${what}.`);
  return value;
}

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  const body: unknown = await request.json().catch(() => null);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new Problem(400, 'Expected a JSON object.');
  return body as Record<string, unknown>;
}
