import { createPublicClient, http, parseAbi } from 'viem';
import { gnosis } from 'viem/chains';
import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { verifyOwnershipOrDelegate } from '../app/utils/delegate-verify.ts';

export const CANONICAL_V3_IMPLEMENTATION = '0x41C8f39463A868d3A88af00cd0fe7102F30E44eC';
const IMPLEMENTATION_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';


const ACCOUNT_ABI = parseAbi([
  'function token() view returns (uint256 chainId,address tokenContract,uint256 tokenId)',
  'function owner() view returns (address)',
]);
const ERC721_ABI = parseAbi(['function ownerOf(uint256 tokenId) view returns (address)']);
const SAFE_ABI = parseAbi([
  'function getOwners() view returns (address[])',
  'function getThreshold() view returns (uint256)',
]);

const RPCS = {
  1: process.env.ETH_RPC_URL || 'https://ethereum.publicnode.com',
  100: process.env.GNOSIS_RPC_URL || 'https://rpc.gnosischain.com',
  8453: process.env.BASE_RPC_URL || 'https://mainnet.base.org',
  84532: process.env.BASE_SEPOLIA_RPC_URL || 'https://sepolia.base.org',
};

const clients = new Map();
function clientFor(chainId) {
  if (!RPCS[chainId]) throw new Error(`No RPC configured for chain ${chainId}`);
  if (!clients.has(chainId)) clients.set(chainId, createPublicClient({ transport: http(RPCS[chainId]) }));
  return clients.get(chainId);
}

function sameAddress(a, b) {
  return typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
}

function addressFromSlot(slot) {
  return slot && slot !== '0x' ? `0x${slot.slice(-40)}` : null;
}

export function governanceMode(authorityChainId, treasuryChainId) {
  return Number(authorityChainId) === Number(treasuryChainId) ? 'same-chain-tba' : 'cross-chain-proof-required';
}

export function assessGovernance(facts) {
  const owners = facts.safeOwners ?? [];
  const tbaControlsSafe = !!facts.tbaAddress && owners.some(owner => sameAddress(owner, facts.tbaAddress));
  const safeOwnsAuthorityNft = sameAddress(facts.authorityOwner, facts.safeAddress);
  const foreignAuthority = facts.token && governanceMode(facts.token.chainId, facts.safeChainId) === 'cross-chain-proof-required';
  const warnings = [];
  let status;

  if (!facts.safeAddress) status = 'no-safe';
  else if (!facts.safeOwners) status = 'read-error';
  else if (tbaControlsSafe && safeOwnsAuthorityNft) status = 'circular-control';
  else if (tbaControlsSafe && foreignAuthority) status = 'unsupported-foreign-authority';
  else if (tbaControlsSafe && !facts.tbaDeployed) status = 'missing-tba-code';
  else if (tbaControlsSafe && !facts.token) status = 'tba-unreadable';
  else if (tbaControlsSafe && !sameAddress(facts.implementation, CANONICAL_V3_IMPLEMENTATION)) status = 'noncanonical-tba';
  else if (tbaControlsSafe && owners.length > 1) status = 'shared-recovery';
  else if (tbaControlsSafe) status = 'nft-controlled';
  else status = 'not-tba-governed';

  if (facts.tbaAddress && !tbaControlsSafe && facts.safeAddress) warnings.push('recorded-tba-is-not-safe-owner');
  if (safeOwnsAuthorityNft && !tbaControlsSafe) warnings.push('safe-held-nft-has-no-tba-authority');
  if (owners.length > 1 && tbaControlsSafe) warnings.push('recovery-or-additional-signer-present');
  if (facts.threshold !== undefined && facts.threshold !== 1n) warnings.push(`safe-threshold-${facts.threshold}`);
  if (facts.byoCandidate && !facts.pairedNft) warnings.push('paired-source-record-missing');
  if (facts.pairedNft && !facts.sourceOwner) warnings.push('source-owner-unavailable');

  const sourceDiverged = !!(facts.sourceOwner && facts.authorityOwner && !sameAddress(facts.sourceOwner, facts.authorityOwner));
  if (sourceDiverged) warnings.push('source-owner-differs-from-key-holder');

  return {
    status,
    warnings,
    tbaControlsSafe,
    safeOwnsAuthorityNft,
    sourceDiverged,
    targetGovernanceMode: facts.pairedNft
      ? governanceMode(facts.pairedNft.sourceChainId, facts.safeChainId)
      : facts.byoCandidate ? 'source-record-required' : 'not-applicable',
    healthy: ['nft-controlled', 'shared-recovery'].includes(status),
  };
}

async function attempt(promise) {
  try {
    return { value: await promise, error: null };
  } catch (error) {
    return { value: null, error: error instanceof Error ? error.message : String(error) };
  }
}

async function readSourceOwner(pairedNft) {
  try {
    const resolution = await verifyOwnershipOrDelegate({
      contract: pairedNft.contract,
      tokenId: pairedNft.tokenId,
      rpcUrl: RPCS[pairedNft.sourceChainId],
      connectedWallet: ZERO_ADDRESS,
    });
    return { value: resolution.actualOwner, error: resolution.actualOwner ? null : resolution.error ?? 'Source owner not found' };
  } catch (error) {
    return { value: null, error: error instanceof Error ? error.message : String(error) };
  }
}

