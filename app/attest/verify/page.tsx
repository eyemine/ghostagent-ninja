'use client';

/**
 * attest/verify — public verification view
 *
 * GET /api/attest?hash= → record + live signature re-verify + anchor check.
 * This page is the shareable artifact every attestation links to.
 */

import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import QRCode from 'qrcode';
import { keccak256, toHex } from 'viem';

interface AttestationDocument {
  version: string; kind: string; attester: string; subject: string;
  ref: string; chainId: number; timestamp: number;
  content: unknown; contentHash: string;
}

interface AttestationRecord {
  document: AttestationDocument;
  signature: string;
  signatureVerified: boolean;
  signer: string;
  ipfsCid: string | null;
  anchorTx: string | null;
  anchored: boolean;
  recordedAt: number;
}

interface VerifyResponse {
  record: AttestationRecord;
  signatureCurrentlyValid: boolean;
  signatureError?: string;
  anchorVerified: boolean | null;
  error?: string;
}

const CHAIN_LABEL: Record<number, string> = { 100: 'gnosis', 8453: 'base', 1: 'ethereum' };

function Check({ ok, label }: { ok: boolean | null; label: string }) {
  const cls = ok === true ? 'text-green-400' : ok === false ? 'text-red-400' : 'text-[var(--muted)]';
  const mark = ok === true ? '✓' : ok === false ? '✗' : '–';
  return <li className={cls}>{mark} {label}</li>;
}

