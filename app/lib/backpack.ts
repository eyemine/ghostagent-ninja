/**
 * @module backpack
 * Shared config + chain helpers for nftbackpack.ninja (/backpack route).
 *
 * An NFT's backpack is its ERC-6551 token bound account (TBA). This module
 * covers: computing the canonical V3 TBA address, reading its inventory
 * (native + ERC-20 watchlist + DEX approvals), and building the calldata for
 * one-signature actions (execute / executeBatch).
 */

import {
  type PublicClient,
  type Address,
  parseAbi,
  encodeFunctionData,
  encodeAbiParameters,
  keccak256,
  parseUnits,
  formatUnits,
  getAddress,
} from 'viem';

// ── ERC-6551 / Tokenbound V3 (canonical mainnet-identical addresses) ────────
export const TBA_REGISTRY = '0x000000006551c19487814612e58FE06813775758' as const;
/** Pass as `implementation` to registry.account / createAccount */
export const TBA_V3_PROXY = '0x55266d75D1a14E4572138116aF39863Ed6596E7F' as const;
/** V3 implementation the proxy delegates to — used to verify a TBA is genuine */
export const TBA_V3_IMPL = '0x41C8f39463A868d3A88af00cd0fe7102F30E44eC' as const;

export interface ChainConfig {
  chainId: number;
  label: string;
  rpcUrl: string;
  explorer: string; // tx/address base URL
}

export const BACKPACK_CHAINS: Record<number, ChainConfig> = {
  8453: {
    chainId: 8453,
    label: 'base',
    rpcUrl: process.env.NEXT_PUBLIC_BASE_RPC_URL || 'https://mainnet.base.org',
    explorer: 'https://basescan.org',
  },
  1: {
    chainId: 1,
    label: 'ethereum',
    rpcUrl: process.env.NEXT_PUBLIC_ETH_RPC_URL || 'https://ethereum.publicnode.com',
    explorer: 'https://etherscan.io',
  },
  100: {
    chainId: 100,
    label: 'gnosis',
    rpcUrl: process.env.NEXT_PUBLIC_GNOSIS_RPC_URL || 'https://rpc.gnosischain.com',
    explorer: 'https://gnosisscan.io',
  },
};

// ── Token watchlists (inventory is a curated set, not an indexer) ───────────
export interface TokenConfig {
  symbol: string;
  address: Address;
  decimals: number;
}

