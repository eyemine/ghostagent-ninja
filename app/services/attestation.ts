/**
 * @module attestation
 * Standalone multi-chain attestation tool.
 *
 * Single function: an attester EIP-712-signs a typed declaration, we verify the
 * signature server-side (EOA via ecrecover, contract wallets via ERC-1271),
 * pin the self-contained record to IPFS, store it in the worker KV, and
 * optionally anchor contentHash on any supported chain via a calldata
 * self-send — no contract deployment needed.
 *
 * Kinds:
 *   'authorship-declaration' — the Victorian-law IP authorship declaration
 *     (content built by authorship-declaration.ts; Story IPA linkage removed —
 *     this record is the canonical artifact, not a socialLegal field)
 *   'statement' — generic attestation over arbitrary structured content
 *
 * The attester is always the user's own wallet/Safe — the server never signs
 * on their behalf. Gas-paid anchoring is gated separately.
 */

import {
  createPublicClient,
  createWalletClient,
  http,
  keccak256,
  stringToHex,
  toHex,
  type Address,
  type Chain,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { gnosis, base, mainnet } from 'viem/chains';

export const ATTESTATION_VERSION = 'v1-2026-11-30';

const WORKER_URL =
  process.env.NFTMAIL_WORKER_URL ||
  'https://nftmail-email-worker.richard-159.workers.dev';

const CHAINS: Record<number, { chain: Chain; rpcEnv: string; rpc: string }> = {
  100:  { chain: gnosis,  rpcEnv: 'GNOSIS_RPC_URL', rpc: 'https://rpc.gnosischain.com' },
  8453: { chain: base,    rpcEnv: 'BASE_RPC_URL',   rpc: 'https://mainnet.base.org' },
  1:    { chain: mainnet, rpcEnv: 'ETH_RPC_URL',    rpc: 'https://eth.drpc.org' },
};

// ─── EIP-712 schema ───────────────────────────────────────────────────────────

export const ATTESTATION_EIP712_TYPES = {
  Attestation: [
    { name: 'attester',    type: 'address' },
    { name: 'subject',     type: 'string'  },
    { name: 'kind',        type: 'string'  },
    { name: 'contentHash', type: 'bytes32' },
    { name: 'ref',         type: 'string'  },
    { name: 'timestamp',   type: 'uint256' },
  ],
} as const;

export function attestationDomain(chainId: number) {
  return {
    name: 'GhostAgent Attestations',
    version: '1',
    chainId,
  } as const;
}

// ─── Types ────────────────────────────────────────────────────────────────────

export type AttestationKind = 'authorship-declaration' | 'statement' | string;

export interface AttestationDocument {
  version: string;
  kind: AttestationKind;
  attester: string;        // wallet or Safe that signs
  subject: string;         // what the attestation is about (agent, NFT, cid…)
  ref: string;             // external reference (ipfs cid, url, token ref) or ''
  chainId: number;         // EIP-712 domain chain — also the anchor chain
  timestamp: number;
  content: unknown;        // self-contained body (declaration text, JSON, …)
  contentHash: string;     // keccak256 of canonical content
}

export interface AttestationRecord {
  document: AttestationDocument;
  signature: string;
  signatureVerified: boolean;
  signer: string;          // recovered/verified signer address
  ipfsCid: string | null;
  anchorTx: string | null;
  anchored: boolean;
  recordedAt: number;
}

// ─── Canonical hashing ────────────────────────────────────────────────────────

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).sort().map(k => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

export function contentHashOf(content: unknown): `0x${string}` {
  return keccak256(stringToHex(stableStringify(content)));
}

// ─── Build ────────────────────────────────────────────────────────────────────

export function buildAttestation(params: {
  attester: string;
  subject: string;
  kind: AttestationKind;
  content: unknown;
  ref?: string;
  chainId?: number;
  timestamp?: number;
}): AttestationDocument {
  return {
    version: ATTESTATION_VERSION,
    kind: params.kind,
    attester: params.attester.toLowerCase(),
    subject: params.subject,
    ref: params.ref ?? '',
    chainId: params.chainId ?? 100,
    timestamp: params.timestamp ?? Date.now(),
    content: params.content,
    contentHash: contentHashOf(params.content),
  };
}

export function buildTypedData(doc: AttestationDocument) {
  return {
    domain: attestationDomain(doc.chainId),
    types: ATTESTATION_EIP712_TYPES,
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

// ─── Verify signature (EOA + ERC-1271/6492 contract wallets) ─────────────────

export async function verifyAttestationSignature(
  doc: AttestationDocument,
  signature: `0x${string}`,
): Promise<{ verified: boolean; error?: string }> {
  const cfg = CHAINS[doc.chainId];
  if (!cfg) return { verified: false, error: `Unsupported chainId ${doc.chainId}` };
  const publicClient = createPublicClient({
    chain: cfg.chain,
    transport: http(process.env[cfg.rpcEnv] || cfg.rpc),
  });
  try {
    const td = buildTypedData(doc);
    const verified = await publicClient.verifyTypedData({
      address: doc.attester as Address,
      domain: td.domain,
      types: td.types,
      primaryType: td.primaryType,
      message: td.message,
      signature,
    });
    return { verified };
  } catch (err) {
    return { verified: false, error: err instanceof Error ? err.message : 'verification failed' };
  }
}

// ─── IPFS pin (non-fatal per repo rule) ───────────────────────────────────────

export async function pinAttestation(
  doc: AttestationDocument,
  signature: string,
): Promise<string | null> {
  try {
    const apiKey = process.env.LIGHTHOUSE_API_KEY;
    if (!apiKey) return null;
    const payload = {
      document: doc,
      signature,
      eip712Domain: attestationDomain(doc.chainId),
      eip712Types: ATTESTATION_EIP712_TYPES,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const form = new FormData();
    form.append('file', blob, `attestation-${doc.kind}-${doc.contentHash.slice(2, 10)}.json`);
    const res = await fetch('https://node.lighthouse.storage/api/v0/add', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
    });
    if (!res.ok) return null;
    const data = await res.json() as { Hash: string };
    return `ipfs://${data.Hash}`;
  } catch {
    return null;
  }
}

// ─── On-chain anchor (calldata self-send — no contract needed) ───────────────

export async function anchorAttestation(
  doc: AttestationDocument,
  relayerPrivateKey: string,
): Promise<{ txHash?: string; error?: string }> {
  const cfg = CHAINS[doc.chainId];
  if (!cfg) return { error: `Unsupported anchor chain ${doc.chainId}` };
  try {
    const key = (relayerPrivateKey.startsWith('0x') ? relayerPrivateKey : `0x${relayerPrivateKey}`) as `0x${string}`;
    const account = privateKeyToAccount(key);
    const rpc = process.env[cfg.rpcEnv] || cfg.rpc;
    const walletClient = createWalletClient({ chain: cfg.chain, transport: http(rpc), account });
    const publicClient = createPublicClient({ chain: cfg.chain, transport: http(rpc) });
    // Self-send with the contentHash in calldata: chain-agnostic, costs base gas,
    // and proves the hash existed at this block timestamp.
    const data = (doc.contentHash + toHex(`|${doc.kind}|${doc.subject}`).slice(2)) as `0x${string}`;
    const txHash = await walletClient.sendTransaction({
      account,
      to: account.address,
      value: 0n,
      data,
      chain: cfg.chain,
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
    if (receipt.status !== 'success') return { error: `Anchor tx reverted: ${txHash}` };
    return { txHash };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'anchor failed' };
  }
}

/** Re-verify an anchor on-chain: the tx input must embed the contentHash. */
export async function verifyAnchor(
  chainId: number,
  txHash: `0x${string}`,
  contentHash: string,
): Promise<boolean> {
  const cfg = CHAINS[chainId];
  if (!cfg) return false;
  try {
    const publicClient = createPublicClient({
      chain: cfg.chain,
      transport: http(process.env[cfg.rpcEnv] || cfg.rpc),
    });
    const tx = await publicClient.getTransaction({ hash: txHash });
    return tx.input.toLowerCase().startsWith(contentHash.toLowerCase() as `0x${string}`);
  } catch {
    return false;
  }
}

// ─── Worker KV records ────────────────────────────────────────────────────────

const WORKER_SECRET = process.env.WORKER_SECRET || process.env.WEBHOOK_SECRET || '';

async function workerPost(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await fetch(WORKER_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Worker-Secret': WORKER_SECRET },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  return res.json() as Promise<Record<string, unknown>>;
}

export async function recordAttestation(
  record: AttestationRecord,
  webhookSecret: string,
): Promise<boolean> {
  const key = `attestation:${record.document.contentHash}`;
  const put = async (k: string, value: unknown) => {
    const res = await workerPost({
      action: 'kvPut', key: k, value,
      ownerAddress: record.document.attester, webhookSecret,
    });
    return res.status === 'ok';
  };
  const stored = await put(key, record).catch(() => false);
  if (!stored) return false;
  try {
    const indexKey = `attestations:${record.document.subject.toLowerCase()}`;
    const existing = await workerPost({ action: 'kvGet', key: indexKey });
    const index = typeof existing.value === 'string' && existing.value
      ? JSON.parse(existing.value) as string[] : [];
    if (!index.includes(record.document.contentHash)) {
      index.push(record.document.contentHash);
      await put(indexKey, index);
    }
  } catch {
    // index is best-effort; the contentHash record is authoritative
  }
  return true;
}

export async function fetchAttestation(contentHash: string): Promise<AttestationRecord | null> {
  try {
    const data = await workerPost({ action: 'kvGet', key: `attestation:${contentHash}` });
    if (typeof data.value !== 'string' || !data.value) return null;
    return JSON.parse(data.value) as AttestationRecord;
  } catch {
    return null;
  }
}

/** All recorded attestations for a subject (e.g. the NFT's CAIP-19 id). */
export async function listAttestations(subject: string): Promise<AttestationRecord[]> {
  try {
    const idx = await workerPost({
      action: 'kvGet', key: `attestations:${subject.toLowerCase()}`,
    });
    if (typeof idx.value !== 'string' || !idx.value) return [];
    const hashes = JSON.parse(idx.value) as string[];
    const recs = await Promise.all(hashes.map(fetchAttestation));
    return recs.filter((r): r is AttestationRecord => !!r);
  } catch {
    return [];
  }
}
