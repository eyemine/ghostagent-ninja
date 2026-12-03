/**
 * attest.ghostagent.xyz — static, IPFS-native attestation client.
 *
 * Everything runs in the browser: document build, EIP-712 sign, signature
 * verify (EOA + ERC-1271), on-chain anchor (the user's own wallet sends the
 * calldata self-send — no relayer, no secret). The only server dependency is
 * POST /api/attest for pinning + KV indexing; CORS-open, zero-trust — the
 * signature is verified again here client-side anyway.
 */

import {
  createPublicClient,
  createWalletClient,
  custom,
  http,
  keccak256,
  stringToHex,
  toHex,
  type Address,
  type Chain,
} from 'viem';
import { gnosis, base, mainnet } from 'viem/chains';
import QRCode from 'qrcode';

// ─── Config ──────────────────────────────────────────────────────────────────

const params = new URLSearchParams(location.search);
const API_BASE = (params.get('api') || 'https://ghostagent.ninja').replace(/\/$/, '');

const CHAINS: Record<number, Chain> = { 100: gnosis, 8453: base, 1: mainnet };
const RPCS: Record<number, string> = {
  100:  'https://rpc.gnosischain.com',
  8453: 'https://mainnet.base.org',
  1:    'https://eth.drpc.org',
};
const CHAIN_LABEL: Record<number, string> = { 100: 'gnosis', 8453: 'base', 1: 'ethereum' };

const EIP712_TYPES = {
  Attestation: [
    { name: 'attester',    type: 'address' },
    { name: 'subject',     type: 'string'  },
    { name: 'kind',        type: 'string'  },
    { name: 'contentHash', type: 'bytes32' },
    { name: 'ref',         type: 'string'  },
    { name: 'timestamp',   type: 'uint256' },
  ],
} as const;