function VerifyInner() {
  const params = useSearchParams();
  const hash = params.get('hash') ?? '';
  const [result, setResult] = useState<VerifyResponse | null>(null);
  const [status, setStatus] = useState<'loading' | 'ok' | 'notfound' | 'error'>('loading');
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [fileCheck, setFileCheck] = useState<'idle' | 'match' | 'mismatch' | 'checking'>('idle');

  useEffect(() => {
    if (!hash) { setStatus('error'); return; }
    fetch(`/api/attest?hash=${encodeURIComponent(hash)}`)
      .then(async res => {
        const data = await res.json() as VerifyResponse;
        if (res.status === 404) { setStatus('notfound'); return; }
        if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
        setResult(data);
        setStatus('ok');
        setQrUrl(await QRCode.toDataURL(`${window.location.origin}/attest/verify?hash=${hash}`, { margin: 1, width: 160 }));
      })
      .catch(() => setStatus('error'));
  }, [hash]);

  const doc = result?.record.document;
  const content = doc?.content as { declarationText?: string; file?: { name: string; size: number; type: string; hash: string } } | undefined;

  async function checkFile(file: File) {
    setFileCheck('checking');
    const buf = await file.arrayBuffer();
    const h = keccak256(toHex(new Uint8Array(buf)));
    setFileCheck(h.toLowerCase() === content?.file?.hash.toLowerCase() ? 'match' : 'mismatch');
  }

  return (
    <main className="min-h-screen bg-[#0d0a07] px-4 py-10 text-[#f2eee4]">
      <style>{`@media print { body { background:#fff !important; } .no-print { display:none !important; } .print-cert { display:block !important; } }`}</style>
      <div className="mx-auto max-w-xl space-y-6">
        <div className="no-print flex items-start justify-between">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">certificate</h1>
            <p className="mt-1 break-all font-mono text-[11px] text-[var(--muted)]">{hash || 'no hash'}</p>
          </div>
          <Link href="/attest" className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs text-[#c8bfb0] transition hover:border-[#b0805c]/50">
            ← attest
          </Link>
        </div>

        {status === 'loading' && (
          <p className="text-xs text-[var(--muted)]">verifying…</p>
        )}
        {status === 'notfound' && (
          <div className="rounded-2xl border border-[var(--border)] bg-black/20 p-5 text-sm text-[var(--muted)]">
            no certificate found for this ID.
          </div>
        )}
        {status === 'error' && (
          <div className="rounded-2xl border border-red-800/40 bg-red-900/10 p-5 text-sm text-red-400">
            could not verify — check the certificate ID and try again.
          </div>
        )}

        {status === 'ok' && result && doc && (
          <>
            <ul className="no-print space-y-1.5 rounded-2xl border border-[var(--border)] bg-black/20 p-5 text-xs">
              <Check ok={result.signatureCurrentlyValid}
                label={`signature ${result.signatureCurrentlyValid ? 'valid' : 'INVALID'} — signed by ${result.record.signer}${result.signatureError ? ` (${result.signatureError})` : ''}`} />
              <Check ok={doc.chainId ? result.anchorVerified : null}
                label={result.record.anchorTx
                  ? `published to the ${CHAIN_LABEL[doc.chainId] ?? doc.chainId} public record — tx ${result.record.anchorTx.slice(0, 18)}…`
                  : 'not published to a blockchain record'}
              />
              <Check ok={!!result.record.ipfsCid}
                label={result.record.ipfsCid ? 'archived permanently' : 'not archived'} />
            </ul>

            <div className="no-print flex gap-2">
              <button onClick={() => window.print()}
                className="rounded-lg border border-[var(--border)] px-4 py-2 text-xs text-[var(--muted)] transition hover:text-white">
                print certificate
              </button>
            </div>

            <dl className="no-print space-y-2 rounded-2xl border border-[var(--border)] bg-black/20 p-5 font-mono text-[11px] text-[#c8bfb0]">
              <div className="flex gap-2"><dt className="w-24 shrink-0 text-[var(--muted)]">type</dt><dd>{doc.kind}</dd></div>
              <div className="flex gap-2"><dt className="w-24 shrink-0 text-[var(--muted)]">about</dt><dd className="break-all">{doc.subject}</dd></div>
              <div className="flex gap-2"><dt className="w-24 shrink-0 text-[var(--muted)]">signed by</dt><dd className="break-all">{doc.attester}</dd></div>
              <div className="flex gap-2"><dt className="w-24 shrink-0 text-[var(--muted)]">registry</dt><dd>{CHAIN_LABEL[doc.chainId] ?? doc.chainId}</dd></div>
              <div className="flex gap-2"><dt className="w-24 shrink-0 text-[var(--muted)]">date</dt><dd>{new Date(doc.timestamp).toISOString()}</dd></div>
              {doc.ref && <div className="flex gap-2"><dt className="w-24 shrink-0 text-[var(--muted)]">reference</dt><dd className="break-all">{doc.ref}</dd></div>}
              <div className="flex gap-2"><dt className="w-24 shrink-0 text-[var(--muted)]">fingerprint</dt><dd className="break-all">{doc.contentHash}</dd></div>
              {result.record.ipfsCid && (
                <div className="flex gap-2"><dt className="w-24 shrink-0 text-[var(--muted)]">archive</dt>
                  <dd className="break-all"><a className="underline" href={`https://gateway.lighthouse.storage/ipfs/${result.record.ipfsCid.replace('ipfs://', '')}`} target="_blank" rel="noreferrer">{result.record.ipfsCid}</a></dd>
                </div>
              )}
              {qrUrl && (
                <div className="flex gap-2 pt-2"><dt className="w-24 shrink-0 text-[var(--muted)]">verify</dt>
                  <dd><img src={qrUrl} alt="verify QR" className="h-24 w-24 rounded-md bg-white p-1" /></dd>
                </div>
              )}
            </dl>

            {content?.file && (
              <div className="no-print space-y-2 rounded-2xl border border-[var(--border)] bg-black/20 p-5 text-xs">
                <p className="text-[10px] uppercase tracking-wider text-[var(--muted)]">check a file against this certificate</p>
                <input type="file" onChange={e => { const f = e.target.files?.[0]; if (f) checkFile(f); }}
                  className="w-full text-xs text-[var(--muted)] file:mr-3 file:rounded-lg file:border file:border-[var(--border)] file:bg-black/30 file:px-3 file:py-2 file:text-xs file:text-[#c8bfb0]" />
                {fileCheck === 'checking' && <p className="text-[var(--muted)]">hashing…</p>}
                {fileCheck === 'match' && <p className="text-green-400">✓ file matches the certified fingerprint — this is the exact file</p>}
                {fileCheck === 'mismatch' && <p className="text-red-400">✗ file does NOT match the certified fingerprint</p>}
                <p className="font-mono text-[10px] text-[var(--muted)]">attested: {content.file.name} · {content.file.hash}</p>
              </div>
            )}

            {content?.declarationText ? (
              <pre className="no-print max-h-80 overflow-y-auto whitespace-pre-wrap rounded-2xl border border-[var(--border)] bg-black/30 p-5 font-mono text-[10px] leading-relaxed text-[#c8bfb0]">
                {content.declarationText}
              </pre>
            ) : (
              <pre className="no-print max-h-80 overflow-y-auto whitespace-pre-wrap rounded-2xl border border-[var(--border)] bg-black/30 p-5 font-mono text-[10px] leading-relaxed text-[#c8bfb0]">
                {JSON.stringify(doc.content, null, 2)}
              </pre>
            )}

            {/* print-only certificate — the markmy.art COA equivalent */}
            <div className="print-cert hidden text-black">
              <div className="border-4 border-double border-black p-10 font-serif">
                <p className="text-center text-[10px] uppercase tracking-[0.3em]">GhostAgent Attestations</p>
                <h2 className="mt-2 text-center text-2xl font-bold uppercase tracking-widest">Certificate of Attestation</h2>
                <p className="mt-8 text-center text-sm italic">This certifies that</p>
                <p className="mt-2 break-all text-center font-mono text-xs">{doc.attester}</p>
                <p className="mt-4 text-center text-sm italic">attested</p>
                <p className="mt-2 text-center text-lg font-semibold">“{doc.subject}”</p>
                <p className="mt-1 text-center text-xs">({doc.kind} · {CHAIN_LABEL[doc.chainId] ?? doc.chainId} registry)</p>
                <p className="mt-4 text-center text-xs">{new Date(doc.timestamp).toUTCString()}</p>
                <div className="mx-auto mt-8 w-fit border-t border-black px-8 pt-3 text-center">
                  <p className="font-mono text-[9px]">certificate id</p>
                  <p className="mt-1 break-all font-mono text-[10px]">{doc.contentHash}</p>
                </div>
                {qrUrl && <img src={qrUrl} alt="" className="mx-auto mt-6 h-24 w-24" />}
                <p className="mt-6 text-center font-mono text-[9px]">
                  verify at attest.ghostagent.xyz/attest/verify?hash={doc.contentHash}
                </p>
              </div>
            </div>
          </>
        )}

        <p className="no-print text-center text-[10px] text-[var(--muted)]">
          attest.ghostagent.xyz — independently verifiable certificates
        </p>
      </div>
    </main>
  );
}

export default function VerifyPage() {
  return (
    <Suspense fallback={<main className="min-h-screen bg-[#0d0a07]" />}>
      <VerifyInner />
    </Suspense>
  );
}