export const TOKEN_WATCHLIST: Record<number, TokenConfig[]> = {
  8453: [
    { symbol: 'USDC', address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', decimals: 6 },
    { symbol: 'WETH', address: '0x4200000000000000000000000000000000000006', decimals: 18 },
    { symbol: 'kVCM', address: '0x00fBAC94Fec8D4089d3fe979F39454F48c71A65d', decimals: 18 },
    { symbol: 'K2', address: '0x59081d974a0C635Fae3e8195F34f879B591B6519', decimals: 18 },
    { symbol: 'AERO', address: '0x3f5bF3EdAc59d650D8fDf9657a71F2f904A3a4Ee', decimals: 18 },
  ],
  1: [
    { symbol: 'USDC', address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', decimals: 6 },
    { symbol: 'WETH', address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', decimals: 18 },
  ],
  100: [
    { symbol: 'USDC', address: '0xDDAfbb505ad214D7b80b1f830fcCc89B60fb7A83', decimals: 6 },
    { symbol: 'WETH', address: '0x6A023CCd1ff6F2045C3309768eAd9E68F978f6e1', decimals: 18 },
    { symbol: 'GNO', address: '0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb', decimals: 18 },
  ],
};

// ── DEX routers (for approvals scan + swap template) ────────────────────────
export interface DexConfig {
  name: string;
  router: Address;
  /** pool factory referenced inside Aerodrome-style Route structs (optional) */
  factory?: Address;
  kind: 'aerodrome' | 'uni-v2';
}

export const DEX_ROUTERS: Record<number, DexConfig[]> = {
  8453: [
    {
      name: 'aerodrome',
      router: '0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43',
      factory: '0x420DD381b31aEf6683db6B902084cB0FFECe40Da',
      kind: 'aerodrome',
    },
  ],
  1: [
    {
      name: 'uniswap-v2',
      router: '0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D',
      kind: 'uni-v2',
    },
  ],
  100: [],
};

// ── ABIs ────────────────────────────────────────────────────────────────────
export const REGISTRY_ABI = parseAbi([
  'function account(address implementation, bytes32 salt, uint256 chainId, address tokenContract, uint256 tokenId) view returns (address)',
]);

export const TBA_ABI = parseAbi([
  'function owner() view returns (address)',
  'function token() view returns (uint256 chainId, address tokenContract, uint256 tokenId)',
  'function state() view returns (uint256)',
  'function isValidSigner(address signer, bytes context) view returns (bytes4)',
  'function execute(address to, uint256 value, bytes data, uint8 operation) payable returns (bytes)',
  'function executeBatch((address to, uint256 value, bytes data, uint8 operation)[] operations) payable returns (bytes[])',
]);

export const ERC20_ABI = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function transfer(address to, uint256 amount) returns (bool)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
]);

export const AERODROME_ROUTER_ABI = parseAbi([
  'function getAmountsOut(uint256 amountIn, (address from, address to, bool stable, address factory)[] routes) view returns (uint256[] amounts)',
  'function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, (address from, address to, bool stable, address factory)[] routes, address to, uint256 deadline) returns (uint256[] amounts)',
]);

export const UNI_V2_ROUTER_ABI = parseAbi([
  'function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)',
  'function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline) returns (uint256[] amounts)',
]);

// ── Types + readers ─────────────────────────────────────────────────────────

/** Defensive: re-checksum any address regardless of stored case (bad EIP-55 inputs crash viem). */
export const normAddr = (a: string): Address =>
  getAddress(a.toLowerCase() as Address);

export interface BackpackInventory {
  tba: Address;
  deployed: boolean;
  owner: Address | null;
  implIsV3: boolean | null; // null when TBA not deployed
  nativeBalance: bigint;
  tokens: { config: TokenConfig; balance: bigint }[];
  approvals: { config: TokenConfig; spender: Address; spenderName: string; allowance: bigint }[];
}

export async function computeTba(
  client: PublicClient,
  chainId: number,
  tokenContract: Address,
  tokenId: bigint,
): Promise<Address> {
  return (await client.readContract({
    address: TBA_REGISTRY,
    abi: REGISTRY_ABI,
    functionName: 'account',
    args: [TBA_V3_PROXY, `0x${'0'.repeat(64)}` as `0x${string}`, BigInt(chainId), normAddr(tokenContract), tokenId],
  })) as Address;
}

export async function loadInventory(
  client: PublicClient,
  chainId: number,
  tokenContract: Address,
  tokenId: bigint,
): Promise<BackpackInventory> {
  const tba = await computeTba(client, chainId, tokenContract, tokenId);
  const code = await client.getBytecode({ address: tba });
  const deployed = !!code && code !== '0x';
  const empty: BackpackInventory = {
    tba, deployed, owner: null, implIsV3: null,
    nativeBalance: 0n, tokens: [], approvals: [],
  };
  if (!deployed) return empty;

  const owner = (await client
    .readContract({ address: tba, abi: TBA_ABI, functionName: 'owner' })
    .catch(() => null)) as Address | null;

  // implementation check: read ERC-1967 slot
  let implIsV3: boolean | null = null;
  try {
    const slot = (await client.getStorageAt({
      address: tba,
      slot: '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc',
    })) as `0x${string}` | undefined;
    if (slot && slot !== '0x') {
      implIsV3 = getAddress(`0x${slot.slice(-40)}` as Address) === getAddress(TBA_V3_IMPL);
    }
  } catch {
    implIsV3 = null;
  }

  const nativeBalance = await client.getBalance({ address: tba });
  const watchlist = TOKEN_WATCHLIST[chainId] ?? [];

  const balanceCalls = watchlist.map((t) => ({
    address: t.address,
    abi: ERC20_ABI,
    functionName: 'balanceOf' as const,
    args: [tba] as const,
  }));
  const routers = DEX_ROUTERS[chainId] ?? [];
  const approvalCalls = watchlist.flatMap((t) =>
    routers.map((d) => ({
      address: t.address,
      abi: ERC20_ABI,
      functionName: 'allowance' as const,
      args: [tba, d.router] as const,
    })),
  );

  const results = await client.multicall({
    contracts: [...balanceCalls, ...approvalCalls],
    allowFailure: true,
  });

  const tokens = watchlist.map((config, i) => ({
    config,
    balance: (results[i].status === 'success' ? results[i].result : 0n) as bigint,
  }));

  const approvals: BackpackInventory['approvals'] = [];
  watchlist.forEach((config, i) => {
    routers.forEach((d, j) => {
      const r = results[balanceCalls.length + i * routers.length + j];
      const allowance = (r.status === 'success' ? r.result : 0n) as bigint;
      if (allowance > 0n) {
        approvals.push({ config, spender: d.router, spenderName: d.name, allowance });
      }
    });
  });

  return { tba, deployed, owner, implIsV3, nativeBalance, tokens, approvals };
}

// ── Action builders (calldata the TBA executes) ─────────────────────────────
export interface TbaOperation {
  to: Address;
  value: bigint;
  data: `0x${string}`;
  operation: number; // 0 = CALL
}

export function opTransferToken(token: Address, to: Address, amount: bigint): TbaOperation {
  return {
    to: token,
    value: 0n,
    data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'transfer', args: [to, amount] }),
    operation: 0,
  };
}