// ─── Attestation helpers (mirror services/attestation.ts) ────────────────────

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).sort().map(k => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

interface AttestationDocument {
  version: string; kind: string; attester: string; subject: string;
  ref: string; chainId: number; timestamp: number;
  content: unknown; contentHash: string;
}

function buildAttestation(p: {
  attester: string; subject: string; kind: string;
  content: unknown; ref?: string; chainId: number;
}): AttestationDocument {
  return {
    version: 'v1-2026-11-30',
    kind: p.kind,
    attester: p.attester.toLowerCase(),
    subject: p.subject,
    ref: p.ref ?? '',
    chainId: p.chainId,
    timestamp: Date.now(),
    content: p.content,
    contentHash: keccak256(stringToHex(stableStringify(p.content))),
  };
}

function typedDataOf(doc: AttestationDocument) {
  return {
    domain: { name: 'GhostAgent Attestations', version: '1', chainId: doc.chainId },
    types: EIP712_TYPES,
    primaryType: 'Attestation' as const,
    message: {
      attester:    doc.attester as Address,
      subject:     doc.subject,
      kind:        doc.kind,
      contentHash: doc.contentHash as `0x${string}`,
      ref:         doc.ref,
      timestamp:   BigInt(doc.timestamp),
    },
  };
}

// ─── Wallet (injected only — IPFS permanence, zero third-party deps) ─────────

declare global { interface Window { ethereum?: { request: (a: { method: string; params?: unknown }) => Promise<unknown> } } }

let account: Address | null = null;

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const connectBtn = $('connect') as HTMLButtonElement;

async function connect() {
  if (!window.ethereum) { setErr('no injected wallet found — install MetaMask or similar'); return; }
  const accounts = await window.ethereum.request({ method: 'eth_requestAccounts' }) as string[];
  account = accounts[0] as Address;
  connectBtn.textContent = `${account.slice(0, 6)}…${account.slice(-4)}`;
}

connectBtn.addEventListener('click', connect);

// ─── Compose state ────────────────────────────────────────────────────────────

let kind: 'statement' | 'file-attestation' | 'template' = 'statement';
let chainId = 100;
let doc: AttestationDocument | null = null;
let signature: `0x${string}` | null = null;
let fileInfo: { name: string; size: number; type: string; hash: string } | null = null;

// ─── Templates (served by the API — same schema the in-app UI uses) ──────────

interface TemplateField { name: string; label: string; required: boolean; placeholder?: string; default?: string; multiline?: boolean }
interface AttestationTemplate { id: string; label: string; description: string; fields: TemplateField[] }

let templates: AttestationTemplate[] = [];
let activeTemplate: AttestationTemplate | null = null;

async function loadTemplates() {
  const sel = $('f-template') as HTMLSelectElement;
  try {
    const res = await fetch(`${API_BASE}/api/attest?templates`);
    const data = await res.json() as { templates?: AttestationTemplate[] };
    templates = data.templates ?? [];
    sel.innerHTML = '<option value="">choose a template…</option>' +
      templates.map(t => `<option value="${t.id}">${t.label}</option>`).join('');
    ($('chip-template') as HTMLButtonElement).textContent = `templates (${templates.length})`;
  } catch {
    sel.innerHTML = '<option value="">templates unavailable</option>';
  }
}

function renderTemplateFields() {
  const host = $('fields-template');
  if (!activeTemplate) { host.innerHTML = ''; return; }
  host.innerHTML =
    `<p class="tag">${activeTemplate.description}</p>` +
    activeTemplate.fields.map(f => f.multiline
      ? `<label>${f.label}${f.required ? '' : ' (optional)'}<textarea data-tf="${f.name}" rows="3" placeholder="${f.placeholder ?? ''}">${f.default ?? ''}</textarea></label>`
      : `<label>${f.label}${f.required ? '' : ' (optional)'}<input data-tf="${f.name}" placeholder="${f.placeholder ?? ''}" value="${f.default ?? ''}" /></label>`
    ).join('');
}

($('f-template') as HTMLSelectElement).addEventListener('change', e => {
  const id = (e.target as HTMLSelectElement).value;
  activeTemplate = templates.find(t => t.id === id) ?? null;
  $('fields-template').classList.toggle('hidden', !activeTemplate);
  renderTemplateFields();
});

loadTemplates();

function setErr(msg: string | null) {
  const el = $('err');
  el.classList.toggle('hidden', !msg);
  el.textContent = msg ?? '';
}

document.querySelectorAll<HTMLButtonElement>('#kind-chips .chip').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#kind-chips .chip').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    kind = btn.dataset.kind as typeof kind;
    $('fields-statement').classList.toggle('hidden', kind !== 'statement');
    $('fields-file').classList.toggle('hidden', kind !== 'file-attestation');
    $('tpl-bar').classList.toggle('hidden', kind !== 'template');
    $('fields-template').classList.toggle('hidden', kind !== 'template' || !activeTemplate);
  });
});

document.querySelectorAll<HTMLButtonElement>('#chain-chips .chip').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#chain-chips .chip').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    chainId = Number(btn.dataset.chain);
  });
});

($('f-file') as HTMLInputElement).addEventListener('change', async e => {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) return;
  const buf = await file.arrayBuffer();
  fileInfo = {
    name: file.name, size: file.size,
    type: file.type || 'application/octet-stream',
    hash: keccak256(toHex(new Uint8Array(buf))),
  };
  const el = $('file-info');
  el.classList.remove('hidden');
  el.textContent = `${fileInfo.name} · ${(fileInfo.size / 1024).toFixed(1)} KB\nkeccak256 ${fileInfo.hash}`;
});

// ─── Build → review → sign ────────────────────────────────────────────────────

