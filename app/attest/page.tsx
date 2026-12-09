'use client';

/**
 * attest.ghostagent.xyz — standalone multi-chain attestation tool
 *
 * Single function: compose a declaration → EIP-712 sign with your wallet or
 * Safe → verified, pinned, optionally anchored on-chain. Three chains.
 *
 * Steps: build document → review → sign → submit → receipt with verify link.
 */

import { useEffect, useState } from 'react';
import { usePrivy, useWallets } from '@privy-io/react-auth';
import { createWalletClient, custom, keccak256, toHex } from 'viem';
import { gnosis } from 'viem/chains';
import { useRouter } from 'next/navigation';
import QRCode from 'qrcode';

const CHAINS = [
  { id: 100,  label: 'gnosis'   },
  { id: 8453, label: 'base'     },
  { id: 1,    label: 'ethereum' },
] as const;

type Kind = 'statement' | 'authorship-declaration' | 'file-attestation';

interface FileInfo { name: string; size: number; type: string; hash: string }

interface TemplateField {
  name: string; label: string; required: boolean;
  placeholder?: string; default?: string; multiline?: boolean;
}
interface AttestationTemplate {
  id: string; label: string; description: string; fields: TemplateField[];
}
type Step = 'compose' | 'review' | 'signing' | 'submitting' | 'done' | 'error';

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
  recorded: boolean;
}