const NFT_TRANSFER_ABI = parseAbi([
  'function safeTransferFrom(address from, address to, uint256 tokenId)',
  'function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes data)',
]);

/** transfer a held NFT out of the TBA (721: amount ignored) */
export function opTransferNft(
  standard: '721' | '1155', nft: Address, from: Address, to: Address, tokenId: bigint, amount = 1n,
): TbaOperation {
  return {
    to: nft,
    value: 0n,
    data: standard === '1155'
      ? encodeFunctionData({ abi: NFT_TRANSFER_ABI, functionName: 'safeTransferFrom', args: [from, to, tokenId, amount, '0x'] })
      : encodeFunctionData({ abi: NFT_TRANSFER_ABI, functionName: 'safeTransferFrom', args: [from, to, tokenId] }),
    operation: 0,
  };
}

export function opApprove(token: Address, spender: Address, amount: bigint): TbaOperation {
  return {
    to: token,
    value: 0n,
    data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'approve', args: [spender, amount] }),
    operation: 0,
  };
}

export interface AerodromeRoute { from: Address; to: Address; stable: boolean; factory: Address }

export function opAerodromeSwap(
  router: Address,
  amountIn: bigint,
  amountOutMin: bigint,
  routes: AerodromeRoute[],
  recipient: Address,
): TbaOperation {
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 20 * 60);
  return {
    to: router,
    value: 0n,
    data: encodeFunctionData({
      abi: AERODROME_ROUTER_ABI,
      functionName: 'swapExactTokensForTokens',
      args: [amountIn, amountOutMin, routes, recipient, deadline],
    }),
    operation: 0,
  };
}

/** approve + swap in one executeBatch — the backpack "one signature" story */
export function buildApproveAndSwap(
  dex: DexConfig,
  fromToken: TokenConfig,
  toToken: TokenConfig,
  amountIn: bigint,
  amountOutMin: bigint,
  recipient: Address,
): TbaOperation[] {
  if (dex.kind === 'aerodrome' && dex.factory) {
    const route: AerodromeRoute = {
      from: fromToken.address,
      to: toToken.address,
      stable: false,
      factory: dex.factory,
    };
    return [
      opApprove(fromToken.address, dex.router, amountIn),
      opAerodromeSwap(dex.router, amountIn, amountOutMin, [route], recipient),
    ];
  }
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 20 * 60);
  return [
    opApprove(fromToken.address, dex.router, amountIn),
    {
      to: dex.router,
      value: 0n,
      data: encodeFunctionData({
        abi: UNI_V2_ROUTER_ABI,
        functionName: 'swapExactTokensForTokens',
        args: [amountIn, amountOutMin, [fromToken.address, toToken.address], recipient, deadline],
      }),
      operation: 0,
    },
  ];
}

// ── POWNFT held ETH ─────────────────────────────────────────────────────────
// POWNFTv3 keeps per-token ETH *inside* the NFT contract — no TBA involved.
// Claimable(tokenId) = BASE_COST × (lastMintedTokenId − withdrawFrom), where
// withdrawFrom = max(WITHDRAWALS[tokenId] watermark, tokenId, V2_TOTAL,
// firstPayable−1). WITHDRAWALS is internal → read via storage slot 16
// (declaration order in POWNFTv3.sol).

export const POWNFT = {
  contract: '0x9Abb7BdDc43FA67c76a62d8C016513827f59bE1b' as Address,
  baseCostWei: 45_000_000_000_000n, // 0.000045 ether
  withdrawalsSlot: 16n,
};

