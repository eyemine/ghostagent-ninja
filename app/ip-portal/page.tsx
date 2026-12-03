'use client';

import { useState, useCallback, Suspense } from 'react';
import Link from 'next/link';
import { useWallets } from '@privy-io/react-auth';
import {
  createPublicClient,
  createWalletClient,
  custom,
  http,
  keccak256,
  parseEther,
  formatEther,
  parseEventLogs,
  type Address,
  type PublicClient,
} from 'viem';
import { base } from 'viem/chains';
import {
  GHOST_IP_ADDRESS,
  SPLITS_FACTORY_ADDRESS,
  GHOST_IP_ABI,
  SPLITS_FACTORY_ABI,
  readAsset,
  assetsOwnedBy,
  licensesIssuedTo,
  type IpAsset,
} from '../services/ghost-ip';
import {
  encryptForLicense,
  decryptVault,
  makeWalletAuthContext,
  type VaultDocument,
} from '../services/lit-vault';

const CHAIN = base;
const EXPLORER = 'https://basescan.org';
const DEPLOYED = Boolean(GHOST_IP_ADDRESS) && Boolean(SPLITS_FACTORY_ADDRESS);

type Tab = 'register' | 'licenses' | 'vault';

interface SplitRow {
  address: string;
  pct: string;
}

const inputCls =
  'w-full rounded-lg border border-[var(--border)] bg-black/30 px-3 py-2 text-sm text-[#f2eee4] placeholder:text-[var(--muted)] focus:border-amber-600/50 focus:outline-none';
const labelCls = 'mb-1 block text-[11px] text-[var(--muted)] uppercase tracking-wider';
const btnCls =
  'w-full rounded-lg bg-[#b0805c] px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-[#c49070] disabled:cursor-not-allowed disabled:opacity-50';
const cardCls = 'rounded-2xl border border-[var(--border)] bg-[#0d0a07]/80 p-6 shadow-2xl space-y-5';