function isByoCandidate(lookup) {
  const name = (lookup.resolvedName ?? lookup.name ?? '').toLowerCase();
  const origin = (lookup.originNft ?? '').toLowerCase();
  return /^(chonk|atom)|normie|mooncat/.test(name) || /^(chonk|atom|normie|mooncat)-.*\.gno$/.test(origin);
}

export async function auditAgentIdentity(lookup, options = {}) {
  const safeChainId = options.safeChainId ?? 100;
  const client = clientFor(safeChainId);
  const safeAddress = lookup.safe ?? lookup.safeAddress ?? null;
  const tbaAddress = lookup.tbaAddress ?? null;
  const pairedNft = lookup.pairedNft ?? null;

  const [code, tokenResult, ownerResult, slotResult, ownersResult, thresholdResult, sourceResult] = await Promise.all([
    tbaAddress ? attempt(client.getBytecode({ address: tbaAddress })) : { value: null, error: null },
    tbaAddress ? attempt(client.readContract({ address: tbaAddress, abi: ACCOUNT_ABI, functionName: 'token' })) : { value: null, error: null },
    tbaAddress ? attempt(client.readContract({ address: tbaAddress, abi: ACCOUNT_ABI, functionName: 'owner' })) : { value: null, error: null },
    tbaAddress ? attempt(client.getStorageAt({ address: tbaAddress, slot: IMPLEMENTATION_SLOT })) : { value: null, error: null },
    safeAddress ? attempt(client.readContract({ address: safeAddress, abi: SAFE_ABI, functionName: 'getOwners' })) : { value: null, error: null },
    safeAddress ? attempt(client.readContract({ address: safeAddress, abi: SAFE_ABI, functionName: 'getThreshold' })) : { value: null, error: null },
    pairedNft ? readSourceOwner(pairedNft) : { value: null, error: null },
  ]);

  const tuple = tokenResult.value;
  const token = tuple ? { chainId: Number(tuple[0]), contract: tuple[1], tokenId: tuple[2].toString() } : null;
  let authorityOwner = ownerResult.value;
  let authorityOwnerError = ownerResult.error;
  if (token) {
    const directOwner = await attempt(client.readContract({
      address: token.contract,
      abi: ERC721_ABI,
      functionName: 'ownerOf',
      args: [BigInt(token.tokenId)],
    }));
    if (directOwner.value) authorityOwner = directOwner.value;
    authorityOwnerError = authorityOwnerError ?? directOwner.error;
  }

  const implementation = addressFromSlot(slotResult.value);
  const facts = {
    safeAddress,
    safeChainId,
    safeOwners: ownersResult.value,
    threshold: thresholdResult.value,
    tbaAddress,
    tbaDeployed: !!code.value && code.value !== '0x',
    implementation,
    token,
    authorityOwner,
    pairedNft,
    byoCandidate: !!pairedNft || isByoCandidate(lookup),
    sourceOwner: sourceResult.value,
  };

  return {
    agent: lookup.resolvedName ?? lookup.name,
    originNft: lookup.originNft ?? null,
    keyNft: lookup.keyNft ?? null,
    pairedNft,
    safeAddress,
    tbaAddress,
    token,
    authorityOwner,
    sourceOwner: sourceResult.value,
    safeOwners: ownersResult.value,
    threshold: thresholdResult.value === undefined || thresholdResult.value === null ? null : thresholdResult.value.toString(),
    implementation,
    ...assessGovernance(facts),
    readErrors: Object.fromEntries(Object.entries({
      token: tokenResult.error,
      tbaOwner: authorityOwnerError,
      implementationSlot: slotResult.error,
      safeOwners: ownersResult.error,
      threshold: thresholdResult.error,
      sourceOwner: sourceResult.error,
    }).filter(([, error]) => !!error)),
  };
}

async function fetchJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
  return response.json();
}

async function main() {
  const args = process.argv.slice(2);
  const option = (name, fallback) => args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
  const appUrl = option('app', 'https://ghostagent.ninja').replace(/\/$/, '');
  const agentFilter = option('agent', null);
  const out = option('out', null);
  const registry = await fetchJson(`${appUrl}/api/agents`);
  const names = registry.agents.map(agent => agent.name).filter(name => !agentFilter || name === agentFilter);
  if (agentFilter && names.length === 0) throw new Error(`Agent not found in public registry: ${agentFilter}`);

  const reports = [];
  let cursor = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (cursor < names.length) {
      const name = names[cursor++];
      try {
        const lookup = await fetchJson(`${appUrl}/api/agent-lookup?q=${encodeURIComponent(name)}`);
        const report = await auditAgentIdentity({ ...lookup, name });
        reports.push(report);
        console.error(`${name}: ${report.status}${report.sourceDiverged ? ' (source diverged)' : ''}`);
      } catch (error) {
        reports.push({ agent: name, status: 'audit-error', error: error instanceof Error ? error.message : String(error) });
        console.error(`${name}: audit-error`);
      }
    }
  }));

  reports.sort((a, b) => a.agent.localeCompare(b.agent));
  const summary = reports.reduce((counts, report) => {
    counts[report.status] = (counts[report.status] ?? 0) + 1;
    return counts;
  }, {});
  const output = {
    generatedAt: new Date().toISOString(),
    appUrl,
    readOnly: true,
    total: reports.length,
    summary,
    reports,
  };
  const json = `${JSON.stringify(output, null, 2)}\n`;
  if (out) await writeFile(out, json);
  else process.stdout.write(json);
  console.error(`Summary: ${JSON.stringify(summary)}${out ? ` → ${out}` : ''}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