$('btn-build').addEventListener('click', async () => {
  setErr(null);
  if (!account) { setErr('connect a wallet first'); return; }
  try {
    if (kind === 'template') {
      if (!activeTemplate) { setErr('choose a template'); return; }
      const values: Record<string, string> = {};
      document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[data-tf]').forEach(el => {
        values[el.dataset.tf!] = el.value;
      });
      const res = await fetch(`${API_BASE}/api/attest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'build-template', templateId: activeTemplate.id, attester: account, values, chainId }),
      });
      const data = await res.json() as { document?: AttestationDocument; error?: string };
      if (!res.ok || !data.document) throw new Error(data.error ?? `HTTP ${res.status}`);
      doc = data.document;
    } else if (kind === 'file-attestation') {
      if (!fileInfo) { setErr('choose a file first'); return; }
      const subject = ($('f-file-subject') as HTMLInputElement).value.trim();
      doc = buildAttestation({
        attester: account, kind: 'file-attestation',
        subject: subject || `file:${fileInfo.name}`,
        content: { file: fileInfo },
        ref: ($('f-file-ref') as HTMLInputElement).value.trim(),
        chainId,
      });
    } else {
      const subject = ($('f-subject') as HTMLInputElement).value.trim();
      const raw = ($('f-content') as HTMLTextAreaElement).value;
      if (!subject || !raw) { setErr('statement needs a subject and content'); return; }
      let content: unknown = raw;
      try { content = JSON.parse(raw); } catch { /* plain text */ }
      doc = buildAttestation({
        attester: account, kind: 'statement', subject, content,
        ref: ($('f-ref') as HTMLInputElement).value.trim(),
        chainId,
      });
    }
    const r = $('review');
    r.classList.remove('hidden');
    r.textContent = `you will sign\n\nattester    ${doc.attester}\nsubject     ${doc.subject}\nkind        ${doc.kind}\nchainId     ${doc.chainId}\ncontentHash ${doc.contentHash}`;
    $('btn-sign').classList.remove('hidden');
  } catch (e) {
    setErr(e instanceof Error ? e.message : 'build failed');
  }
});

$('btn-sign').addEventListener('click', async () => {
  if (!doc || !account || !window.ethereum) return;
  setErr(null);
  const btn = $('btn-sign') as HTMLButtonElement;
  btn.disabled = true; btn.textContent = 'waiting for wallet…';
  try {
    const td = typedDataOf(doc);
    const wc = createWalletClient({ account, chain: CHAINS[doc.chainId], transport: custom(window.ethereum) });
    signature = await wc.signTypedData({
      account,
      domain: td.domain, types: td.types,
      primaryType: td.primaryType, message: td.message,
    });
    await showReceipt();
  } catch (e) {
    setErr(e instanceof Error ? e.message : 'signing failed');
  } finally {
    btn.disabled = false; btn.textContent = 'sign with wallet';
  }
});

// ─── Receipt: verify + anchor + publish ──────────────────────────────────────

async function showReceipt() {
  if (!doc || !signature) return;
  $('view-compose').classList.add('hidden');
  $('view-receipt').classList.remove('hidden');

  const list = $('receipt-list');
  list.innerHTML = '<li class="dim">verifying signature…</li>';
  const sigOk = await verifySignature(doc, signature);
  list.innerHTML =
    `<li class="${sigOk ? 'ok' : 'dim'}">${sigOk ? '✓' : '✗'} signature ${sigOk ? 'verified' : 'INVALID'} — ${doc.attester}</li>` +
    `<li class="dim">– not yet anchored or pinned</li>`;
  $('receipt-hash').textContent = `contentHash ${doc.contentHash} · kind ${doc.kind} · chain ${CHAIN_LABEL[doc.chainId]}`;

  const verifyUrl = `${location.origin}${location.pathname}?hash=${doc.contentHash}`;
  ($('receipt-verify') as HTMLAnchorElement).href = verifyUrl;
  const qr = $('receipt-qr') as HTMLImageElement;
  qr.src = await QRCode.toDataURL(verifyUrl, { margin: 1, width: 160 });
  qr.classList.remove('hidden');
}

async function verifySignature(d: AttestationDocument, sig: `0x${string}`): Promise<boolean> {
  try {
    const pc = createPublicClient({ chain: CHAINS[d.chainId], transport: http(RPCS[d.chainId]) });
    const td = typedDataOf(d);
    return await pc.verifyTypedData({
      address: d.attester as Address,
      domain: td.domain, types: td.types,
      primaryType: td.primaryType, message: td.message,
      signature: sig,
    });
  } catch {
    return false;
  }
}

$('btn-anchor').addEventListener('click', async () => {
  if (!doc || !account || !window.ethereum) return;
  const btn = $('btn-anchor') as HTMLButtonElement;
  btn.disabled = true; btn.textContent = 'switch chain + confirm in wallet…';
  try {
    await window.ethereum.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: toHex(doc.chainId) }],
    });
    const wc = createWalletClient({ account, chain: CHAINS[doc.chainId], transport: custom(window.ethereum) });
    const txHash = await wc.sendTransaction({
      account, to: account, value: 0n, data: doc.contentHash as `0x${string}`,
    });
    const list = $('receipt-list');
    list.insertAdjacentHTML('beforeend',
      `<li class="ok">✓ anchored on ${CHAIN_LABEL[doc.chainId]} — tx ${txHash.slice(0, 18)}…</li>`);
    btn.textContent = 'anchored ✓';
  } catch (e) {
    setErr(e instanceof Error ? e.message : 'anchor failed');
    btn.textContent = 'anchor on-chain with my wallet';
  } finally {
    btn.disabled = false;
  }
});

$('btn-publish').addEventListener('click', async () => {
  if (!doc || !signature) return;
  const btn = $('btn-publish') as HTMLButtonElement;
  btn.disabled = true; btn.textContent = 'publishing…';
  try {
    const res = await fetch(`${API_BASE}/api/attest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'submit', document: doc, signature }),
    });
    const data = await res.json() as { ipfsCid?: string | null; recorded?: boolean; error?: string };
    if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
    const list = $('receipt-list');
    list.insertAdjacentHTML('beforeend',
      `<li class="${data.ipfsCid ? 'ok' : 'dim'}">${data.ipfsCid ? '✓' : '–'} pinned ${data.ipfsCid ?? '(ipfs unavailable)'}</li>` +
      `<li class="${data.recorded ? 'ok' : 'dim'}">${data.recorded ? '✓' : '–'} recorded in index</li>`);
    btn.textContent = 'published ✓';
  } catch (e) {
    setErr(e instanceof Error ? e.message : 'publish failed');
    btn.textContent = 'publish (pin + record)';
  } finally {
    btn.disabled = false;
  }
});