function IpPortalInner() {
  const { wallets } = useWallets();
  const wallet = wallets[0];
  const walletAddr = wallet?.address as Address | undefined;

  const [tab, setTab] = useState<Tab>('register');
  const [status, setStatus] = useState('');

  // ── register tab ──
  const [file, setFile] = useState<File | null>(null);
  const [contentHash, setContentHash] = useState('');
  const [termsURI, setTermsURI] = useState('');
  const [priceEth, setPriceEth] = useState('0');
  const [payoutMode, setPayoutMode] = useState<'owner' | 'existing' | 'new'>('owner');
  const [existingSplits, setExistingSplits] = useState('');
  const [splitRows, setSplitRows] = useState<SplitRow[]>([{ address: '', pct: '100' }]);
  const [registerResult, setRegisterResult] = useState<{ txHash: string; ipId?: string } | null>(null);

  // ── licenses tab ──
  const [ipIdInput, setIpIdInput] = useState('');
  const [asset, setAsset] = useState<IpAsset | null>(null);
  const [assetError, setAssetError] = useState('');
  const [issueTo, setIssueTo] = useState('');
  const [issueTerms, setIssueTerms] = useState('');
  const [licTx, setLicTx] = useState('');
  const [myAssets, setMyAssets] = useState<bigint[]>([]);
  const [myLicenses, setMyLicenses] = useState<Array<{ licenseId: bigint; ipId: bigint }>>([]);

  // ── vault tab ──
  const [vaultIpId, setVaultIpId] = useState('');
  const [vaultFile, setVaultFile] = useState<File | null>(null);
  const [vaultOut, setVaultOut] = useState('');
  const [decryptIn, setDecryptIn] = useState('');
  const [decryptResult, setDecryptResult] = useState('');
  const [vaultBusy, setVaultBusy] = useState(false);

  const publicClient = useCallback(
    (): PublicClient =>
      createPublicClient({ chain: CHAIN, transport: http('https://mainnet.base.org') }) as PublicClient,
    [],
  );

  const walletClient = useCallback(async () => {
    if (!wallet || !walletAddr) throw new Error('connect wallet first');
    const chainId = Number(String(wallet.chainId).split(':')[1] ?? wallet.chainId);
    if (chainId !== CHAIN.id) await wallet.switchChain(CHAIN.id);
    const provider = await wallet.getEthereumProvider();
    return createWalletClient({
      account: walletAddr,
      chain: CHAIN,
      transport: custom(provider),
    });
  }, [wallet, walletAddr]);

  // ── register helpers ──
  const hashFile = async (f: File) => {
    const bytes = new Uint8Array(await f.arrayBuffer());
    setContentHash(keccak256(bytes));
  };

  const splitBpsTotal = splitRows.reduce((acc, r) => acc + Math.round(parseFloat(r.pct || '0') * 100), 0);

  const handleRegister = async () => {
    if (!contentHash || !termsURI) return setStatus('hash a file and set a terms URI first');
    setStatus('preparing…');
    setRegisterResult(null);
    try {
      const wc = await walletClient();
      const pc = publicClient();
      const price = parseEther(priceEth || '0');
      let splits = '0x0000000000000000000000000000000000000000' as Address;

      if (payoutMode === 'existing') {
        if (!/^0x[0-9a-fA-F]{40}$/.test(existingSplits)) throw new Error('invalid splits address');
        splits = existingSplits as Address;
      } else if (payoutMode === 'new') {
        if (splitBpsTotal !== 10000) throw new Error(`split percentages must total 100 (now ${splitBpsTotal / 100})`);
        if (splitRows.some((r) => !/^0x[0-9a-fA-F]{40}$/.test(r.address))) throw new Error('invalid recipient address');
        setStatus('creating splits — confirm in wallet…');
        const createHash = await wc.writeContract({
          address: SPLITS_FACTORY_ADDRESS,
          abi: SPLITS_FACTORY_ABI,
          functionName: 'createSplits',
          args: [
            splitRows.map((r) => r.address as Address),
            splitRows.map((r) => BigInt(Math.round(parseFloat(r.pct) * 100))),
          ],
        });
        const receipt = await pc.waitForTransactionReceipt({ hash: createHash });
        const logs = parseEventLogs({ abi: SPLITS_FACTORY_ABI, logs: receipt.logs, eventName: 'SplitsCreated' });
        splits = (logs[0].args as { splits: Address }).splits;
        setStatus(`splits created at ${splits.slice(0, 10)}… — registering IP…`);
      } else {
        setStatus('registering — confirm in wallet…');
      }

      const predicted = (await pc.readContract({
        address: GHOST_IP_ADDRESS,
        abi: GHOST_IP_ABI,
        functionName: 'nextIpId',
      })) as bigint;

      const hash = await wc.writeContract({
        address: GHOST_IP_ADDRESS,
        abi: GHOST_IP_ABI,
        functionName: 'register',
        args: [contentHash as `0x${string}`, termsURI, splits, price],
      });
      await pc.waitForTransactionReceipt({ hash });
      setRegisterResult({ txHash: hash, ipId: predicted.toString() });
      setStatus('');
    } catch (e) {
      setStatus(`error: ${e instanceof Error ? e.message.slice(0, 160) : String(e)}`);
    }
  };

  // ── license helpers ──
  const loadAsset = async (id?: string) => {
    const useId = id ?? ipIdInput;
    if (!/^\d+$/.test(useId)) return;
    setAssetError('');
    try {
      const a = await readAsset(publicClient(), BigInt(useId));
      if (a.owner === '0x0000000000000000000000000000000000000000') throw new Error('unknown asset');
      setAsset(a);
    } catch {
      setAsset(null);
      setAssetError('asset not found (wrong ipId or contracts not on this chain)');
    }
  };

  const loadMine = async () => {
    if (!walletAddr) return;
    setStatus('scanning…');
    try {
      const pc = publicClient();
      const [assets, lics] = await Promise.all([
        assetsOwnedBy(pc, walletAddr),
        licensesIssuedTo(pc, walletAddr),
      ]);
      setMyAssets(assets);
      setMyLicenses(lics);
      setStatus('');
    } catch (e) {
      setStatus(`scan error: ${e instanceof Error ? e.message.slice(0, 120) : String(e)}`);
    }
  };

  const handleIssue = async () => {
    if (!asset || !/^0x[0-9a-fA-F]{40}$/.test(issueTo)) return setStatus('valid recipient required');
    setStatus('issuing license — confirm in wallet…');
    try {
      const wc = await walletClient();
      const hash = await wc.writeContract({
        address: GHOST_IP_ADDRESS,
        abi: GHOST_IP_ABI,
        functionName: 'issue',
        args: [BigInt(ipIdInput), issueTo as Address, issueTerms],
      });
      await publicClient().waitForTransactionReceipt({ hash });
      setLicTx(hash);
      setStatus('');
    } catch (e) {
      setStatus(`error: ${e instanceof Error ? e.message.slice(0, 160) : String(e)}`);
    }
  };

  const handleMint = async () => {
    if (!asset) return;
    setStatus('minting license — confirm in wallet…');
    try {
      const wc = await walletClient();
      const hash = await wc.writeContract({
        address: GHOST_IP_ADDRESS,
        abi: GHOST_IP_ABI,
        functionName: 'mint',
        args: [BigInt(ipIdInput)],
        value: asset.price,
      });
      await publicClient().waitForTransactionReceipt({ hash });
      setLicTx(hash);
      setStatus('');
    } catch (e) {
      setStatus(`error: ${e instanceof Error ? e.message.slice(0, 160) : String(e)}`);
    }
  };

  // ── vault helpers ──
  const handleEncrypt = async () => {
    if (!vaultFile || !/^\d+$/.test(vaultIpId)) return setStatus('file + numeric ipId required');
    setVaultBusy(true);
    setStatus('encrypting — first run downloads lit client…');
    try {
      const data = new Uint8Array(await vaultFile.arrayBuffer());
      const doc = await encryptForLicense({ ipId: vaultIpId, chainId: CHAIN.id, data });
      setVaultOut(JSON.stringify(doc, null, 2));
      setStatus('');
    } catch (e) {
      setStatus(`encrypt error: ${e instanceof Error ? e.message.slice(0, 160) : String(e)}`);
    } finally {
      setVaultBusy(false);
    }
  };

  const handleDecrypt = async () => {
    setVaultBusy(true);
    setDecryptResult('');
    setStatus('decrypting — sign the auth message (no transaction)…');
    try {
      const vault = JSON.parse(decryptIn) as VaultDocument;
      const wc = await walletClient();
      const auth = await makeWalletAuthContext(wc, window.location.host);
      const out = await decryptVault(vault, auth);
      const text = typeof out === 'string' ? out : new TextDecoder().decode(out);
      setDecryptResult(text);
      setStatus('');
    } catch (e) {
      setStatus(`decrypt error: ${e instanceof Error ? e.message.slice(0, 160) : String(e)}`);
    } finally {
      setVaultBusy(false);
    }
  };

  const downloadJson = (json: string, name: string) => {
    const blob = new Blob([json], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const tabs: Array<{ key: Tab; label: string }> = [
    { key: 'register', label: 'Register IP' },
    { key: 'licenses', label: 'Licenses' },
    { key: 'vault', label: 'Encrypted Vault' },
  ];

  return (
    <div className="min-h-screen bg-[radial-gradient(1200px_circle_at_20%_-10%,rgba(176,128,92,0.12),transparent_45%),radial-gradient(900px_circle_at_90%_10%,rgba(124,77,255,0.1),transparent_40%),linear-gradient(180deg,var(--background),#03040a)]">
      <div className="mx-auto flex min-h-screen max-w-2xl flex-col gap-8 px-4 py-10 md:px-6">

        <header className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <span className="text-xl">🏛️</span>
            <div className="text-xs font-semibold tracking-[0.18em] text-amber-300">IP PORTAL</div>
          </div>
          <div className="flex items-center gap-2">
            <Link href="/attest" className="rounded-full border border-[var(--border)] bg-black/20 px-3 py-1.5 text-[11px] text-[var(--muted)] transition hover:text-white">
              Attest
            </Link>
            <Link href="/dashboard" className="rounded-full border border-[var(--border)] bg-black/20 px-3 py-1.5 text-[11px] text-[var(--muted)] transition hover:text-white">
              Dashboard
            </Link>
          </div>
        </header>

        <section className="text-center">
          <h1 className="text-2xl font-bold tracking-tight text-[#f2eee4] sm:text-3xl">IP Portal</h1>
          <p className="mt-2 text-sm text-[var(--muted)]">
            Self-sovereign IP registry · license NFTs · splits · encrypted vaults — no platform dependencies
          </p>
        </section>

        {!DEPLOYED && (
          <div className="rounded-xl border border-amber-700/40 bg-amber-900/10 px-4 py-3 text-[12px] text-amber-300/90 space-y-1">
            <p className="font-semibold">Contracts not configured for this deployment.</p>
            <p className="text-[var(--muted)]">
              Deploy with <code className="font-mono text-amber-200">forge script script/DeployGhostIP.s.sol --rpc-url base --broadcast</code> then
              set <code className="font-mono text-amber-200">NEXT_PUBLIC_GHOST_IP_ADDRESS</code> + <code className="font-mono text-amber-200">NEXT_PUBLIC_SPLITS_FACTORY_ADDRESS</code>.
            </p>
          </div>
        )}

        <div className="flex rounded-xl border border-[var(--border)] bg-black/20 p-1 gap-1">
          {tabs.map((t) => (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              className={`flex-1 rounded-lg px-3 py-2 text-xs font-semibold transition ${
                tab === t.key
                  ? 'bg-amber-900/20 text-amber-300 border border-amber-700/30'
                  : 'text-[var(--muted)] hover:text-white'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {status && (
          <div className="rounded-lg border border-[var(--border)] bg-black/30 px-4 py-2.5 text-[12px] text-[#c8bfb0]">
            {status}
          </div>
        )}

        {/* ── Register ── */}
        {tab === 'register' && (
          <div className={cardCls}>
            <div>
              <h2 className="text-base font-semibold text-[#f2eee4]">Register an IP asset</h2>
              <p className="mt-1 text-[12px] text-[var(--muted)]">
                Binds a content hash to license terms on-chain. Create the terms document first with the{' '}
                <Link href="/attest" className="text-amber-300 hover:underline">attest tool</Link> and paste its
                IPFS URI below — provenance lives in the attestation, this contract is the enforceable index.
              </p>
            </div>

            <div className="space-y-3">
              <div>
                <label className={labelCls}>Content file</label>
                <input
                  type="file"
                  onChange={(e) => {
                    const f = e.target.files?.[0] ?? null;
                    setFile(f);
                    if (f) hashFile(f);
                  }}
                  className="w-full text-[12px] text-[var(--muted)] file:mr-3 file:rounded-lg file:border file:border-[var(--border)] file:bg-black/30 file:px-3 file:py-1.5 file:text-[11px] file:text-[#c8bfb0]"
                />
                {contentHash && (
                  <p className="mt-1 font-mono text-[10px] text-emerald-400/80 break-all">keccak256: {contentHash}</p>
                )}
              </div>

              <div>
                <label className={labelCls}>Terms URI (ipfs:// license terms / attestation)</label>
                <input value={termsURI} onChange={(e) => setTermsURI(e.target.value)} placeholder="ipfs://…" className={inputCls} />
              </div>

              <div>
                <label className={labelCls}>Public mint price (ETH — 0 = grants only)</label>
                <input value={priceEth} onChange={(e) => setPriceEth(e.target.value)} placeholder="0" className={inputCls} />
              </div>

              <div>
                <label className={labelCls}>Proceeds payout</label>
                <div className="flex gap-2 mb-2">
                  {(['owner', 'existing', 'new'] as const).map((m) => (
                    <button
                      key={m}
                      onClick={() => setPayoutMode(m)}
                      className={`flex-1 rounded-lg border px-2 py-1.5 text-[11px] font-semibold transition ${
                        payoutMode === m
                          ? 'border-amber-700/50 bg-amber-900/20 text-amber-300'
                          : 'border-[var(--border)] text-[var(--muted)] hover:text-white'
                      }`}
                    >
                      {m === 'owner' ? 'My wallet' : m === 'existing' ? 'Existing splits' : 'New split'}
                    </button>
                  ))}
                </div>

                {payoutMode === 'existing' && (
                  <input value={existingSplits} onChange={(e) => setExistingSplits(e.target.value)} placeholder="0x… splits / payout address" className={inputCls} />
                )}

                {payoutMode === 'new' && (
                  <div className="space-y-2">
                    {splitRows.map((row, i) => (
                      <div key={i} className="flex gap-2">
                        <input
                          value={row.address}
                          onChange={(e) =>
                            setSplitRows(splitRows.map((r, j) => (j === i ? { ...r, address: e.target.value } : r)))
                          }
                          placeholder="0x… recipient"
                          className={inputCls}
                        />
                        <input
                          value={row.pct}
                          onChange={(e) =>
                            setSplitRows(splitRows.map((r, j) => (j === i ? { ...r, pct: e.target.value } : r)))
                          }
                          placeholder="%"
                          className="w-20 rounded-lg border border-[var(--border)] bg-black/30 px-2 py-2 text-sm text-[#f2eee4] focus:border-amber-600/50 focus:outline-none"
                        />
                        {splitRows.length > 1 && (
                          <button
                            onClick={() => setSplitRows(splitRows.filter((_, j) => j !== i))}
                            className="px-2 text-[var(--muted)] hover:text-red-400"
                          >
                            ×
                          </button>
                        )}
                      </div>
                    ))}
                    <div className="flex items-center justify-between">
                      <button
                        onClick={() => setSplitRows([...splitRows, { address: '', pct: '' }])}
                        className="text-[11px] text-amber-300 hover:underline"
                      >
                        + add recipient
                      </button>
                      <span className={`text-[11px] ${splitBpsTotal === 10000 ? 'text-emerald-400' : 'text-red-400'}`}>
                        total {splitBpsTotal / 100}%
                      </span>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {registerResult && (
              <div className="rounded-lg border border-emerald-800/40 bg-emerald-900/10 px-4 py-3 space-y-1">
                <p className="text-sm text-emerald-400">✓ IP asset registered{registerResult.ipId ? ` — ipId ${registerResult.ipId}` : ''}</p>
                <a href={`${EXPLORER}/tx/${registerResult.txHash}`} target="_blank" rel="noopener noreferrer" className="text-[11px] text-[rgb(200,180,255)] hover:underline">
                  View tx on Basescan ↗
                </a>
              </div>
            )}

            <button onClick={handleRegister} disabled={!DEPLOYED || !walletAddr || !contentHash || !termsURI} className={btnCls}>
              {!walletAddr ? 'Connect wallet first' : payoutMode === 'new' ? 'Create splits + register (2 txs)' : 'Register on-chain'}
            </button>
          </div>
        )}

        {/* ── Licenses ── */}
        {tab === 'licenses' && (
          <div className="space-y-6">
            <div className={cardCls}>
              <div>
                <h2 className="text-base font-semibold text-[#f2eee4]">Asset lookup</h2>
              </div>
              <div className="flex gap-2">
                <input value={ipIdInput} onChange={(e) => setIpIdInput(e.target.value.replace(/\D/g, ''))} placeholder="ipId" className={inputCls} />
                <button onClick={() => loadAsset()} disabled={!DEPLOYED} className="rounded-lg border border-[var(--border)] px-4 text-sm text-[#c8bfb0] hover:text-white disabled:opacity-50">
                  Load
                </button>
              </div>
              {assetError && <p className="text-[12px] text-red-400">{assetError}</p>}

              {asset && (
                <div className="space-y-4">
                  <div className="rounded-lg border border-[var(--border)] bg-black/20 px-4 py-3 space-y-1 text-[12px]">
                    <p className="text-[var(--muted)]">owner <span className="font-mono text-[#c8bfb0] break-all">{asset.owner}</span></p>
                    <p className="text-[var(--muted)]">contentHash <span className="font-mono text-[#c8bfb0] break-all">{asset.contentHash}</span></p>
                    <p className="text-[var(--muted)]">terms <span className="font-mono text-[#c8bfb0] break-all">{asset.termsURI || '—'}</span></p>
                    <p className="text-[var(--muted)]">
                      price <span className="text-[#c8bfb0]">{asset.price > 0n ? `${formatEther(asset.price)} ETH` : 'grants only'}</span>
                      {' · '}splits <span className="font-mono text-[#c8bfb0]">{asset.splits === '0x0000000000000000000000000000000000000000' ? 'owner direct' : asset.splits}</span>
                    </p>
                  </div>

                  {walletAddr && asset.owner.toLowerCase() === walletAddr.toLowerCase() && (
                    <div className="space-y-2">
                      <label className={labelCls}>Grant a license (owner)</label>
                      <input value={issueTo} onChange={(e) => setIssueTo(e.target.value)} placeholder="0x… licensee" className={inputCls} />
                      <input value={issueTerms} onChange={(e) => setIssueTerms(e.target.value)} placeholder="per-license terms URI (optional)" className={inputCls} />
                      <button onClick={handleIssue} disabled={!DEPLOYED} className={btnCls}>Issue license</button>
                    </div>
                  )}

                  {asset.price > 0n && (
                    <button onClick={handleMint} disabled={!DEPLOYED || !walletAddr} className={btnCls}>
                      Mint license — {formatEther(asset.price)} ETH
                    </button>
                  )}

                  {licTx && (
                    <a href={`${EXPLORER}/tx/${licTx}`} target="_blank" rel="noopener noreferrer" className="block text-[11px] text-emerald-400 hover:underline">
                      ✓ license tx confirmed — view on Basescan ↗
                    </a>
                  )}
                </div>
              )}
            </div>

            <div className={cardCls}>
              <div className="flex items-center justify-between">
                <h2 className="text-base font-semibold text-[#f2eee4]">Mine</h2>
                <button onClick={loadMine} disabled={!DEPLOYED || !walletAddr} className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-[11px] text-[#c8bfb0] hover:text-white disabled:opacity-50">
                  Scan wallet
                </button>
              </div>
              {myAssets.length > 0 && (
                <div>
                  <p className={labelCls}>IP assets I own</p>
                  <div className="flex flex-wrap gap-2">
                    {myAssets.map((id) => (
                      <button
                        key={id.toString()}
                        onClick={() => { setIpIdInput(id.toString()); loadAsset(id.toString()); }}
                        className="rounded-lg border border-amber-700/40 bg-amber-900/10 px-3 py-1 font-mono text-[11px] text-amber-300 hover:bg-amber-900/20"
                      >
                        ip #{id.toString()}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {myLicenses.length > 0 && (
                <div>
                  <p className={labelCls}>Licenses I hold</p>
                  <div className="flex flex-wrap gap-2">
                    {myLicenses.map((l) => (
                      <span key={l.licenseId.toString()} className="rounded-lg border border-[var(--border)] bg-black/20 px-3 py-1 font-mono text-[11px] text-[#c8bfb0]">
                        license #{l.licenseId.toString()} → ip #{l.ipId.toString()}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {myAssets.length === 0 && myLicenses.length === 0 && (
                <p className="text-[12px] text-[var(--muted)]">Scan the connected wallet for registered IP and held licenses.</p>
              )}
            </div>
          </div>
        )}

        {/* ── Vault ── */}
        {tab === 'vault' && (
          <div className="space-y-6">
            <div className={cardCls}>
              <div>
                <h2 className="text-base font-semibold text-[#f2eee4]">Encrypt for license holders</h2>
                <p className="mt-1 text-[12px] text-[var(--muted)]">
                  Content is encrypted in this browser — plaintext never leaves the device. Decryption is released
                  only to wallets holding a license NFT for the ipId (Lit network evaluates the on-chain read).
                </p>
              </div>
              <div className="space-y-3">
                <div>
                  <label className={labelCls}>ipId to gate on</label>
                  <input value={vaultIpId} onChange={(e) => setVaultIpId(e.target.value.replace(/\D/g, ''))} placeholder="ipId" className={inputCls} />
                </div>
                <div>
                  <label className={labelCls}>File</label>
                  <input
                    type="file"
                    onChange={(e) => setVaultFile(e.target.files?.[0] ?? null)}
                    className="w-full text-[12px] text-[var(--muted)] file:mr-3 file:rounded-lg file:border file:border-[var(--border)] file:bg-black/30 file:px-3 file:py-1.5 file:text-[11px] file:text-[#c8bfb0]"
                  />
                </div>
              </div>
              <button onClick={handleEncrypt} disabled={!DEPLOYED || vaultBusy || !vaultFile || !vaultIpId} className={btnCls}>
                {vaultBusy ? 'working…' : 'Encrypt'}
              </button>
              {vaultOut && (
                <div className="space-y-2">
                  <p className="text-[12px] text-emerald-400">✓ encrypted — vault document ready</p>
                  <button onClick={() => downloadJson(vaultOut, `vault-ip${vaultIpId}.json`)} className={btnCls}>
                    Download vault JSON
                  </button>
                  <p className="text-[11px] text-[var(--muted)]">
                    Pin this JSON to IPFS (Lighthouse) and share the CID — license holders decrypt it here.
                  </p>
                </div>
              )}
            </div>

            <div className={cardCls}>
              <div>
                <h2 className="text-base font-semibold text-[#f2eee4]">Decrypt a vault</h2>
                <p className="mt-1 text-[12px] text-[var(--muted)]">
                  Paste the vault JSON. You sign an auth message (no transaction); Lit nodes check your license on-chain before releasing the key.
                </p>
              </div>
              <textarea
                value={decryptIn}
                onChange={(e) => setDecryptIn(e.target.value)}
                placeholder='{"version":"ghost-lit-vault/1", …}'
                rows={5}
                className={`${inputCls} font-mono text-[11px]`}
              />
              <button onClick={handleDecrypt} disabled={!DEPLOYED || vaultBusy || !decryptIn.trim() || !walletAddr} className={btnCls}>
                {!walletAddr ? 'Connect wallet first' : vaultBusy ? 'working…' : 'Decrypt'}
              </button>
              {decryptResult && (
                <div className="rounded-lg border border-emerald-800/40 bg-emerald-900/10 px-4 py-3">
                  <p className="mb-1 text-[11px] font-semibold text-emerald-400">✓ decrypted</p>
                  <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] text-[#c8bfb0]">{decryptResult.slice(0, 4000)}</pre>
                </div>
              )}
            </div>
          </div>
        )}

        <footer className="text-center text-[10px] text-[var(--muted)]">
          immutable contracts · no admin keys · encryption layer swappable — registered IP and licenses never depend on it
        </footer>
      </div>
    </div>
  );
}

export default function IpPortal() {
  return (
    <Suspense fallback={<div className="flex min-h-screen items-center justify-center text-sm text-[var(--muted)]">Loading…</div>}>
      <IpPortalInner />
    </Suspense>
  );
}