export const POWNFT_ABI = parseAbi([
  'function UNMIGRATED() view returns (uint256)',
  'function V2_TOTAL() view returns (uint256)',
  'function totalSupply() view returns (uint256)',
  'function ownerOf(uint256) view returns (address)',
  'function withdraw(uint256 _tokenId, uint256 _withdrawUntil)',
]);

export interface PowHolding {
  nftOwner: Address;
  claimable: bigint;       // wei currently withdrawable
  withdrawnUpTo: bigint;   // watermark — tokenId up to which ETH was already claimed
  lastTokenId: bigint;     // newest valid tokenId (UNMIGRATED + minted count)
}

export async function loadPowHolding(
  client: PublicClient,
  tokenId: bigint,
): Promise<PowHolding> {
  const [unmigrated, v2total, supply, nftOwner] = await Promise.all([
    client.readContract({ address: POWNFT.contract, abi: POWNFT_ABI, functionName: 'UNMIGRATED' }),
    client.readContract({ address: POWNFT.contract, abi: POWNFT_ABI, functionName: 'V2_TOTAL' }),
    client.readContract({ address: POWNFT.contract, abi: POWNFT_ABI, functionName: 'totalSupply' }),
    client.readContract({ address: POWNFT.contract, abi: POWNFT_ABI, functionName: 'ownerOf', args: [tokenId] }),
  ]);

  const slot = keccak256(
    encodeAbiParameters(
      [{ type: 'uint256' }, { type: 'uint256' }],
      [tokenId, POWNFT.withdrawalsSlot],
    ),
  );
  const raw = await client.getStorageAt({ address: POWNFT.contract, slot });
  const withdrawn = raw && raw !== '0x' ? BigInt(raw) : 0n;

  // mirrors POWNFTv3._withdraw: generationOf = floor(log2(tokenId))
  const generation = BigInt(tokenId.toString(2).length - 1);
  const firstPayable = 2n ** (generation + 1n);
  let withdrawFrom = withdrawn;
  if (withdrawFrom < tokenId) {
    withdrawFrom = tokenId;
    if (withdrawFrom < v2total) withdrawFrom = v2total;
    if (withdrawFrom < firstPayable) withdrawFrom = firstPayable - 1n;
  }

  const lastTokenId = unmigrated + supply;
  const claimable = lastTokenId > withdrawFrom ? POWNFT.baseCostWei * (lastTokenId - withdrawFrom) : 0n;
  return { nftOwner, claimable, withdrawnUpTo: withdrawn, lastTokenId };
}

// ── NFT watchlist (NFTs held *inside* the backpack/TBA) ────────────────────
export interface NftWatchEntry {
  name: string;
  contract: Address;
  standard: '721' | '1155';
  /** explicit tokenIds to probe — for curated per-item checks */
  tokenIds?: number[];
  /** numeric id range to probe — e.g. BasePaint day numbers */
  idRange?: { from: number; to: number };
  /** optional link template, {id} = tokenId */
  link?: string;
  /** direct player URL template ({id} = tokenId) for collections whose
      tokenURI can't express it (e.g. pownft atoms → pownft.com/atom/{id});
      takes precedence over tokenURI resolution */
  playerUrl?: string;
}

export const NFT_WATCHLIST: Record<number, NftWatchEntry[]> = {
  8453: [
    {
      name: 'BasePaint',
      contract: '0xba5e05cb26b78eda3a2f8e3b3814726305dcac83',
      standard: '1155',
      idRange: { from: 1, to: 1400 },
      link: 'https://opensea.io/assets/base/0xba5e05cb26b78eda3a2f8e3b3814726305dcac83/{id}',
    },
    // TODO(user): add contract for nftfax "Chain Chonk" wearables
    // TODO(user): add custom KLIMA stake contract
  ],
  1: [
    {
      name: 'POWNFT',
      contract: '0x9abb7bddc43fa67c76a62d8c016513827f59bE1b',
      standard: '721',
      link: 'https://www.pownft.com/atom/{id}',
      playerUrl: '/atom/{id}',
    },
  ],
  100: [],
};

/** direct player pages for a backpack's own NFT, keyed by collection id */
export const COLLECTION_PLAYER_URL: Record<string, string> = {
  // same-origin proxy of the atom's liveModel + injected control bar
  // (app/atom/[id]/route.ts) — the model's only UI is click-driven
  pownft: '/atom/{id}',
};

