import { getServerConfig } from '@/lib/server-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Unbuffered SSE passthrough to Twiggy Commerce API's /api/orders/:id/stream.
 * Keeps real-time order status pushed live into Genie chat without proxy buffering.
 */
export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await context.params;
  const auth = req.headers.get('authorization');
  if (!auth) {
    return Response.json({ error: 'UNAUTHORIZED', message: 'Missing bearer token.' }, { status: 401 });
  }

  const { apiUrl } = getServerConfig();
  const upstream = await fetch(`${apiUrl}/api/orders/${encodeURIComponent(id)}/stream`, {
    headers: { Authorization: auth, Accept: 'text/event-stream' },
    cache: 'no-store',
  });

  if (!upstream.ok || !upstream.body) {
    return new Response(await upstream.text(), { status: upstream.status });
  }

  return new Response(upstream.body, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
