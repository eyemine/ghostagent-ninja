import { NextResponse } from 'next/server';
import { createHash } from 'node:crypto';

// GET /api/attest/hash?url=<asset-url> → { sha256, bytes, contentType }
//
// Hashes a remote media file for attestation documents (e.g. hashing a chonk's
// released mp3 so the authorship declaration binds to exact content). The host
// allowlist keeps this from becoming an open SSRF proxy.

const ALLOWED_HOSTS = [
  /(^|\.)cdn\.purebpm\.com$/,
  /(^|\.)supabase\.co$/,
  /(^|\.)arweave\.net$/,
  /(^|\.)irys\.xyz$/,
  /(^|\.)pownftmetadata\.com$/,
];

const MAX_BYTES = 25 * 1024 * 1024;

export async function GET(req: Request) {
  const url = new URL(req.url).searchParams.get('url');
  if (!url) return NextResponse.json({ error: 'url required' }, { status: 400 });
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return NextResponse.json({ error: 'invalid url' }, { status: 400 });
  }
  if (target.protocol !== 'https:' || !ALLOWED_HOSTS.some((re) => re.test(target.hostname))) {
    return NextResponse.json({ error: 'host not allowed' }, { status: 403 });
  }
  try {
    const res = await fetch(target, { signal: AbortSignal.timeout(30000) });
    if (!res.ok || !res.body) {
      return NextResponse.json({ error: `fetch failed (${res.status})` }, { status: 502 });
    }
    const hash = createHash('sha256');
    let bytes = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > MAX_BYTES) {
        await reader.cancel();
        return NextResponse.json({ error: 'file too large' }, { status: 413 });
      }
      hash.update(value);
    }
    return NextResponse.json({
      sha256: `0x${hash.digest('hex')}`,
      bytes,
      contentType: res.headers.get('content-type'),
    }, { headers: { 'cache-control': 'public, max-age=86400' } });
  } catch {
    return NextResponse.json({ error: 'fetch failed' }, { status: 502 });
  }
}
