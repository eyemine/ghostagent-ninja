import { NextResponse } from 'next/server';

// pownft atom liveModel proxy with a control bar.
//
// The atom's liveModel (tokenURI → metadata.liveModel) is a self-contained
// 292KB HTML file carrying the generative art + the audio synth (skwid).
// Its ONLY UI is click-driven: first document click = Conduct() (start),
// every later click = quality++ (22050 / 32000 / 44100) + restart.
// It also does not loop — when a track finishes it stays silent.
//
// This route serves the model with an injected control bar that drives the
// model's own globals (skwid.music pause/resume/kill, isFinished) and relays
// document clicks for the quality cycle — visible stop/go + restart controls
// for a player that intentionally has none.
//
// Consumers MUST iframe this with sandbox="allow-scripts allow-popups"
// (NO allow-same-origin): an opaque origin keeps third-party model JS away
// from our cookies/storage. A storage shim guards the model against
// opaque-origin storage access throwing.

const INJECT = `<base href="https://www.pownftmetadata.com/">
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
#bp-ctl {
  position: fixed; bottom: 10px; left: 50%; transform: translateX(-50%);
  z-index: 2147483647; display: flex; gap: 10px; align-items: center;
  background: rgba(10,10,14,.85); border: 1px solid #3a3a44; border-radius: 8px;
  padding: 6px 14px; font: 12px/1 monospace; color: #9a9aa6;
}
#bp-ctl button {
  background: none; border: 1px solid #3a3a44; border-radius: 6px;
  color: #8fd98f; font: 14px/1 monospace; padding: 4px 10px; cursor: pointer;
}
#bp-ctl button:hover { border-color: #8fd98f; }
#bp-ctl .q { font-size: 10px; color: #666; }
</style>`;

const CONTROLS = `<div id="bp-ctl">
  <button id="bp-play" title="start / stop">&#9654;</button>
  <button id="bp-q" title="restart at next audio quality">&#10227; 22k&middot;32k&middot;44k</button>
  <button id="bp-re" title="restart">&#8635;</button>
</div>
<script>
(function () {
  var d = document;
  function docClick() { d.dispatchEvent(new MouseEvent('click', { bubbles: true })); }
  function playing() {
    try { return !!(window.skwid && skwid.music && !skwid.music.isFinished()); }
    catch (e) { return false; }
  }
  var bp = d.getElementById('bp-play');
  function label() { bp.innerHTML = playing() ? '&#9632;' : '&#9654;'; }
  bp.addEventListener('click', function (e) {
    e.stopPropagation();
    try {
      if (!window.skwid || !skwid.music) docClick();
      else if (playing()) skwid.music.pause();
      else { try { skwid.music.resume(); } catch (_) { docClick(); } }
    } catch (_) { docClick(); }
    setTimeout(label, 80);
  });
  d.getElementById('bp-q').addEventListener('click', function (e) {
    e.stopPropagation(); docClick();
  });
  d.getElementById('bp-re').addEventListener('click', function (e) {
    e.stopPropagation();
    try { if (window.skwid && skwid.music) skwid.music.kill(); } catch (_) {}
    docClick();
  });
  setInterval(label, 1500);
})();
</script>`;

export async function GET(
  _req: Request,
  { params }: { params: { id: string } },
) {
  const id = params.id;
  if (!/^\d{1,10}$/.test(id)) {
    return new NextResponse('invalid atom id', { status: 400 });
  }
  try {
    const res = await fetch(`https://www.pownftmetadata.com/l/${id}.html`, {
      next: { revalidate: 86400 },
    });
    if (!res.ok) return new NextResponse('live model unavailable', { status: 502 });
    let html = await res.text();
    if (/<head[^>]*>/i.test(html)) {
      html = html.replace(/<head([^>]*)>/i, `<head$1>\n${INJECT}`);
    } else {
      html = INJECT + html;
    }
    if (/<\/body>/i.test(html)) {
      html = html.replace(/<\/body>/i, `${CONTROLS}\n</body>`);
    } else {
      html += CONTROLS;
    }
    return new NextResponse(html, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'public, max-age=0, s-maxage=86400, stale-while-revalidate=3600',
      },
    });
  } catch {
    return new NextResponse('live model unavailable', { status: 502 });
  }
}
