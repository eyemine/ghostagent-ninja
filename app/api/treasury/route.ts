/// GET /api/treasury?agent=<name>
///
/// List an agent's provisioned treasuries across chains. Read-only; backed by
/// the worker KV index written at provision time (see provision-treasury.ts).
/// kvGet is a public worker action — treasury addresses are not secret.

import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

const WORKER_URL =
  process.env.NFTMAIL_WORKER_URL ||
  'https://nftmail-email-worker.richard-159.workers.dev';

async function kvGet(key: string): Promise<unknown | null> {
  const res = await fetch(WORKER_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'kvGet', key }),
    cache: 'no-store',
  });
  const data = await res.json() as { value?: string };
  if (!data.value) return null;
  try { return JSON.parse(data.value); } catch { return data.value; }
}

export async function GET(req: NextRequest) {
  const agent = req.nextUrl.searchParams.get('agent')?.toLowerCase().trim();
  if (!agent) {
    return NextResponse.json({ error: 'Missing ?agent=' }, { status: 400 });
  }
  try {
    const index = await kvGet(`treasuries:${agent}`) as { chainId: number; safeAddress: string }[] | null;
    if (!index || index.length === 0) {
      return NextResponse.json({ agent, treasuries: [] });
    }
    const records = await Promise.all(
      index.map(t => kvGet(`treasury:${agent}:${t.chainId}`)),
    );
    return NextResponse.json({ agent, treasuries: records.filter(Boolean) });
  } catch (err: unknown) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Worker lookup failed' },
      { status: 502 },
    );
  }
}
