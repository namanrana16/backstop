import { database } from '@/lib/db';
import { receive } from '@/lib/engine/receive';

export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const raw = Buffer.from(await request.arrayBuffer());
  const { status, body } = await receive(database(), { token, raw, headers: request.headers });
  return Response.json(body, { status });
}
