'use client';

/**
 * nftbackpack.ninja — view and act through an NFT's ERC-6551 backpack.
 *
 * Left rail: wallet + saved backpacks. Right: the selected backpack's
 * inventory (native + token watchlist), authority line, DEX approvals,
 * and one-signature action templates (transfer, approve+swap, revoke)
 * executed through TBA.execute / executeBatch by the NFT's owner.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { usePrivy, useWallets } from '@privy-io/react-auth';
import {
  createPublicClient,
  createWalletClient,
  custom,
  http,
  formatEther,
  type Address,
  type PublicClient,
} from 'viem';
import { base, gnosis, mainnet } from 'viem/chains';
import { COLLECTION_REGISTRY } from '../services/collection-registry';
import {
  BACKPACK_CHAINS,
  DEX_ROUTERS,
  TOKEN_WATCHLIST,
  TBA_ABI,
  ERC20_ABI,
  AERODROME_ROUTER_ABI,
  UNI_V2_ROUTER_ABI,
  loadInventory,
  opTransferToken,
  opApprove,
  buildApproveAndSwap,
  parseUnits,
  formatUnits,
  normAddr,
  loadHeldNfts,
  resolveNftPlayer,
  opTransferNft,
  COLLECTION_PLAYER_URL,
  loadPowHolding,
  POWNFT,
  POWNFT_ABI,
  type BackpackInventory,
  type HeldNft,
  type NftPlayer,
  type PlayerTrack,
  type PowHolding,
  type TbaOperation,
} from '../lib/backpack';

const VIEM_CHAINS: Record<number, (typeof base) | (typeof gnosis) | (typeof mainnet)> = {
  8453: base,
  1: mainnet,
  100: gnosis,
};

const ZERO = '0x0000000000000000000000000000000000000000' as Address;

interface SavedBackpack {
  collectionId: string;
  contract: Address;
  chainId: number;
  tokenId: string;
  label: string;
}

const LS_KEY = 'nftbackpack:backpacks';

function loadSaved(): SavedBackpack[] {
  if (typeof window === 'undefined') return [];
  try {
    return JSON.parse(localStorage.getItem(LS_KEY) || '[]') as SavedBackpack[];
  } catch {
    return [];
  }
}

const ERC721_ABI = [
  {
    name: 'ownerOf',
    type: 'function',
    stateMutability: 'view',
    inputs: [{ name: 'tokenId', type: 'uint256' }],
    outputs: [{ type: 'address' }],
  },
] as const;

export default function BackpackPage() {
  const { login, authenticated, ready } = usePrivy();
  const { wallets } = useWallets();
  const wallet = wallets[0];
  const walletAddr = wallet?.address as Address | undefined;

  const collections = useMemo(() => Object.values(COLLECTION_REGISTRY), []);
  const [backpacks, setBackpacks] = useState<SavedBackpack[]>([]);
  const [selected, setSelected] = useState<SavedBackpack | null>(null);
  const [collectionId, setCollectionId] = useState('chonk');
  const [tokenIdInput, setTokenIdInput] = useState('');
  const [addError, setAddError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const [inventory, setInventory] = useState<BackpackInventory | null>(null);
  const [heldNfts, setHeldNfts] = useState<HeldNft[]>([]);
  const [players, setPlayers] = useState<Record<string, NftPlayer>>({});
  const [resolving, setResolving] = useState<string | null>(null);
  const [activeTrack, setActiveTrack] = useState<string | null>(null);
  const [ownReload, setOwnReload] = useState(0);
  const [nftSendKey, setNftSendKey] = useState('');
  const [nftSendTo, setNftSendTo] = useState('');
  const [nftSendAmt, setNftSendAmt] = useState('1');
  const [pow, setPow] = useState<PowHolding | null>(null);
  const [inventoryError, setInventoryError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // action state
  const [transferToken, setTransferToken] = useState('');
  const [transferTo, setTransferTo] = useState('');
  const [transferAmt, setTransferAmt] = useState('');
  const [swapFrom, setSwapFrom] = useState('');
  const [swapTo, setSwapTo] = useState('');
  const [swapAmt, setSwapAmt] = useState('');
  const [slippage, setSlippage] = useState('1');
  const [quote, setQuote] = useState<string | null>(null);
  const [actionStatus, setActionStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const saved = loadSaved();
    setBackpacks(saved);
    if (saved.length && !selected) setSelected(saved[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const persist = (list: SavedBackpack[]) => {
    setBackpacks(list);
    localStorage.setItem(LS_KEY, JSON.stringify(list));
  };

  const clientFor = useCallback(
    (chainId: number): PublicClient =>
      createPublicClient({
        chain: VIEM_CHAINS[chainId] ?? base,
        transport: http(BACKPACK_CHAINS[chainId].rpcUrl),
      }) as PublicClient,
    [],
  );

  const addBackpack = async () => {
    setAddError(null);
    const col = collections.find((c) => c.id === collectionId);
    if (!col) return;
    const id = tokenIdInput.trim();
    if (!/^\d+$/.test(id)) return setAddError('token id must be a number');
    setAdding(true);
    try {
      const client = clientFor(col.chainId);
      const contract = normAddr(col.contract);
      const owner = (await client.readContract({
        address: contract,
        abi: ERC721_ABI,
        functionName: 'ownerOf',
        args: [BigInt(id)],
      })) as Address;
      const label = `${col.name} #${id}`;
      const bp: SavedBackpack = {
        collectionId: col.id,
        contract,
        chainId: col.chainId,
        tokenId: id,
        label,
      };
      const list = [...backpacks.filter((b) => !(b.contract === bp.contract && b.tokenId === bp.tokenId)), bp];
      persist(list);
      setSelected(bp);
      setTokenIdInput('');
      if (walletAddr && owner.toLowerCase() !== walletAddr.toLowerCase()) {
        setAddError(`note: owned by ${owner.slice(0, 8)}… — you can view but not act`);
      }
    } catch (e) {
      setAddError(e instanceof Error ? e.message.slice(0, 120) : 'lookup failed');
    } finally {
      setAdding(false);
    }
  };

  const refresh = useCallback(async () => {
    if (!selected) return;
    setLoading(true);
    setInventoryError(null);
    setQuote(null);
    setHeldNfts([]);
    setPow(null);
    try {
      const client = clientFor(selected.chainId);
      const inv = await loadInventory(
        client,
        selected.chainId,
        selected.contract,
        BigInt(selected.tokenId),
      );
      setInventory(inv);
      if (inv.deployed) {
        loadHeldNfts(client, inv.tba, selected.chainId)
          .then(setHeldNfts)
          .catch(() => {});
      }
      if (selected.collectionId === 'pownft') {
        loadPowHolding(client, BigInt(selected.tokenId))
          .then(setPow)
          .catch(() => {});
      }
    } catch (e) {
      setInventory(null);
      setInventoryError(e instanceof Error ? e.message.slice(0, 160) : 'inventory failed');
    } finally {
      setLoading(false);
    }
  }, [selected, clientFor]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    setPlayers({});
    setActiveTrack(null);
    if (selected && (selected.collectionId === 'chonk' || selected.collectionId === 'pownft')) {
      void playOwn();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

  const isOwner =
    !!walletAddr && !!inventory?.owner &&
    inventory.owner.toLowerCase() === walletAddr.toLowerCase();

  const ensureChain = async () => {
    if (!wallet || !selected) throw new Error('no wallet');
    if (Number(wallet.chainId?.split(':')[1] ?? wallet.chainId) !== selected.chainId) {
      await wallet.switchChain(selected.chainId);
    }
    const provider = await wallet.getEthereumProvider();
    return createWalletClient({
      account: walletAddr!,
      chain: VIEM_CHAINS[selected.chainId] ?? base,
      transport: custom(provider),
    });
  };

  const runOps = async (ops: TbaOperation[], label: string) => {
    if (!inventory || !selected) return;
    setBusy(true);
    setActionStatus(`${label}: confirm in wallet…`);
    try {
      const wc = await ensureChain();
      const hash =
        ops.length === 1
          ? await wc.writeContract({
              address: inventory.tba,
              abi: TBA_ABI,
              functionName: 'execute',
              args: [ops[0].to, ops[0].value, ops[0].data, ops[0].operation],
            })
          : await wc.writeContract({
              address: inventory.tba,
              abi: TBA_ABI,
              functionName: 'executeBatch',
              args: [ops.map((o) => ({ to: o.to, value: o.value, data: o.data, operation: o.operation }))],
            });
      setActionStatus(`${label}: waiting for ${hash.slice(0, 10)}…`);
      await clientFor(selected.chainId).waitForTransactionReceipt({ hash });
      setActionStatus(`${label}: confirmed — ${BACKPACK_CHAINS[selected.chainId].explorer}/tx/${hash}`);
      refresh();
    } catch (e) {
      setActionStatus(`${label} failed: ${e instanceof Error ? e.message.slice(0, 140) : 'error'}`);
    } finally {
      setBusy(false);
    }
  };

  const doTransfer = async () => {
    const t = inventory?.tokens.find((x) => x.config.symbol === transferToken);
    if (!t || !transferTo || !transferAmt || !selected) return;
    await runOps(
      [opTransferToken(t.config.address, transferTo as Address, parseUnits(transferAmt, t.config.decimals))],
      `transfer ${transferAmt} ${t.config.symbol}`,
    );
  };

  const playNft = async (n: HeldNft) => {
    if (!selected) return;
    const key = `${n.contract}:${n.tokenId}`;
    setResolving(key);
    try {
      const p = await resolveNftPlayer(
        clientFor(selected.chainId), n.contract, n.tokenId, n.standard, n.playerUrl,
      );
      setPlayers((prev) => ({ ...prev, [key]: p }));
    } catch {
      setPlayers((prev) => ({ ...prev, [key]: { kind: 'none' } }));
    }
    setResolving(null);
  };

  const playOwn = async () => {
    if (!selected) return;
    setResolving('own');
    try {
      const p = await resolveNftPlayer(
        clientFor(selected.chainId), selected.contract, BigInt(selected.tokenId), '721',
        COLLECTION_PLAYER_URL[selected.collectionId],
      );
      setPlayers((prev) => ({ ...prev, own: p }));
    } catch {
      setPlayers((prev) => ({ ...prev, own: { kind: 'none' } }));
    }
    setResolving(null);
  };

  const attestTrack = async (t: PlayerTrack, subject: string) => {
    let sha256: string | undefined, bytes: number | undefined;
    try {
      const r = await fetch(`/api/attest/hash?url=${encodeURIComponent(t.src)}`);
      if (r.ok) {
        const d = await r.json() as { sha256?: string; bytes?: number };
        sha256 = d.sha256; bytes = d.bytes;
      }
    } catch { /* attestation still works — hash just omitted */ }
    const content = {
      type: 'music-authorship',
      title: t.title ?? null,
      artist: t.artist ?? null,
      audio: { url: t.src, ...(sha256 ? { sha256, bytes } : {}) },
      source: 'purebpm',
      statement: 'The subject NFT is the credited author and IP holder of this recording.',
    };
    const q = new URLSearchParams({
      kind: 'statement',
      subject,
      ref: t.src,
      content: JSON.stringify(content),
    });
    window.open(`/attest?${q.toString()}`, '_blank');
  };

  const renderPlayer = (key: string, player: NftPlayer, compact = false, attestSubject?: string) => (
    player.tracks?.length ? (
      <div className="bp-tracks">
        {player.tracks.map((t, i) => {
          const tkey = `${key}:${i}`;
          const active = activeTrack === tkey;
          return (
            <div key={tkey}>
              <div className="bp-trackrow">
                <button className="bp-mini" onClick={() => setActiveTrack(active ? null : tkey)}>
                  {active ? '■' : '▶'}
                </button>
                <span className="bp-tracktitle">
                  {t.title || `track ${i + 1}`}{t.artist ? ` — ${t.artist}` : ''}
                </span>
                {attestSubject && (
                  <button
                    className="bp-mini"
                    title="sign an authorship/IP declaration for this track"
                    onClick={() => attestTrack(t, attestSubject)}
                  >
                    attest
                  </button>
                )}
              </div>
              {active && t.kind === 'audio' && (
                <audio className="bp-audio" controls autoPlay src={t.src} />
              )}
              {active && t.kind === 'iframe' && (
                <iframe
                  className="bp-embed bp-embed-sm" src={t.src} title={t.title || 'track'}
                  sandbox={compact ? 'allow-scripts allow-popups' : 'allow-scripts allow-same-origin allow-popups'} loading="lazy"
                />
              )}
            </div>
          );
        })}
        {player.profileUrl && (
          <a className="bp-note" href={player.profileUrl} target="_blank" rel="noreferrer">
            artist on purebpm ↗
          </a>
        )}
      </div>
    ) : (
      <>
        {player.kind === 'audio' && player.src && (
          <audio className="bp-audio" controls preload="none" src={player.src} />
        )}
        {player.kind === 'iframe' && player.src && (
          <iframe
            className={compact ? 'bp-embed bp-embed-atom' : 'bp-embed'}
            src={player.src} title={player.title || 'player'}
            sandbox={compact ? 'allow-scripts allow-popups' : 'allow-scripts allow-same-origin allow-popups'}
            loading="lazy"
          />
        )}
        {player.kind === 'none' && (
          <div className="bp-note">no playable audio found</div>
        )}
      </>
    )
  );

  const doSendNft = async () => {
    if (!inventory || !selected || !nftSendKey || !nftSendTo) return;
    const n = heldNfts.find((x) => `${x.contract}:${x.tokenId}` === nftSendKey);
    if (!n) return;
    await runOps(
      [opTransferNft(n.standard, n.contract, inventory.tba, nftSendTo as Address, n.tokenId, BigInt(nftSendAmt || '1'))],
      `send ${n.name} #${n.tokenId}`,
    );
  };

  const doRevoke = async (token: Address, spender: Address, symbol: string) => {
    await runOps([opApprove(token, spender, 0n)], `revoke ${symbol} approval`);
  };

  const doQuote = async () => {
    if (!selected) return;
    const dex = (DEX_ROUTERS[selected.chainId] ?? [])[0];
    const from = inventory?.tokens.find((x) => x.config.symbol === swapFrom);
    const to = TOKEN_WATCHLIST[selected.chainId]?.find((x) => x.symbol === swapTo);
    if (!dex || !from || !to || !swapAmt) return;
    try {
      const client = clientFor(selected.chainId);
      const amountIn = parseUnits(swapAmt, from.config.decimals);
      let out: bigint;
      if (dex.kind === 'aerodrome' && dex.factory) {
        const amounts = (await client.readContract({
          address: dex.router,
          abi: AERODROME_ROUTER_ABI,
          functionName: 'getAmountsOut',
          args: [amountIn, [{ from: from.config.address, to: to.address, stable: false, factory: dex.factory }]],
        })) as bigint[];
        out = amounts[amounts.length - 1];
      } else {
        const amounts = (await client.readContract({
          address: dex.router,
          abi: UNI_V2_ROUTER_ABI,
          functionName: 'getAmountsOut',
          args: [amountIn, [from.config.address, to.address]],
        })) as bigint[];
        out = amounts[amounts.length - 1];
      }
      setQuote(formatUnits(out, to.decimals));
    } catch {
      setQuote('quote failed — no route?');
    }
  };

  const doSwap = async () => {
    if (!selected || !inventory || !quote || quote.startsWith('quote failed')) return;
    const dex = (DEX_ROUTERS[selected.chainId] ?? [])[0];
    const from = inventory.tokens.find((x) => x.config.symbol === swapFrom);
    const to = TOKEN_WATCHLIST[selected.chainId]?.find((x) => x.symbol === swapTo);
    if (!dex || !from || !to || !swapAmt) return;
    const amountIn = parseUnits(swapAmt, from.config.decimals);
    const quoted = parseUnits(quote, to.decimals);
    const slipBps = BigInt(Math.max(0, Math.min(5000, Math.round(parseFloat(slippage || '1') * 100))));
    const minOut = (quoted * (10000n - slipBps)) / 10000n;
    await runOps(
      buildApproveAndSwap(dex, from.config, to, amountIn, minOut, inventory.tba),
      `swap ${swapAmt} ${from.config.symbol} → ${to.symbol}`,
    );
  };

  const doPowWithdraw = async () => {
    if (!selected || !pow) return;
    setBusy(true);
    setActionStatus('withdraw: confirm in wallet…');
    try {
      const wc = await ensureChain();
      const hash = await wc.writeContract({
        address: POWNFT.contract,
        abi: POWNFT_ABI,
        functionName: 'withdraw',
        args: [BigInt(selected.tokenId), pow.lastTokenId],
      });
      setActionStatus(`withdraw: waiting for ${hash.slice(0, 10)}…`);
      await clientFor(selected.chainId).waitForTransactionReceipt({ hash });
      setActionStatus(`withdraw: confirmed — ${BACKPACK_CHAINS[selected.chainId].explorer}/tx/${hash}`);
      refresh();
    } catch (e) {
      setActionStatus(`withdraw failed: ${e instanceof Error ? e.message.slice(0, 140) : 'error'}`);
    } finally {
      setBusy(false);
    }
  };

  const chain = selected ? BACKPACK_CHAINS[selected.chainId] : null;
  const tokensWithBalance = inventory?.tokens.filter((t) => t.balance > 0n) ?? [];
  const dexes = selected ? DEX_ROUTERS[selected.chainId] ?? [] : [];

  return (
    <main className="bp-shell">
      {/* ── left rail ─────────────────────────────────────────── */}
      <aside className="bp-rail">
        <div className="bp-brand">
          <BackpackIcon />
          <div>
            <div className="bp-title">nftbackpack</div>
            <div className="bp-sub">act through your NFT</div>
          </div>
        </div>

        {!authenticated ? (
          <button className="bp-btn bp-primary" onClick={login} disabled={!ready}>
            connect wallet
          </button>
        ) : (
          <div className="bp-wallet">
            <span className="bp-dot" /> {walletAddr?.slice(0, 6)}…{walletAddr?.slice(-4)}
          </div>
        )}

        <div className="bp-section-label">add a backpack</div>
        <select
          className="bp-input"
          value={collectionId}
          onChange={(e) => setCollectionId(e.target.value)}
        >
          {collections.map((c) => (
            <option key={c.id} value={c.id}>
              {c.icon} {c.name} — {BACKPACK_CHAINS[c.chainId]?.label ?? `chain ${c.chainId}`}
            </option>
          ))}
        </select>
        <input
          className="bp-input"
          placeholder="token id — e.g. 588"
          value={tokenIdInput}
          onChange={(e) => setTokenIdInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && addBackpack()}
        />
        <button className="bp-btn" onClick={addBackpack} disabled={adding || !tokenIdInput.trim()}>
          {adding ? 'checking…' : 'open backpack'}
        </button>
        {addError && <div className="bp-note">{addError}</div>}

        <div className="bp-section-label">backpacks</div>
        <div className="bp-list">
          {backpacks.length === 0 && <div className="bp-note">none saved yet</div>}
          {backpacks.map((b) => (
            <button
              key={`${b.contract}:${b.tokenId}`}
              className={`bp-list-item ${selected?.tokenId === b.tokenId && selected?.contract === b.contract ? 'active' : ''}`}
              onClick={() => setSelected(b)}
            >
              <span>{b.label}</span>
              <span className="bp-chain">{BACKPACK_CHAINS[b.chainId]?.label}</span>
            </button>
          ))}
        </div>
      </aside>

      {/* ── main panel ────────────────────────────────────────── */}
      <section className="bp-main">
        {!selected ? (
          <div className="bp-empty">
            <BackpackIcon large />
            <p>pick a collection + token id to open its backpack</p>
          </div>
        ) : (
          <>
            <header className="bp-head">
              <div>
                <h1>{selected.label}</h1>
                <div className="bp-sub">
                  {chain?.label} · NFT {selected.contract.slice(0, 8)}… ·{' '}
                  <a href={`${chain?.explorer}/token/${selected.contract}?a=${selected.tokenId}`} target="_blank" rel="noreferrer">
                    explorer ↗
                  </a>
                </div>
              </div>
              <button className="bp-btn" onClick={refresh} disabled={loading}>
                {loading ? 'loading…' : 'refresh'}
              </button>
            </header>

            {/* the backpack's own soundtrack — chonk purebpm tracks / pownft atom */}
            <div className="bp-card">
              <div className="bp-card-title">metadata</div>
              <div className="bp-kv">
                <span>{selected.collectionId === 'pownft' ? 'generative atom audio' : 'this NFT’s music'}</span>
                <span>
                  {players.own?.kind === 'iframe' && (
                    <button
                      className="bp-mini"
                      title="reload the model (its standalone player can be fragile)"
                      onClick={() => { setPlayers((prev) => ({ ...prev })); setOwnReload((r) => r + 1); }}
                    >
                      ↻
                    </button>
                  )}
                  <button className="bp-mini" disabled={resolving === 'own'} onClick={playOwn}>
                    {resolving === 'own' ? '…' : '▶ play'}
                  </button>
                </span>
              </div>
              {players.own && (
                <div key={`own:${ownReload}`}>
                  {renderPlayer(
                    'own', players.own, selected.collectionId === 'pownft',
                    `eip155:${selected.chainId}/erc721:${selected.contract.toLowerCase()}:${selected.tokenId}`,
                  )}
                </div>
              )}
              {selected.collectionId === 'pownft' && players.own?.kind === 'iframe' && (
                <div className="bp-note">
                  the atom&rsquo;s own live model — generative art + audio from its metadata ·{' '}
                  <a href={`https://www.pownft.com/atom/${selected.tokenId}`} target="_blank" rel="noreferrer">
                    full atom page ↗
                  </a>
                </div>
              )}
            </div>

            {inventoryError && <div className="bp-error">{inventoryError}</div>}

            {inventory && (
              <>
                {/* backpack account */}
                <div className="bp-card">
                  <div className="bp-card-title">backpack account</div>
                  <div className="bp-kv">
                    <span>address</span>
                    <a href={`${chain?.explorer}/address/${inventory.tba}`} target="_blank" rel="noreferrer" className="mono">
                      {inventory.tba}
                    </a>
                  </div>
                  <div className="bp-kv">
                    <span>deployed</span>
                    <span>{inventory.deployed ? 'yes' : 'not yet — counterfactual'}</span>
                  </div>
                  <div className="bp-kv">
                    <span>assets accrued</span>
                    <span>
                      <span className="mono">
                        {formatEther(inventory.nativeBalance)}{' '}
                        {VIEM_CHAINS[selected.chainId]?.nativeCurrency?.symbol ?? 'ETH'}
                      </span>
                      {tokensWithBalance.length > 0 && (
                        <span className="muted">
                          {' '}
                          · +{tokensWithBalance.length} token{tokensWithBalance.length > 1 ? 's' : ''}
                        </span>
                      )}
                    </span>
                  </div>
                  {inventory.deployed && (
                    <>
                      <div className="bp-kv">
                        <span>implementation</span>
                        <span className={inventory.implIsV3 === false ? 'bp-warn' : ''}>
                          {inventory.implIsV3 === true
                            ? 'tokenbound v3 ✓'
                            : inventory.implIsV3 === false
                              ? 'non-canonical — check before acting'
                              : 'unknown'}
                        </span>
                      </div>
                      <div className="bp-kv">
                        <span>authority</span>
                        <span>
                          {inventory.owner ? (
                            <>
                              owner <span className="mono">{inventory.owner.slice(0, 10)}…</span>
                              {isOwner ? ' — you can act' : ' — view only for this wallet'}
                            </>
                          ) : (
                            'owner() unreadable'
                          )}
                        </span>
                      </div>
                    </>
                  )}
                </div>

                {/* POWNFT held ETH — lives in the NFT contract, not the TBA */}
                {pow && (
                  <div className="bp-card">
                    <div className="bp-card-title">ETH held by this atom</div>
                    <div className="bp-kv">
                      <span>claimable</span>
                      <span className="mono">{formatEther(pow.claimable)} ETH</span>
                    </div>
                    <div className="bp-kv">
                      <span>claimed up to</span>
                      <span className="mono">#{pow.withdrawnUpTo.toString()} of {pow.lastTokenId.toString()}</span>
                    </div>
                    <div className="bp-kv">
                      <span>owner</span>
                      <span className="mono">{pow.nftOwner.slice(0, 10)}…</span>
                    </div>
                    <div className="bp-note" style={{ margin: '8px 0' }}>
                      ETH accrues inside the POWNFT contract — withdrawing sends it to the owner wallet directly, not to a backpack.
                    </div>
                    {walletAddr?.toLowerCase() === pow.nftOwner.toLowerCase() && pow.claimable > 0n && (
                      <button className="bp-btn bp-primary" disabled={busy} onClick={doPowWithdraw}>
                        withdraw {formatEther(pow.claimable).slice(0, 10)} ETH
                      </button>
                    )}
                  </div>
                )}

                {/* contents */}
                {inventory.deployed && (
                  <div className="bp-card">
                    <div className="bp-card-title">contents</div>
                    <div className="bp-kv">
                      <span>{VIEM_CHAINS[selected.chainId]?.nativeCurrency?.symbol ?? 'ETH'}</span>
                      <span className="mono">{formatEther(inventory.nativeBalance)}</span>
                    </div>
                    {inventory.tokens.map((t) => (
                      <div className="bp-kv" key={t.config.address}>
                        <span>{t.config.symbol}</span>
                        <span className="mono">{formatUnits(t.balance, t.config.decimals)}</span>
                      </div>
                    ))}
                    {tokensWithBalance.length === 0 && inventory.nativeBalance === 0n && (
                      <div className="bp-note">empty — this backpack holds no watched tokens</div>
                    )}
                  </div>
                )}

                {/* NFTs held inside the backpack */}
                {heldNfts.length > 0 && (
                  <div className="bp-card">
                    <div className="bp-card-title">NFTs in backpack</div>
                    {heldNfts.map((n) => {
                      const key = `${n.contract}:${n.tokenId}`;
                      const player = players[key];
                      return (
                        <div key={key} className="bp-nftrow">
                          <div className="bp-kv">
                            <span>{n.name} #{n.tokenId.toString()}</span>
                            <span className="mono">
                              {n.balance !== null && `×${n.balance} `}
                              <button
                                className="bp-mini"
                                disabled={resolving === key}
                                title="Play this NFT's audio/embed"
                                onClick={() => playNft(n)}
                              >
                                {resolving === key ? '…' : '▶'}
                              </button>
                              {n.link && (
                                <a href={n.link} target="_blank" rel="noreferrer">view ↗</a>
                              )}
                            </span>
                          </div>
                          {player && renderPlayer(key, player)}
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* approvals */}
                {inventory.deployed && inventory.approvals.length > 0 && (
                  <div className="bp-card bp-card-warn">
                    <div className="bp-card-title">⚠ open approvals</div>
                    {inventory.approvals.map((a) => (
                      <div className="bp-kv" key={`${a.config.address}:${a.spender}`}>
                        <span>
                          {a.config.symbol} → {a.spenderName}
                        </span>
                        <span className="mono">
                          {a.allowance > 10n ** 30n ? '∞' : formatUnits(a.allowance, a.config.decimals)}
                          {isOwner && (
                            <button
                              className="bp-mini"
                              disabled={busy}
                              onClick={() => doRevoke(a.config.address, a.spender, a.config.symbol)}
                            >
                              revoke
                            </button>
                          )}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {/* actions */}
                {inventory.deployed && (
                  <div className="bp-card">
                    <div className="bp-card-title">actions {!isOwner && <span className="bp-note-inline">(connect as the NFT owner to act)</span>}</div>

                    <div className="bp-action">
                      <div className="bp-action-head">transfer token</div>
                      <div className="bp-row">
                        <select className="bp-input" value={transferToken} onChange={(e) => setTransferToken(e.target.value)}>
                          <option value="">token…</option>
                          {inventory.tokens.map((t) => (
                            <option key={t.config.symbol} value={t.config.symbol}>
                              {t.config.symbol} ({formatUnits(t.balance, t.config.decimals)})
                            </option>
                          ))}
                        </select>
                        <input className="bp-input" placeholder="amount" value={transferAmt} onChange={(e) => setTransferAmt(e.target.value)} />
                      </div>
                      <input className="bp-input" placeholder="to address 0x…" value={transferTo} onChange={(e) => setTransferTo(e.target.value)} />
                      <button className="bp-btn bp-primary" disabled={!isOwner || busy || !transferToken || !transferTo || !transferAmt} onClick={doTransfer}>
                        send — one signature
                      </button>
                    </div>

                    {heldNfts.length > 0 && (
                      <div className="bp-action">
                        <div className="bp-action-head">send nft</div>
                        <div className="bp-row">
                          <select className="bp-input" value={nftSendKey} onChange={(e) => setNftSendKey(e.target.value)}>
                            <option value="">nft…</option>
                            {heldNfts.map((n) => (
                              <option key={`${n.contract}:${n.tokenId}`} value={`${n.contract}:${n.tokenId}`}>
                                {n.name} #{n.tokenId.toString()}{n.standard === '1155' ? ` (×${n.balance})` : ''}
                              </option>
                            ))}
                          </select>
                          {heldNfts.find((x) => `${x.contract}:${x.tokenId}` === nftSendKey)?.standard === '1155' && (
                            <input className="bp-input" placeholder="amount" value={nftSendAmt} onChange={(e) => setNftSendAmt(e.target.value)} />
                          )}
                        </div>
                        <input className="bp-input" placeholder="to address 0x…" value={nftSendTo} onChange={(e) => setNftSendTo(e.target.value)} />
                        <button className="bp-btn bp-primary" disabled={!isOwner || busy || !nftSendKey || !nftSendTo} onClick={doSendNft}>
                          send nft — one signature
                        </button>
                      </div>
                    )}

                    {dexes.length > 0 && (
                      <div className="bp-action">
                        <div className="bp-action-head">swap on {dexes[0].name} <span className="bp-note-inline">approve + swap batched — one signature</span></div>
                        <div className="bp-row">
                          <select className="bp-input" value={swapFrom} onChange={(e) => { setSwapFrom(e.target.value); setQuote(null); }}>
                            <option value="">from…</option>
                            {inventory.tokens.filter((t) => t.balance > 0n).map((t) => (
                              <option key={t.config.symbol} value={t.config.symbol}>
                                {t.config.symbol} ({formatUnits(t.balance, t.config.decimals)})
                              </option>
                            ))}
                          </select>
                          <input className="bp-input" placeholder="amount in" value={swapAmt} onChange={(e) => { setSwapAmt(e.target.value); setQuote(null); }} />
                        </div>
                        <div className="bp-row">
                          <select className="bp-input" value={swapTo} onChange={(e) => { setSwapTo(e.target.value); setQuote(null); }}>
                            <option value="">to…</option>
                            {(TOKEN_WATCHLIST[selected.chainId] ?? [])
                              .filter((t) => t.symbol !== swapFrom)
                              .map((t) => (
                                <option key={t.symbol} value={t.symbol}>{t.symbol}</option>
                              ))}
                          </select>
                          <input className="bp-input" placeholder="slippage %" value={slippage} onChange={(e) => setSlippage(e.target.value)} />
                        </div>
                        <div className="bp-row">
                          <button className="bp-btn" disabled={!swapFrom || !swapTo || !swapAmt} onClick={doQuote}>
                            quote
                          </button>
                          {quote && !quote.startsWith('quote failed') && (
                            <span className="bp-quote">≈ {quote} {swapTo}</span>
                          )}
                          {quote?.startsWith('quote failed') && <span className="bp-warn">{quote}</span>}
                        </div>
                        <button
                          className="bp-btn bp-primary"
                          disabled={!isOwner || busy || !quote || quote.startsWith('quote failed')}
                          onClick={doSwap}
                        >
                          approve + swap — one signature
                        </button>
                      </div>
                    )}

                    {actionStatus && <div className="bp-status mono">{actionStatus}</div>}
                  </div>
                )}
              </>
            )}
          </>
        )}
      </section>
    </main>
  );
}

function BackpackIcon({ large }: { large?: boolean }) {
  const s = large ? 72 : 26;
  return (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M11 17.5 L13.5 17.5" />
      <path d="M13.5 10.5 L16 10" />
      <path d="M4 10a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" />
      <path d="M8 10 L10 10.5" />
      <path d="M8 22v-6a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v6" />
      <path d="M9 6V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2" />
    </svg>
  );
}
