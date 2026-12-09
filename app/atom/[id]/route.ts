import { NextResponse } from 'next/server';

// Minimal pownft atom player: proxies the official atom page and injects CSS
// that isolates the .tokenId-player component (transport controls + generative
// audio). The soundtrack only exists inside their Svelte app — there is no
// embed route and no audio file — so this is the lightest honest player.
//
// Served at /atom/:id so the SPA router sees the path it expects (no history
// rewriting). Consumers MUST iframe this with sandbox="allow-scripts
// allow-popups" (NO allow-same-origin): an opaque origin keeps pownft's JS
// away from our cookies/storage. The localStorage shim below guards the SPA
// against opaque-origin storage access throwing.

const INJECT = (id: string) => `<base href="https://www.pownft.com/">
<script>
try {
  const mem = {};
  const shim = {
    getItem: (k) => (k in mem ? mem[k] : null),
    setItem: (k, v) => { mem[k] = String(v); },
    removeItem: (k) => { delete mem[k]; },
    clear: () => { for (const k in mem) delete mem[k]; },
    key: (i) => Object.keys(mem)[i] ?? null,
    get length() { return Object.keys(mem).length; },
  };
  Object.defineProperty(window, 'localStorage', { value: shim });
  Object.defineProperty(window, 'sessionStorage', { value: shim });
} catch {}
</script>
<style>
html, body { background: #111 !important; margin: 0 !important; }
body * { visibility: hidden !important; }
.tokenId-player, .tokenId-player * { visibility: visible !important; }
.tokenId-player {
  position: fixed !important;
  top: 0 !important; left: 0 !important;
  width: 100% !important;
  z-index: 2147483647 !important;
  background: #111 !important;
}
</style>
<!-- atom ${id} -->`;

export async function GET(
  _req: Request,
  { params }: { params: { id: string } },
) {
  const id = params.id;
  if (!/^\d{1,10}$/.test(id)) {
    return new NextResponse('invalid atom id', { status: 400 });
  }
  try {
    const res = await fetch(`https://www.pownft.com/atom/${id}`, {
      next: { revalidate: 86400 },
    });
    if (!res.ok) return new NextResponse('atom page unavailable', { status: 502 });
    let html = await res.text();
    if (/<head[^>]*>/i.test(html)) {
      html = html.replace(/<head([^>]*)>/i, `<head$1>\n${INJECT(id)}`);
    } else {
      html = INJECT(id) + html;
    }
    return new NextResponse(html, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'public, max-age=0, s-maxage=86400, stale-while-revalidate=3600',
      },
    });
  } catch {
    return new NextResponse('atom page unavailable', { status: 502 });
  }
}