$('btn-new').addEventListener('click', () => {
  doc = null; signature = null;
  $('view-receipt').classList.add('hidden');
  $('view-compose').classList.remove('hidden');
  $('review').classList.add('hidden');
  $('btn-sign').classList.add('hidden');
});

// ─── Verify view (?hash=) ─────────────────────────────────────────────────────

async function renderVerify(hash: string) {
  $('view-compose').classList.add('hidden');
  const body = $('verify-body');
  body.innerHTML = '<p class="tag">verifying…</p>';

  const res = await fetch(`${API_BASE}/api/attest?hash=${encodeURIComponent(hash)}`);
  if (res.status === 404) { body.innerHTML = '<p class="tag">no attestation recorded for this hash.</p>'; return; }
  if (!res.ok) { body.innerHTML = '<p class="err">could not load attestation.</p>'; return; }
  const data = await res.json() as {
    record: { document: AttestationDocument; signature: `0x${string}`; signer: string; ipfsCid: string | null; anchorTx: string | null };
    signatureCurrentlyValid: boolean;
    anchorVerified: boolean | null;
  };
  const d = data.record.document;
  const content = d.content as { declarationText?: string; file?: { name: string; hash: string } } | undefined;

  // independent client-side re-verification — don't trust the stored flag
  const localSigOk = await verifySignature(d, data.record.signature);
  const qr = await QRCode.toDataURL(`${location.origin}${location.pathname}?hash=${hash}`, { margin: 1, width: 160 });

  body.innerHTML = `
    <ul class="vchecks no-print">
      <li class="${localSigOk ? 'ok' : ''}" style="color:${localSigOk ? 'var(--green)' : 'var(--red)'}">
        ${localSigOk ? '✓' : '✗'} signature ${localSigOk ? 'valid' : 'INVALID'} — ${data.record.signer}
      </li>
      <li style="color:${data.record.anchorTx ? 'var(--green)' : 'var(--muted)'}">
        ${data.record.anchorTx ? '✓' : '–'} ${data.record.anchorTx ? `anchored on ${CHAIN_LABEL[d.chainId]} — tx ${data.record.anchorTx.slice(0, 18)}…` : 'not anchored on-chain'}
      </li>
      <li style="color:${data.record.ipfsCid ? 'var(--green)' : 'var(--muted)'}">
        ${data.record.ipfsCid ? '✓' : '–'} ${data.record.ipfsCid ? 'pinned to ipfs' : 'not pinned'}
      </li>
    </ul>
    <div class="row no-print"><button class="btn" onclick="window.print()">print certificate</button>
      <button class="btn ghost" onclick="location.search=''">← new attestation</button></div>
    <dl class="vdoc no-print">
      <div><dt>kind</dt><dd>${d.kind}</dd></div>
      <div><dt>subject</dt><dd>${d.subject}</dd></div>
      <div><dt>attester</dt><dd>${d.attester}</dd></div>
      <div><dt>chain</dt><dd>${CHAIN_LABEL[d.chainId] ?? d.chainId} (${d.chainId})</dd></div>
      <div><dt>timestamp</dt><dd>${new Date(d.timestamp).toISOString()}</dd></div>
      ${d.ref ? `<div><dt>ref</dt><dd>${d.ref}</dd></div>` : ''}
      <div><dt>contentHash</dt><dd>${d.contentHash}</dd></div>
      ${data.record.ipfsCid ? `<div><dt>ipfs</dt><dd>${data.record.ipfsCid}</dd></div>` : ''}
      <div><dt>verify</dt><dd><img class="qr" src="${qr}" alt="verify QR" /></dd></div>
    </dl>
    <pre class="vcontent no-print">${content?.declarationText ?? JSON.stringify(d.content, null, 2)}</pre>
  `;

  $('cert').classList.remove('hidden');
  $('cert').innerHTML = `
    <div class="cert">
      <p class="org">GhostAgent Attestations</p>
      <h2>Certificate of Attestation</h2>
      <p class="center" style="margin-top:2rem;font-style:italic">This certifies that</p>
      <p class="center mono" style="font-size:11px;word-break:break-all">${d.attester}</p>
      <p class="center" style="margin-top:1rem;font-style:italic">attested</p>
      <p class="center" style="font-size:1.2rem;font-weight:600">"${d.subject}"</p>
      <p class="center" style="font-size:11px">(${d.kind} · ${CHAIN_LABEL[d.chainId] ?? d.chainId})</p>
      <p class="center" style="font-size:11px">${new Date(d.timestamp).toUTCString()}</p>
      <p class="center mono" style="margin-top:2rem;font-size:9px">contentHash</p>
      <p class="center mono" style="font-size:10px;word-break:break-all">${d.contentHash}</p>
      <img class="qrc" src="${qr}" alt="" />
      <p class="center mono" style="margin-top:1.5rem;font-size:9px">verify: ${location.origin}${location.pathname}?hash=${d.contentHash}</p>
    </div>`;
}

$('v-go').addEventListener('click', () => {
  const h = ($('v-hash') as HTMLInputElement).value.trim();
  if (h) location.search = `?hash=${h}`;
});

const hashParam = params.get('hash');
if (hashParam) renderVerify(hashParam);
