/**
 * @module provision-treasury
 * Chain-parameterized Safe provisioning for agent treasuries.
 *
 * Governance models per docs/TBA_GOVERNOR_SPEC.md §0.3 / §0.5:
 *   A — same-chain NFT → canonical V3 TBA → Safe (+ recovery controller)
 *   B — foreign-NFT governor module (NOT deployed anywhere yet — rejected)
 *   C — bounded delegated spend Safe: verified controller owns it, optional
 *       module caps, provisioner removes itself after wiring
 *
 * The A/B/C choice is per-treasury and lazy — a treasury is provisioned when a
 * spend need appears on that chain, not at agent creation time.
 */

import {
  createPublicClient,
  createWalletClient,
  http,
  encodeFunctionData,
  keccak256,
  encodePacked,
  encodeAbiParameters,
  getCreate2Address,
  concat,
  pad,
  decodeEventLog,
  zeroAddress,
  parseAbi,
  type Address,
  type Chain,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { gnosis, base, mainnet } from 'viem/chains';
import {
  SAFE_PROXY_FACTORY,
  SAFE_SINGLETON,
  SAFE_FALLBACK_HANDLER,
  ERC6551_REGISTRY,
} from '../utils/chains';
import { verifyLegacyNftOwnership } from './gnosis-tba';

// ─── Supported chains ─────────────────────────────────────────────────────────

const SUPPORTED_CHAINS: Record<number, { chain: Chain; rpcEnv: string; rpc: string }> = {
  100:  { chain: gnosis,  rpcEnv: 'GNOSIS_RPC_URL', rpc: 'https://rpc.gnosischain.com' },
  8453: { chain: base,    rpcEnv: 'BASE_RPC_URL',   rpc: 'https://mainnet.base.org' },
  1:    { chain: mainnet, rpcEnv: 'ETH_RPC_URL',    rpc: 'https://eth.drpc.org' },
};

// Tokenbound V3 canonical addresses — mainnet-identical on Gnosis (§1 of the
// spec). Presence is verified via getCode before use on any other chain.
const TB_V3_PROXY = '0x55266d75D1a14E4572138116aF39863Ed6596E7F' as Address;
const TB_V3_IMPL  = '0x41C8f39463A868d3A88af00cd0fe7102F30E44eC' as Address;
const IMPL_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc' as const;

const WORKER_URL =
  process.env.NFTMAIL_WORKER_URL ||
  'https://nftmail-email-worker.richard-159.workers.dev';

// ─── ABIs ─────────────────────────────────────────────────────────────────────

const SafeProxyFactoryABI = [
  {
    name: 'createProxyWithNonce',
    type: 'function',
    inputs: [
      { name: '_singleton', type: 'address' },
      { name: 'initializer', type: 'bytes' },
      { name: 'saltNonce', type: 'uint256' },
    ],
    outputs: [{ name: 'proxy', type: 'address' }],
    stateMutability: 'nonpayable',
  },
  {
    name: 'ProxyCreation',
    type: 'event',
    inputs: [
      { indexed: false, name: 'proxy', type: 'address' },
      { indexed: false, name: 'singleton', type: 'address' },
    ],
  },
] as const;

const SafeSetupABI = [
  {
    name: 'setup',
    type: 'function',
    inputs: [
      { name: '_owners', type: 'address[]' },
      { name: '_threshold', type: 'uint256' },
      { name: 'to', type: 'address' },
      { name: 'data', type: 'bytes' },
      { name: 'fallbackHandler', type: 'address' },
      { name: 'paymentToken', type: 'address' },
      { name: 'payment', type: 'uint256' },
      { name: 'paymentReceiver', type: 'address' },
    ],
    outputs: [],
    stateMutability: 'nonpayable',
  },
] as const;

const SafeABI = parseAbi([
  'function getOwners() view returns (address[])',
  'function getThreshold() view returns (uint256)',
  'function isOwner(address) view returns (bool)',
  'function isModuleEnabled(address) view returns (bool)',
  'function execTransaction(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,bytes signatures) returns (bool)',
  'function enableModule(address module)',
  'function addOwnerWithThreshold(address owner,uint256 _threshold)',
  'function removeOwner(address prevOwner,address owner,uint256 _threshold)',
  'function getModulesPaginated(address start,uint256 pageSize) view returns (address[] array,address next)',
]);

const RegistryABI = parseAbi([
  'function account(address implementation,bytes32 salt,uint256 chainId,address tokenContract,uint256 tokenId) view returns (address)',
  'function createAccount(address implementation,bytes32 salt,uint256 chainId,address tokenContract,uint256 tokenId) returns (address)',
]);

const AccountABI = parseAbi([
  'function initialize(address implementation)',
  'function token() view returns (uint256,address,uint256)',
  'function owner() view returns (address)',
]);

const ZERO_SALT = ('0x' + '00'.repeat(32)) as `0x${string}`;
const SENTINEL = '0x0000000000000000000000000000000000000001' as Address;

// ─── Types ────────────────────────────────────────────────────────────────────

export type TreasuryModel = 'A' | 'B' | 'C';
export type TreasuryPurpose = 'treasury' | 'x402-spend' | 'operations';

export interface TreasuryRecord {
  version: 1;
  agent: string;
  chainId: number;
  safeAddress: string;
  model: TreasuryModel;
  purpose: TreasuryPurpose | string;
  owners: string[];
  threshold: number;
  authorityRef: string;          // e.g. "nft:8453:0xcontract:588" or "controller:0x…"
  modulesEnabled: string[];
  provisionerRemoved: boolean;
  deployTxHash?: string;
  provisionedAt: number;
}

export interface ProvisionTreasuryParams {
  agent: string;                 // bare agent name, e.g. "chonk.588"
  chainId: number;               // treasury chain: 100 | 8453 | 1
  model: TreasuryModel;
  controller: Address;           // verified current authority holder
  purpose?: TreasuryPurpose | string;
  // Model A: NFT that governs via same-chain TBA (must live on chainId)
  authority?: {
    tokenContract: Address;
    tokenId: string;
    sourceChainId?: number;      // defaults to chainId; if different, C-check applies
  };
  delegate?: Address;            // model C: optional hot-key second owner
  modules?: Address[];           // model C: Safe modules to enable before handover
  treasuryPrivateKey: string;
  webhookSecret: string;
}

export interface ProvisionTreasuryResult {
  status: 'ok' | 'error';
  error?: string;
  step?: string;
  safeAddress?: string;
  alreadyExisted?: boolean;
  deployTxHash?: string;
  tbaAddress?: string;
  owners?: string[];
  modulesEnabled?: string[];
  modulesPending?: boolean;
  provisionerRemoved?: boolean;
  record?: TreasuryRecord;
}

// ─── Safe proxy deploy (chain-parameterized) ─────────────────────────────────

interface Clients {
  publicClient: ReturnType<typeof createPublicClient>;
  walletClient: ReturnType<typeof createWalletClient>;
  account: ReturnType<typeof privateKeyToAccount>;
  chain: Chain;
}

function makeClients(chainId: number, treasuryPrivateKey: string): Clients | { error: string } {
  const cfg = SUPPORTED_CHAINS[chainId];
  if (!cfg) {
    return { error: `Unsupported chain ${chainId}. Supported: ${Object.keys(SUPPORTED_CHAINS).join(', ')}` };
  }
  const rpc = process.env[cfg.rpcEnv] || cfg.rpc;
  const key = (treasuryPrivateKey.startsWith('0x') ? treasuryPrivateKey : `0x${treasuryPrivateKey}`) as `0x${string}`;
  const account = privateKeyToAccount(key);
  return {
    chain: cfg.chain,
    account,
    publicClient: createPublicClient({ chain: cfg.chain, transport: http(rpc) }),
    walletClient: createWalletClient({ chain: cfg.chain, transport: http(rpc), account }),
  };
}

async function readOwners(publicClient: Clients['publicClient'], safe: Address) {
  const [owners, threshold] = await Promise.all([
    publicClient.readContract({ address: safe, abi: SafeABI, functionName: 'getOwners' }),
    publicClient.readContract({ address: safe, abi: SafeABI, functionName: 'getThreshold' }),
  ]);
  return { owners: owners as Address[], threshold: threshold as bigint };
}

/**
 * Deploy a Safe proxy deterministically on any supported chain.
 * Idempotent: same (owners, threshold, saltKey, chain) → same address; an
 * existing Safe is adopted only if its owner set matches.
 */
export async function deploySafe(params: {
  chainId: number;
  owners: Address[];
  threshold: number;
  saltKey: string;
  treasuryPrivateKey: string;
}): Promise<{ safeAddress?: string; alreadyExisted?: boolean; deployTxHash?: string; error?: string }> {
  const clients = makeClients(params.chainId, params.treasuryPrivateKey);
  if ('error' in clients) return { error: clients.error };
  const { publicClient, walletClient, chain } = clients;
  const owners = Array.from(new Set(params.owners.map(o => o.toLowerCase()))) as Address[];

  try {
    const setupData = encodeFunctionData({
      abi: SafeSetupABI,
      functionName: 'setup',
      args: [
        owners,
        BigInt(params.threshold),
        zeroAddress,
        '0x',
        SAFE_FALLBACK_HANDLER,
        zeroAddress,
        0n,
        zeroAddress,
      ],
    });

    const saltNonce = BigInt(keccak256(encodePacked(['string'], [params.saltKey])));

    const creationCode = await publicClient.readContract({
      address: SAFE_PROXY_FACTORY,
      abi: parseAbi(['function proxyCreationCode() view returns (bytes)']),
      functionName: 'proxyCreationCode',
    });
    const predicted = getCreate2Address({
      from: SAFE_PROXY_FACTORY,
      salt: keccak256(concat([keccak256(setupData), encodeAbiParameters([{ type: 'uint256' }], [saltNonce])])),
      bytecode: concat([creationCode, pad(SAFE_SINGLETON, { size: 32 })]),
    });

    const existing = await publicClient.getCode({ address: predicted });
    if (existing && existing !== '0x') {
      const { owners: actual, threshold } = await readOwners(publicClient, predicted);
      if (threshold !== BigInt(params.threshold) || actual.length !== owners.length ||
          actual.some(o => !owners.includes(o.toLowerCase() as Address))) {
        return { error: 'Predicted Safe exists with a different owner set — salt collision, refusing to adopt.' };
      }
      return { safeAddress: predicted, alreadyExisted: true };
    }

    const hash = await walletClient.writeContract({
      address: SAFE_PROXY_FACTORY,
      abi: SafeProxyFactoryABI,
      functionName: 'createProxyWithNonce',
      args: [SAFE_SINGLETON, setupData, saltNonce],
      chain,
      account: clients.account,
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') return { error: `Safe deployment reverted: ${hash}` };

    let safeAddress: string | null = null;
    for (const log of receipt.logs) {
      if (log.address.toLowerCase() !== SAFE_PROXY_FACTORY.toLowerCase()) continue;
      try {
        const decoded = decodeEventLog({ abi: SafeProxyFactoryABI, data: log.data, topics: log.topics });
        if (decoded.eventName === 'ProxyCreation') safeAddress = decoded.args.proxy as string;
      } catch { /* not our event */ }
    }
    if (!safeAddress) return { error: 'ProxyCreation event not found in receipt' };
    if (safeAddress.toLowerCase() !== predicted.toLowerCase()) {
      return { error: 'Deployed Safe address does not match CREATE2 prediction' };
    }
    return { safeAddress, deployTxHash: hash };
  } catch (err: unknown) {
    return { error: err instanceof Error ? err.message : 'Safe deployment failed' };
  }
}

// ─── Safe owner-signed self-call (approved-hash trick, threshold 1) ──────────

async function safeSelfCall(clients: Clients, safe: Address, innerData: `0x${string}`) {
  const senderSig =
    `${clients.account.address.slice(2).toLowerCase().padStart(64, '0')}${'00'.repeat(32)}01` as `0x${string}`;
  const hash = await clients.walletClient.writeContract({
    address: safe,
    abi: SafeABI,
    functionName: 'execTransaction',
    args: [safe, 0n, innerData, 0, 0n, 0n, 0n, zeroAddress, zeroAddress, senderSig],
    chain: clients.chain,
    account: clients.account,
  });
  const receipt = await clients.publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error(`Safe execTransaction reverted: ${hash}`);
  return hash;
}

// ─── Model A: same-chain TBA authority ───────────────────────────────────────

async function ensureLocalTba(clients: Clients, tokenContract: Address, tokenId: bigint) {
  const { publicClient, walletClient, chain, account } = clients;
  for (const addr of [ERC6551_REGISTRY, TB_V3_PROXY, TB_V3_IMPL]) {
    const code = await publicClient.getCode({ address: addr as Address });
    if (!code || code === '0x') {
      throw new Error(`Canonical Tokenbound contract ${addr} has no code on chain ${chain.id} — model A unavailable here.`);
    }
  }
  const tbaAddress = await publicClient.readContract({
    address: ERC6551_REGISTRY as Address,
    abi: RegistryABI,
    functionName: 'account',
    args: [TB_V3_PROXY, ZERO_SALT, BigInt(chain.id), tokenContract, tokenId],
  }) as Address;

  const code = await publicClient.getCode({ address: tbaAddress });
  if (!code || code === '0x') {
    const hash = await walletClient.writeContract({
      address: ERC6551_REGISTRY as Address,
      abi: RegistryABI,
      functionName: 'createAccount',
      args: [TB_V3_PROXY, ZERO_SALT, BigInt(chain.id), tokenContract, tokenId],
      chain,
      account,
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error(`TBA deployment reverted: ${hash}`);
  }
  const slot = await publicClient.getStorageAt({ address: tbaAddress, slot: IMPL_SLOT });
  if (!slot || BigInt(slot) === 0n) {
    const hash = await walletClient.writeContract({
      address: tbaAddress,
      abi: AccountABI,
      functionName: 'initialize',
      args: [TB_V3_IMPL],
      chain,
      account,
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error(`TBA initialize reverted: ${hash}`);
  }
  const [token, owner] = await Promise.all([
    publicClient.readContract({ address: tbaAddress, abi: AccountABI, functionName: 'token' }),
    publicClient.readContract({ address: tbaAddress, abi: AccountABI, functionName: 'owner' }),
  ]);
  if (token[0] !== BigInt(chain.id) || token[1].toLowerCase() !== tokenContract.toLowerCase() ||
      token[2] !== tokenId || owner === zeroAddress) {
    throw new Error('TBA binding or owner verification failed on-chain.');
  }
  return { tbaAddress, tbaOwner: owner as Address };
}

// ─── Model C: enable modules, then provisioner removes itself ────────────────

async function wireModelC(clients: Clients, safe: Address, modules: Address[]) {
  const enabled: string[] = [];
  for (const module of modules) {
    const isEnabled = await clients.publicClient.readContract({
      address: safe, abi: SafeABI, functionName: 'isModuleEnabled', args: [module],
    });
    if (isEnabled) { enabled.push(module); continue; }
    const innerData = encodeFunctionData({ abi: SafeABI, functionName: 'enableModule', args: [module] });
    await safeSelfCall(clients, safe, innerData);
    enabled.push(module);
  }
  // Provisioner removes itself; threshold stays 1. SENTINEL precedes owners[0].
  const { owners } = await readOwners(clients.publicClient, safe);
  const self = clients.account.address.toLowerCase() as Address;
  const idx = owners.findIndex(o => o.toLowerCase() === self);
  if (idx === -1) return { enabled, removed: false };
  const prevOwner = idx === 0 ? SENTINEL : owners[idx - 1];
  const removeData = encodeFunctionData({
    abi: SafeABI, functionName: 'removeOwner', args: [prevOwner, self, 1n],
  });
  await safeSelfCall(clients, safe, removeData);
  const after = await readOwners(clients.publicClient, safe);
  return { enabled, removed: !after.owners.some(o => o.toLowerCase() === self) };
}

// ─── Treasury registry (worker KV) ────────────────────────────────────────────

async function recordTreasury(record: TreasuryRecord, webhookSecret: string, owner: string) {
  const indexKey = `treasuries:${record.agent.toLowerCase()}`;
  const put = (key: string, value: unknown) =>
    fetch(WORKER_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'kvPut', key, value, ownerAddress: owner, webhookSecret,
      }),
    });

  await put(`treasury:${record.agent.toLowerCase()}:${record.chainId}`, record);

  try {
    const res = await fetch(WORKER_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'kvGet', key: indexKey }),
    });
    const data = await res.json() as { value?: string };
    const index = data.value ? JSON.parse(data.value) as { chainId: number; safeAddress: string }[] : [];
    if (!index.some(t => t.chainId === record.chainId && t.safeAddress.toLowerCase() === record.safeAddress.toLowerCase())) {
      index.push({ chainId: record.chainId, safeAddress: record.safeAddress });
      await put(indexKey, index);
    }
  } catch {
    // index update is best-effort; the per-chain record is authoritative
  }
}

// ─── Orchestrator ─────────────────────────────────────────────────────────────

export async function provisionTreasury(params: ProvisionTreasuryParams): Promise<ProvisionTreasuryResult> {
  const { agent, chainId, model, controller } = params;
  const purpose = params.purpose ?? (model === 'C' ? 'x402-spend' : 'treasury');
  const clients = makeClients(chainId, params.treasuryPrivateKey);
  if ('error' in clients) return { status: 'error', step: 'chain', error: clients.error };
  const provisioner = clients.account.address;

  if (model === 'B') {
    return {
      status: 'error', step: 'model',
      error: 'Model B (cross-chain governor module) is not deployed on any chain. Use model A (same-chain NFT) or model C (bounded delegated spend).',
    };
  }

  // Model A — same-chain NFT → TBA → Safe
  if (model === 'A') {
    if (!params.authority?.tokenContract || !params.authority.tokenId) {
      return { status: 'error', step: 'authority', error: 'Model A requires authority {tokenContract, tokenId} on the treasury chain.' };
    }
    const sourceChain = params.authority.sourceChainId ?? chainId;
    if (sourceChain !== chainId) {
      return {
        status: 'error', step: 'authority',
        error: `Model A requires the NFT on the treasury chain (${chainId}); got sourceChainId ${sourceChain}. A foreign NFT is the zombie-mirror failure — use model C or B.`,
      };
    }
    const ownership = await verifyLegacyNftOwnership(
      { sourceChainId: chainId, contractAddress: params.authority.tokenContract, tokenId: BigInt(params.authority.tokenId) },
      controller,
    );
    if (!ownership.verified) {
      return {
        status: 'error', step: 'authority',
        error: ownership.actualOwner
          ? `Controller ${controller} does not own the authority NFT — owner is ${ownership.actualOwner}`
          : 'Authority NFT ownership could not be verified on-chain',
      };
    }
    let tbaAddress: Address;
    try {
      const tba = await ensureLocalTba(clients, params.authority.tokenContract, BigInt(params.authority.tokenId));
      tbaAddress = tba.tbaAddress;
    } catch (err) {
      return { status: 'error', step: 'tba', error: err instanceof Error ? err.message : 'TBA provisioning failed' };
    }
    const deployed = await deploySafe({
      chainId,
      owners: [tbaAddress, controller],
      threshold: 1,
      saltKey: `${agent.toLowerCase()}:${chainId}:${purpose}`,
      treasuryPrivateKey: params.treasuryPrivateKey,
    });
    if (!deployed.safeAddress) {
      return { status: 'error', step: 'safe', error: deployed.error };
    }
    const record: TreasuryRecord = {
      version: 1, agent: agent.toLowerCase(), chainId,
      safeAddress: deployed.safeAddress, model: 'A', purpose,
      owners: [tbaAddress.toLowerCase(), controller.toLowerCase()], threshold: 1,
      authorityRef: `nft:${chainId}:${params.authority.tokenContract.toLowerCase()}:${params.authority.tokenId}`,
      modulesEnabled: [], provisionerRemoved: true,
      deployTxHash: deployed.deployTxHash, provisionedAt: Date.now(),
    };
    await recordTreasury(record, params.webhookSecret, controller);
    return {
      status: 'ok', safeAddress: deployed.safeAddress, alreadyExisted: deployed.alreadyExisted,
      deployTxHash: deployed.deployTxHash, tbaAddress,
      owners: record.owners, modulesEnabled: [], provisionerRemoved: true, record,
    };
  }

  // Model C — bounded delegated spend Safe
  const modules = (params.modules ?? []) as Address[];
  const delegate = params.delegate?.toLowerCase() as Address | undefined;
  // Provisioner is an owner only while modules need wiring; it removes itself after.
  const needsProvisioner = modules.length > 0;
  const owners = [controller.toLowerCase(), delegate, needsProvisioner ? provisioner.toLowerCase() : undefined]
    .filter((o): o is string => !!o) as Address[];

  // If authority info is supplied, verify the controller currently owns the
  // source NFT — model C derives its controller from a FRESH check, never a record.
  if (params.authority?.sourceChainId && params.authority.tokenContract && params.authority.tokenId) {
    const ownership = await verifyLegacyNftOwnership(
      {
        sourceChainId: params.authority.sourceChainId,
        contractAddress: params.authority.tokenContract,
        tokenId: BigInt(params.authority.tokenId),
      },
      controller,
    );
    if (!ownership.verified) {
      return {
        status: 'error', step: 'authority',
        error: ownership.actualOwner
          ? `Controller ${controller} no longer owns the source NFT — owner is ${ownership.actualOwner}. Rebind required.`
          : 'Source NFT ownership could not be verified — refusing to provision a delegated Safe.',
      };
    }
  }

  const deployed = await deploySafe({
    chainId,
    owners,
    threshold: 1,
    saltKey: `${agent.toLowerCase()}:${chainId}:${purpose}`,
    treasuryPrivateKey: params.treasuryPrivateKey,
  });
  if (!deployed.safeAddress) {
    return { status: 'error', step: 'safe', error: deployed.error };
  }
  const safe = deployed.safeAddress as Address;

  let modulesEnabled: string[] = [];
  let provisionerRemoved = !needsProvisioner;
  if (needsProvisioner) {
    // Provisioner is a verified owner of the deployed Safe (deploySafe checked
    // the owner set on both fresh deploys and adoptions), so wiring is safe to
    // run on retries too — idempotent enable + self-removal.
    try {
      const wired = await wireModelC(clients, safe, modules);
      modulesEnabled = wired.enabled;
      provisionerRemoved = wired.removed;
    } catch (err) {
      return {
        status: 'error', step: 'modules',
        error: `Safe deployed at ${safe} but module wiring failed: ${err instanceof Error ? err.message : err}. Provisioner remains an owner.`,
      };
    }
  }

  const record: TreasuryRecord = {
    version: 1, agent: agent.toLowerCase(), chainId,
    safeAddress: safe, model: 'C', purpose,
    owners: owners.filter(o => o !== provisioner.toLowerCase()), threshold: 1,
    authorityRef: params.authority?.tokenContract
      ? `delegated:${params.authority.sourceChainId ?? chainId}:${params.authority.tokenContract.toLowerCase()}:${params.authority.tokenId}`
      : `controller:${controller.toLowerCase()}`,
    modulesEnabled,
    provisionerRemoved,
    deployTxHash: deployed.deployTxHash, provisionedAt: Date.now(),
  };
  await recordTreasury(record, params.webhookSecret, controller);

  return {
    status: 'ok', safeAddress: safe, alreadyExisted: deployed.alreadyExisted,
    deployTxHash: deployed.deployTxHash,
    owners: record.owners, modulesEnabled,
    modulesPending: modules.length > 0 && modulesEnabled.length === 0,
    provisionerRemoved, record,
  };
}