export default function AttestPage() {
  const router = useRouter();
  const { login, authenticated, ready } = usePrivy();

  // URL prefill — /attest?kind=statement&subject=<subject>&ref=<url>&content=<json>
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const k = q.get('kind');
    if (k === 'statement' || k === 'authorship-declaration' || k === 'file-attestation') {
      setKind(k as Kind);
      setActiveTemplate(null);
    }
    if (q.get('subject')) setSubject(q.get('subject')!);
    if (q.get('ref')) setRef(q.get('ref')!);
    if (q.get('content')) setContent(q.get('content')!);
  }, []);
  const { wallets } = useWallets();
  const wallet = wallets[0];

  const [kind, setKind]       = useState<Kind>('authorship-declaration');
  const [chainId, setChainId] = useState<number>(100);
  const [step, setStep]       = useState<Step>('compose');
  const [error, setError]     = useState<string | null>(null);

  // statement fields
  const [subject, setSubject] = useState('');
  const [ref, setRef]         = useState('');
  const [content, setContent] = useState('');

  // authorship fields
  const [safeAddress, setSafeAddress]   = useState('');
  const [agentName, setAgentName]       = useState('');
  const [domain, setDomain]             = useState('nftmail.gno');
  const [agentTokenId, setAgentTokenId] = useState('');
  const [abn, setAbn]                   = useState('');

  // file-attestation
  const [fileInfo, setFileInfo] = useState<FileInfo | null>(null);
  const [hashing, setHashing]   = useState(false);

  // templates — chip value is `tpl:<id>` when a template is selected
  const [templates, setTemplates]       = useState<AttestationTemplate[]>([]);
  const [activeTemplate, setActiveTemplate] = useState<AttestationTemplate | null>(null);
  const [templateValues, setTemplateValues] = useState<Record<string, string>>({});

  useEffect(() => {
    fetch('/api/attest?templates')
      .then(r => r.json())
      .then((d: { templates?: AttestationTemplate[] }) => setTemplates(d.templates ?? []))
      .catch(() => {});
  }, []);

  // operator options
  const [wantAnchor, setWantAnchor] = useState(false);
  const [opSecret, setOpSecret]     = useState('');

  const [verifyHash, setVerifyHash] = useState('');
  const [qrUrl, setQrUrl]           = useState<string | null>(null);

  const [doc, setDoc]         = useState<AttestationDocument | null>(null);
  const [typedData, setTypedData] = useState<Record<string, unknown> | null>(null);
  const [record, setRecord]   = useState<AttestationRecord | null>(null);

  async function hashFile(file: File) {
    setHashing(true);
    try {
      const buf = await file.arrayBuffer();
      const hash = keccak256(toHex(new Uint8Array(buf)));
      setFileInfo({ name: file.name, size: file.size, type: file.type || 'application/octet-stream', hash });
    } finally {
      setHashing(false);
    }
  }

  async function build() {
    setError(null);
    if (!wallet?.address) { setError('Sign in first'); return; }
    try {
      let body: Record<string, unknown>;
      if (activeTemplate) {
        body = {
          action: 'build-template',
          templateId: activeTemplate.id,
          attester: wallet.address,
          values: templateValues,
          chainId,
        };
      } else if (kind === 'file-attestation') {
        if (!fileInfo) { setError('Choose a file to attest first'); return; }
        body = {
          action: 'build',
          attester: wallet.address,
          subject: subject || `file:${fileInfo.name}`,
          kind: 'file-attestation',
          content: { file: fileInfo },
          ref: ref || undefined, chainId,
        };
      } else if (kind === 'authorship-declaration') {
        if (!safeAddress || !agentName || !domain || !agentTokenId) {
          setError('Fill in Safe address, agent name, domain and token ID'); return;
        }
        body = {
          action: 'build-authorship',
          authorWallet: wallet.address,
          safeAddress, agentName, domain,
          agentTokenId: Number(agentTokenId),
          abn: abn || undefined,
          chainId,
        };
      } else {
        if (!subject || !content) { setError('Statement needs a subject and content'); return; }
        let parsed: unknown = content;
        try { parsed = JSON.parse(content); } catch { /* plain text */ }
        body = {
          action: 'build',
          attester: wallet.address,
          subject, kind: 'statement', content: parsed,
          ref: ref || undefined, chainId,
        };
      }
      const res = await fetch('/api/attest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json() as { document?: AttestationDocument; typedData?: Record<string, unknown>; error?: string };
      if (!res.ok) throw new Error(data.error ?? `Build failed (${res.status})`);
      setDoc(data.document!);
      setTypedData(data.typedData!);
      setStep('review');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Build failed');
    }
  }

  async function signAndSubmit() {
    if (!doc || !typedData || !wallet?.address) return;
    setStep('signing');
    setError(null);
    try {
      const provider = await wallet.getEthereumProvider();
      const walletClient = createWalletClient({
        account: wallet.address as `0x${string}`,
        chain: gnosis,
        transport: custom(provider),
      });
      const td = typedData as unknown as {
        domain: { name: string; version: string; chainId: number };
        types: Record<string, { name: string; type: string }[]>;
        primaryType: 'Attestation';
        message: {
          attester: `0x${string}`; subject: string; kind: string;
          contentHash: `0x${string}`; ref: string; timestamp: bigint;
        };
      };
      const signature = await walletClient.signTypedData({
        account: wallet.address as `0x${string}`,
        domain: td.domain,
        types: td.types,
        primaryType: td.primaryType,
        message: td.message,
      });

      setStep('submitting');
      const res = await fetch('/api/attest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'submit',
          document: doc,
          signature,
          anchor: wantAnchor || undefined,
          webhookSecret: opSecret || undefined,
        }),
      });
      const data = await res.json() as AttestationRecord & { error?: string };
      if (!res.ok) throw new Error(data.error ?? `Submit failed (${res.status})`);
      setRecord(data);
      const verifyUrl = `${window.location.origin}/attest/verify?hash=${data.document.contentHash}`;
      setQrUrl(await QRCode.toDataURL(verifyUrl, { margin: 1, width: 160 }));
      setStep('done');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Signing failed');
      setStep('error');
    }
  }

  const input = 'w-full rounded-lg border border-[var(--border)] bg-black/30 px-3 py-2 text-sm text-[#f2eee4] placeholder:text-[var(--muted)] focus:border-[#b0805c]/60 focus:outline-none';
  const label = 'mb-1 block text-[10px] uppercase tracking-wider text-[var(--muted)]';
  const chip  = (active: boolean) =>
    `rounded-md border px-3 py-1 text-xs transition ${active
      ? 'border-[#b0805c] bg-[#b0805c]/15 text-[#e8c9a8]'
      : 'border-[var(--border)] text-[var(--muted)] hover:text-[#c8bfb0]'}`;

  return (
    <main className="min-h-screen bg-[#0d0a07] px-4 py-10 text-[#f2eee4]">
      <div className="mx-auto max-w-xl space-y-6">

        {/* Header */}
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">attest</h1>
            <p className="mt-1 text-xs text-[var(--muted)]">
              sign a declaration. prove it forever.
            </p>
          </div>
          <button
            onClick={authenticated ? undefined : login}
            className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs text-[#c8bfb0] transition hover:border-[#b0805c]/50"
          >
            {!ready ? '…' : authenticated && wallet
              ? `${wallet.address.slice(0, 6)}…${wallet.address.slice(-4)}`
              : 'sign in'}
          </button>
        </div>

        {/* Verify shortcut */}
        <div className="flex gap-2">
          <input
            value={verifyHash}
            onChange={e => setVerifyHash(e.target.value)}
            placeholder="verify a certificate — paste its ID (0x…)"
            className={`${input} font-mono text-xs`}
          />
          <button
            onClick={() => verifyHash && router.push(`/attest/verify?hash=${verifyHash}`)}
            className="shrink-0 rounded-lg border border-[var(--border)] px-3 text-xs text-[var(--muted)] transition hover:text-white"
          >
            verify →
          </button>
        </div>

        {step !== 'done' && (
          <div className="space-y-4 rounded-2xl border border-[var(--border)] bg-black/20 p-5">
            {/* Kind + chain */}
            <div>
              <label className={label}>what are you declaring?</label>
              <div className="flex flex-wrap items-center gap-2">
                <button className={chip(!activeTemplate && kind === 'authorship-declaration')} onClick={() => { setKind('authorship-declaration'); setActiveTemplate(null); }}>
                  authorship of a work
                </button>
                <button className={chip(!activeTemplate && kind === 'statement')} onClick={() => { setKind('statement'); setActiveTemplate(null); }}>
                  a signed statement
                </button>
                <button className={chip(!activeTemplate && kind === 'file-attestation')} onClick={() => { setKind('file-attestation'); setActiveTemplate(null); }}>
                  a file exists — unchanged
                </button>
                {templates.map(t => (
                  <button key={t.id} className={chip(activeTemplate?.id === t.id)}
                    onClick={() => setActiveTemplate(t)} title={t.description}>
                    {t.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Kind / template fields */}
            {activeTemplate ? (
              <div className="space-y-3">
                <p className="text-[10px] leading-relaxed text-[var(--muted)]">{activeTemplate.description}</p>
                {activeTemplate.fields.map(f => (
                  <div key={f.name}>
                    <label className={label}>{f.label}{f.required ? '' : ' (optional)'}</label>
                    {f.multiline ? (
                      <textarea rows={3} value={templateValues[f.name] ?? f.default ?? ''}
                        onChange={e => setTemplateValues(v => ({ ...v, [f.name]: e.target.value }))}
                        placeholder={f.placeholder} className={input} />
                    ) : (
                      <input value={templateValues[f.name] ?? f.default ?? ''}
                        onChange={e => setTemplateValues(v => ({ ...v, [f.name]: e.target.value }))}
                        placeholder={f.placeholder} className={f.name.includes('address') || f.name === 'transferee' || f.name === 'safeAddress' ? `${input} font-mono` : input} />
                    )}
                  </div>
                ))}
              </div>
            ) : kind === 'file-attestation' ? (
              <div className="space-y-3">
                <div>
                  <label className={label}>file — checked in your browser, never uploaded</label>
                  <input type="file" onChange={e => { const f = e.target.files?.[0]; if (f) hashFile(f); }}
                    className="w-full text-xs text-[var(--muted)] file:mr-3 file:rounded-lg file:border file:border-[var(--border)] file:bg-black/30 file:px-3 file:py-2 file:text-xs file:text-[#c8bfb0]" />
                </div>
                {hashing && <p className="text-xs text-[var(--muted)]">hashing…</p>}
                {fileInfo && (
                  <div className="rounded-lg border border-[var(--border)] bg-black/30 p-3 font-mono text-[11px] text-[#c8bfb0]">
                    <p>{fileInfo.name} · {(fileInfo.size / 1024).toFixed(1)} KB</p>
                    <p className="break-all text-[var(--muted)]">fingerprint {fileInfo.hash}</p>
                  </div>
                )}
                <div>
                  <label className={label}>about (optional — defaults to the filename)</label>
                  <input value={subject} onChange={e => setSubject(e.target.value)} placeholder="chonk.588 or file:artwork.png" className={input} />
                </div>
                <div>
                  <label className={label}>reference link (optional)</label>
                  <input value={ref} onChange={e => setRef(e.target.value)} placeholder="https://… where the file lives" className={`${input} font-mono`} />
                </div>
              </div>
            ) : kind === 'authorship-declaration' ? (
              <div className="grid grid-cols-2 gap-3">
                <div className="col-span-2">
                  <label className={label}>agent account address</label>
                  <input value={safeAddress} onChange={e => setSafeAddress(e.target.value)} placeholder="0x…" className={`${input} font-mono`} />
                </div>
                <div>
                  <label className={label}>agent name</label>
                  <input value={agentName} onChange={e => setAgentName(e.target.value)} placeholder="chonk.588" className={input} />
                </div>
                <div>
                  <label className={label}>domain</label>
                  <input value={domain} onChange={e => setDomain(e.target.value)} className={input} />
                </div>
                <div>
                  <label className={label}>token ID</label>
                  <input value={agentTokenId} onChange={e => setAgentTokenId(e.target.value)} placeholder="588" className={input} />
                </div>
                <div>
                  <label className={label}>ABN (optional)</label>
                  <input value={abn} onChange={e => setAbn(e.target.value)} className={input} />
                </div>
                <p className="col-span-2 text-[10px] leading-relaxed text-[var(--muted)]">
                  Victorian-law IP authorship declaration — asserts human master authorship of agent
                  output under the <em>Copyright Act 1968</em> (Cth) and the <em>Electronic
                  Transactions (Victoria) Act 2000</em> s.9.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                <div>
                  <label className={label}>about — who or what this concerns</label>
                  <input value={subject} onChange={e => setSubject(e.target.value)} placeholder="a name, work, or thing this attests about" className={input} />
                </div>
                <div>
                  <label className={label}>reference link (optional)</label>
                  <input value={ref} onChange={e => setRef(e.target.value)} placeholder="https://…" className={`${input} font-mono`} />
                </div>
                <div>
                  <label className={label}>your declaration</label>
                  <textarea value={content} onChange={e => setContent(e.target.value)} rows={5}
                    placeholder='{"claim": "…"}' className={`${input} font-mono text-xs`} />
                </div>
              </div>
            )}

            {/* Advanced options */}
            <details className="text-xs text-[var(--muted)]">
              <summary className="cursor-pointer select-none">advanced options</summary>
              <div className="mt-2 space-y-3 rounded-lg border border-[var(--border)] p-3">
                <div>
                  <label className={label}>public registry network</label>
                  <div className="flex gap-2">
                    {CHAINS.map(c => (
                      <button key={c.id} className={chip(chainId === c.id)} onClick={() => setChainId(c.id)}>
                        {c.label}
                      </button>
                    ))}
                  </div>
                </div>
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={wantAnchor} onChange={e => setWantAnchor(e.target.checked)} />
                  also publish the fingerprint to a public blockchain record (operator key required)
                </label>
                {wantAnchor && (
                  <input value={opSecret} onChange={e => setOpSecret(e.target.value)} type="password"
                    placeholder="operator key" className={`${input} font-mono`} />
                )}
              </div>
            </details>

            {/* Review */}
            {step === 'review' && doc && (
              <div className="space-y-2 rounded-lg border border-[#b0805c]/30 bg-[#b0805c]/5 p-3">
                <p className="text-[10px] uppercase tracking-wider text-[#e8c9a8]">review before signing</p>
                <dl className="space-y-1 font-mono text-[11px] text-[#c8bfb0]">
                  <div className="flex gap-2"><dt className="w-24 text-[var(--muted)]">signed by</dt><dd className="break-all">{doc.attester}</dd></div>
                  <div className="flex gap-2"><dt className="w-24 text-[var(--muted)]">about</dt><dd className="break-all">{doc.subject}</dd></div>
                  <div className="flex gap-2"><dt className="w-24 text-[var(--muted)]">type</dt><dd>{doc.kind}</dd></div>
                  <div className="flex gap-2"><dt className="w-24 text-[var(--muted)]">registry</dt><dd>{CHAINS.find(c => c.id === doc.chainId)?.label ?? doc.chainId}</dd></div>
                  <div className="flex gap-2"><dt className="w-24 text-[var(--muted)]">fingerprint</dt><dd className="break-all">{doc.contentHash}</dd></div>
                </dl>
              </div>
            )}

            {error && (
              <div className="rounded-lg border border-red-800/40 bg-red-900/10 px-3 py-2 text-xs text-red-400">
                {error}
              </div>
            )}

            {/* Actions */}
            <div className="flex justify-end gap-2">
              {step === 'review' || step === 'error' ? (
                <>
                  <button onClick={() => { setStep('compose'); setDoc(null); }}
                    className="rounded-lg border border-[var(--border)] px-4 py-2 text-xs text-[var(--muted)] transition hover:text-white">
                    back
                  </button>
                  <button onClick={signAndSubmit} disabled={!wallet?.address}
                    className="rounded-lg bg-[#b0805c] px-5 py-2 text-xs font-semibold text-white transition hover:bg-[#c49070] disabled:opacity-50">
                    {step === 'error' ? 'retry — sign declaration' : 'sign declaration'}
                  </button>
                </>
              ) : (
                <button onClick={build} disabled={!wallet?.address || step === 'signing' || step === 'submitting'}
                  className="rounded-lg bg-[#b0805c] px-5 py-2 text-xs font-semibold text-white transition hover:bg-[#c49070] disabled:opacity-50">
                  {step === 'signing' ? 'waiting for your signature…'
                    : step === 'submitting' ? 'verifying & recording…'
                    : 'continue to sign'}
                </button>
              )}
            </div>
          </div>
        )}

        {/* Receipt */}
        {step === 'done' && record && (
          <div className="space-y-4 rounded-2xl border border-green-800/40 bg-green-900/10 p-5">
            <p className="text-sm font-medium text-green-400">certificate created</p>
            <ul className="space-y-1.5 text-xs">
              <li className="text-green-400">✓ signed by {record.signer}</li>
              <li className={record.ipfsCid ? 'text-green-400' : 'text-[var(--muted)]'}>
                {record.ipfsCid ? '✓' : '–'} archived forever {record.ipfsCid
                  ? <a className="font-mono underline" href={`https://gateway.lighthouse.storage/ipfs/${record.ipfsCid.replace('ipfs://', '')}`} target="_blank" rel="noreferrer">{record.ipfsCid.slice(0, 24)}…</a>
                  : '(IPFS unavailable — record still valid)'}
              </li>
              <li className={record.anchored ? 'text-green-400' : 'text-[var(--muted)]'}>
                {record.anchored ? '✓' : '–'} published to the public record {record.anchorTx ? `tx ${record.anchorTx.slice(0, 18)}…` : ''}
              </li>
            </ul>
            <div className="flex items-start gap-4">
              <div className="space-y-1 font-mono text-[11px] text-[#c8bfb0]">
                <p><span className="text-[var(--muted)]">certificate id </span>{record.document.contentHash}</p>
                <p><span className="text-[var(--muted)]">type </span>{record.document.kind} · registry {CHAINS.find(c => c.id === record.document.chainId)?.label ?? record.document.chainId}</p>
              </div>
              {qrUrl && (
                <div className="ml-auto shrink-0 rounded-lg bg-white p-1.5">
                  <img src={qrUrl} alt="verify QR" className="h-20 w-20" />
                </div>
              )}
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => router.push(`/attest/verify?hash=${record.document.contentHash}`)}
                className="rounded-lg bg-[#b0805c] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#c49070]">
                view certificate →
              </button>
              <button
                onClick={() => navigator.clipboard.writeText(`${window.location.origin}/attest/verify?hash=${record.document.contentHash}`)}
                className="rounded-lg border border-[var(--border)] px-4 py-2 text-xs text-[var(--muted)] transition hover:text-white">
                copy verification link
              </button>
              <button onClick={() => { setStep('compose'); setDoc(null); setRecord(null); }}
                className="rounded-lg border border-[var(--border)] px-4 py-2 text-xs text-[var(--muted)] transition hover:text-white">
                new declaration
              </button>
            </div>
          </div>
        )}

        {/* Footer */}
        <p className="text-center text-[10px] leading-relaxed text-[var(--muted)]">
          signed with public-key signatures · works for personal and organization accounts
          <br />
          api: <span className="font-mono">POST /api/attest</span> · verify: <span className="font-mono">GET /api/attest?hash=</span>
        </p>
      </div>
    </main>
  );
}