// ---- audio/embed player resolution -----------------------------------------
// A held NFT "plays" when we can hand the browser something renderable:
//   audio  -> <audio> element for mp3/wav/ogg (plain files or animation_url)
//   iframe -> embeddable page (purebpm /track/, pownft atom pages, soundcloud)
// Resolution is lazy — the page calls this on click, so inventory load never
// pays for metadata nobody listens to.

export interface PlayerTrack {
  title?: string;
  artist?: string;
  kind: 'audio' | 'iframe';
  src: string;
}

export interface NftPlayer {
  kind: 'audio' | 'iframe' | 'none';
  src?: string;
  title?: string;
  tracks?: PlayerTrack[];   // purebpm artist collection, takes render priority
  profileUrl?: string;      // link back to the artist page
}

const TOKEN_URI_ABI = parseAbi([
  'function tokenURI(uint256) view returns (string)',
  'function uri(uint256) view returns (string)',
]);
const AUDIO_EXT = /\.(mp3|wav|ogg|oga|m4a|flac)(\?|#|$)/i;
const EMBEDDABLE_HOST = /(?:^|\.)(pownft\.com|soundcloud\.com|open\.spotify\.com|audius\.co)$/i;

function httpUrl(u: string): string | null {
  if (/^https?:\/\//i.test(u)) return u;
  if (u.startsWith('ipfs://')) return `https://ipfs.io/ipfs/${u.slice(7)}`;
  return null;
}

// purebpm: hotchonks log in with their token-bound accounts, so the site maps
// (contract_address, token_id) -> nft_profile -> tracks. Anon key is the public
// read key shipped in purebpm's own bundle (RLS-gated reads only).
const PB_SUPA = 'https://wlphbtvpygpnshcyqaao.supabase.co';
const PB_ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6IndscGhidHZweWdwbnNoY3lxYWFvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NDY5NjE2MzUsImV4cCI6MjA2MjUzNzYzNX0.Wvuu9FS3zYq_F1lv_6oDB7pHa9hBIi0pZqW3AoGBKng';
const PB_CDN = 'https://cdn.purebpm.com/generated-music/';

interface PbTrackRow {
  id?: string;
  title?: string;
  artist?: string;
  preview_url?: string | null;
  audio_url?: string | null;
  external_url?: string | null;
  local_audio_path?: string | null;
}

async function pbGet(path: string): Promise<PbTrackRow[]> {
  const res = await fetch(`${PB_SUPA}/rest/v1/${path}`, {
    headers: { apikey: PB_ANON, Authorization: `Bearer ${PB_ANON}` },
    signal: AbortSignal.timeout(6000),
  });
  return res.ok ? res.json() : [];
}

// generated-music / generated-audio / mastered-tracks on the CDN are gated:
// the bare audio_url 403s and playback needs a signed URL minted by the
// get-track-audio-url edge function (works with the anon key; ~1h expiry).
const PB_GATED_CDN = /^https:\/\/cdn\.purebpm\.com\/(?:generated-music|generated-audio|mastered-tracks)\//i;

async function pbMintStreamUrl(trackId: string): Promise<string | null> {
  try {
    const res = await fetch(`${PB_SUPA}/functions/v1/get-track-audio-url`, {
      method: 'POST',
      headers: {
        apikey: PB_ANON,
        Authorization: `Bearer ${PB_ANON}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ track_id: trackId, mode: 'stream' }),
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { url?: string };
    return typeof data?.url === 'string' ? data.url : null;
  } catch { return null; }
}

function pbTrackSrc(r: PbTrackRow): PlayerTrack | null {
  const http = [r.audio_url, r.preview_url].find(
    (u): u is string => !!u && /^https?:\/\//.test(u),
  );
  if (http) return { title: r.title, artist: r.artist, kind: 'audio', src: http };
  if (r.local_audio_path) {
    const p = r.local_audio_path.replace(/^\/+/, '');
    const src = /^https?:\/\//.test(p) ? p : PB_CDN + p;
    return { title: r.title, artist: r.artist, kind: 'audio', src };
  }
  if (r.external_url && /soundcloud\.com/i.test(r.external_url)) {
    return {
      title: r.title, artist: r.artist, kind: 'iframe',
      src: `https://w.soundcloud.com/player/?url=${encodeURIComponent(r.external_url)}`,
    };
  }
  return null;
}

export async function resolvePurebpmTracks(
  contract: string, tokenId: bigint,
): Promise<{ tracks: PlayerTrack[]; profileUrl?: string }> {
  try {
    const prof = await pbGet(
      `nft_profiles?select=id,username_slug,artist_name` +
      `&contract_address=eq.${contract.toLowerCase()}&token_id=eq.${tokenId}&limit=1`,
    ) as { id: string; username_slug?: string }[];
    const p = prof?.[0];
    if (!p) return { tracks: [] };
    // Own tracks only — user_tracks is a favorites/crate table (its rows can
    // carry mirrored audio files for tracks the profile does NOT own), so the
    // only sources are the two release tables. Per-table selects: the schemas
    // differ and a dead column in select= fails the whole query.
    const [uploads, generated] = await Promise.all([
      pbGet(`user_uploaded_tracks?profile_id=eq.${p.id}&select=title,artist,audio_url&is_released=eq.true&audio_url=not.is.null&limit=50`),
      pbGet(`user_generated_music?profile_id=eq.${p.id}&select=id,title,artist,audio_url,local_audio_path&is_released=eq.true&is_hidden_from_public=eq.false&limit=50`),
    ]);
    const tracks = await Promise.all(
      [...uploads, ...generated].map(async (r) => {
        const t = pbTrackSrc(r);
        // gated CDN buckets need a minted signed URL to actually play
        if (t?.kind === 'audio' && r.id && PB_GATED_CDN.test(t.src)) {
          const signed = await pbMintStreamUrl(r.id);
          if (signed) return { ...t, src: signed };
        }
        return t;
      }),
    ).then((ts) => ts.filter((t): t is PlayerTrack => !!t));
    return {
      tracks,
      profileUrl: p.username_slug ? `https://www.purebpm.com/@${p.username_slug}` : undefined,
    };
  } catch { return { tracks: [] }; }
}

export async function resolveNftPlayer(
  client: PublicClient,
  contract: Address,
  tokenId: bigint,
  standard: '721' | '1155',
  playerUrl?: string,
): Promise<NftPlayer> {
  // 1. the collection's own player page wins when declared
  if (playerUrl) {
    const src = playerUrl.replace('{id}', tokenId.toString());
    if (AUDIO_EXT.test(src)) return { kind: 'audio', src };
    return { kind: 'iframe', src };
  }
  // 2. purebpm artist collection (any NFT can have a purebpm profile)
  const pbPromise = resolvePurebpmTracks(contract, tokenId);
  // 3. tokenURI → JSON metadata → animation_url / audio fields
  let meta: Record<string, unknown> | null = null;
  try {
    const fn = standard === '1155' ? ('uri' as const) : ('tokenURI' as const);
    const uri = (await client.readContract({
      address: normAddr(contract), abi: TOKEN_URI_ABI, functionName: fn, args: [tokenId],
    })) as string;
    if (uri?.startsWith('data:application/json')) {
      const json = uri.slice(uri.indexOf(',') + 1);
      meta = /base64/i.test(uri.slice(0, uri.indexOf(',')))
        ? JSON.parse(atob(json))
        : JSON.parse(decodeURIComponent(json));
    } else if (uri) {
      const http = httpUrl(uri);
      if (http) {
        const res = await fetch(http, { signal: AbortSignal.timeout(8000) });
        if (res.ok) meta = await res.json();
      }
    }
  } catch { /* fallthrough — a metadata failure is not a player failure */ }
  const pb = await pbPromise;
  if (!meta) {
    return pb.tracks.length
      ? { kind: 'none', tracks: pb.tracks, profileUrl: pb.profileUrl }
      : { kind: 'none' };
  }
  const title = typeof meta.name === 'string' ? meta.name : undefined;
  const candidates = [meta.animation_url, meta.audio, meta.audio_url, meta.losslessAudio, meta.liveModel]
    .filter((v): v is string => typeof v === 'string' && v.length > 4);
  const attach = (p: NftPlayer): NftPlayer =>
    pb.tracks.length ? { ...p, tracks: pb.tracks, profileUrl: pb.profileUrl } : p;
  for (const c of candidates) {
    const http = httpUrl(c);
    if (!http) continue;
    if (AUDIO_EXT.test(http)) return attach({ kind: 'audio', src: http, title });
    if (EMBEDDABLE_HOST.test(new URL(http).hostname)) return attach({ kind: 'iframe', src: http, title });
  }
  // animation_url with no audio extension: embed it if it's plain HTML/media
  const anim = typeof meta.animation_url === 'string' ? httpUrl(meta.animation_url) : null;
  if (anim) return attach({ kind: 'iframe', src: anim, title });
  return attach({ kind: 'none', title });
}

export interface HeldNft {
  name: string;
  contract: Address;
  tokenId: bigint;
  balance: bigint | null; // null for 721 (always 1 when held)
  link?: string;
  standard: '721' | '1155';
  playerUrl?: string; // already {id}-substituted
}

const ERC1155_ABI = parseAbi([
  'function balanceOf(address account, uint256 id) view returns (uint256)',
]);
const ERC721_ENUM_ABI = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function ownerOf(uint256) view returns (address)',
  'function tokenOfOwnerByIndex(address owner, uint256 index) view returns (uint256)',
]);

export async function loadHeldNfts(
  client: PublicClient,
  tba: Address,
  chainId: number,
): Promise<HeldNft[]> {
  const held: HeldNft[] = [];
  const CHUNK = 400;

  for (const entry of NFT_WATCHLIST[chainId] ?? []) {
    const ids: bigint[] = entry.tokenIds
      ? entry.tokenIds.map(BigInt)
      : entry.idRange
        ? Array.from({ length: entry.idRange.to - entry.idRange.from + 1 }, (_, i) =>
            BigInt(entry.idRange!.from + i))
        : [];

    if (entry.standard === '1155') {
      for (let i = 0; i < ids.length; i += CHUNK) {
        const res = await client.multicall({
          contracts: ids.slice(i, i + CHUNK).map((id) => ({
            address: normAddr(entry.contract),
            abi: ERC1155_ABI,
            functionName: 'balanceOf' as const,
            args: [tba, id] as const,
          })),
          allowFailure: true,
        });
        res.forEach((r, j) => {
          const bal = (r.status === 'success' ? r.result : 0n) as bigint;
          if (bal > 0n) {
            held.push({
              name: entry.name, contract: entry.contract,
              tokenId: ids[i + j], balance: bal,
              link: entry.link?.replace('{id}', ids[i + j].toString()),
              standard: entry.standard,
              playerUrl: entry.playerUrl?.replace('{id}', ids[i + j].toString()),
            });
          }
        });
      }
    } else if (ids.length) {
      // 721 with explicit ids → ownerOf probe
      for (let i = 0; i < ids.length; i += CHUNK) {
        const res = await client.multicall({
          contracts: ids.slice(i, i + CHUNK).map((id) => ({
            address: normAddr(entry.contract),
            abi: ERC721_ENUM_ABI,
            functionName: 'ownerOf' as const,
            args: [id] as const,
          })),
          allowFailure: true,
        });
        res.forEach((r, j) => {
          if (r.status === 'success' && (r.result as Address).toLowerCase() === tba.toLowerCase()) {
            held.push({
              name: entry.name, contract: entry.contract,
              tokenId: ids[i + j], balance: null,
              link: entry.link?.replace('{id}', ids[i + j].toString()),
              standard: entry.standard,
              playerUrl: entry.playerUrl?.replace('{id}', ids[i + j].toString()),
            });
          }
        });
      }
    } else {
      // 721 without ids → try enumerable balanceOf + tokenOfOwnerByIndex
      const count = (await client
        .readContract({
          address: normAddr(entry.contract),
          abi: ERC721_ENUM_ABI,
          functionName: 'balanceOf',
          args: [tba],
        })
        .catch(() => 0n)) as bigint;
      if (count > 0n) {
        const res = await client.multicall({
          contracts: Array.from({ length: Number(count) }, (_, i) => ({
            address: normAddr(entry.contract),
            abi: ERC721_ENUM_ABI,
            functionName: 'tokenOfOwnerByIndex' as const,
            args: [tba, BigInt(i)] as const,
          })),
          allowFailure: true,
        });
        res.forEach((r, j) => {
          if (r.status === 'success') {
            held.push({
              name: entry.name, contract: entry.contract,
              tokenId: r.result as bigint, balance: null,
              link: entry.link?.replace('{id}', (r.result as bigint).toString()),
              standard: entry.standard,
              playerUrl: entry.playerUrl?.replace('{id}', (r.result as bigint).toString()),
            });
          }
        });
      }
    }
  }
  return held;
}

export { parseUnits, formatUnits };
