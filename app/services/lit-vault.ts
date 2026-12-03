/**
 * @module lit-vault
 * License-gated encrypted content vaults — the Lit replacement for cdr-vault.ts
 * (Story CDR). CLIENT-SIDE ONLY: plaintext never leaves the browser; only the
 * ciphertext vault document is uploaded/pinned.
 *
 * Gating: Lit nodes evaluate an EVM contract read before releasing decryption:
 *   GhostIP.licensedBalanceOf(ipId, :userAddress) > 0
 * i.e. the caller must hold a license NFT for that IP asset on the gating chain.
 *
 * Swappability (the anti-Story-migration property): the vault document is plain
 * JSON; re-encrypting under a new gating scheme never touches the registered
 * IP, issued licenses, or splits.
 */

import { createLitClient } from '@lit-protocol/lit-client';
import { nagaTest, nagaDev } from '@lit-protocol/networks';
import { createAuthManager, storagePlugins } from '@lit-protocol/auth';
import type { WalletClient } from 'viem';

type LitClient = Awaited<ReturnType<typeof createLitClient>>;
export type LitAuthContext = unknown;

const NETWORK = process.env.NEXT_PUBLIC_LIT_NETWORK ?? 'nagaTest';
const GHOST_IP_ADDRESS = process.env.NEXT_PUBLIC_GHOST_IP_ADDRESS ?? '';

let clientPromise: Promise<LitClient> | null = null;

export async function getLitClient(): Promise<LitClient> {
  if (!clientPromise) {
    const network = NETWORK === 'nagaDev' ? nagaDev : nagaTest;
    clientPromise = createLitClient({ network });
  }
  return clientPromise;
}

/** Lit chain name for the chain that holds the GhostIP contract */
export function litChainName(chainId: number): string {
  return { 8453: 'base', 1: 'ethereum', 100: 'gnosis' }[chainId] ?? 'base';
}

export interface VaultDocument {
  version: 'ghost-lit-vault/1';
  ipId: string;
  chain: string; // lit chain name for the gating read
  ghostIp: string;
  ciphertext: string;
  dataToEncryptHash: string;
}

interface EvmContractCondition {
  contractAddress: string;
  functionName: string;
  functionParams: string[];
  functionAbi: {
    type: 'function'; name: string; stateMutability: 'view';
    inputs: { name: string; type: string }[];
    outputs: { name: string; type: string }[];
  };
  chain: string;
  returnValueTest: { comparator: '>'; value: '0' };
}

function licenseConditions(ipId: string, chain: string): EvmContractCondition[] {
  return [
    {
      contractAddress: GHOST_IP_ADDRESS,
      functionName: 'licensedBalanceOf',
      functionParams: [ipId, ':userAddress'],
      functionAbi: {
        type: 'function',
        name: 'licensedBalanceOf',
        stateMutability: 'view',
        inputs: [
          { name: 'ipId', type: 'uint256' },
          { name: 'holder', type: 'address' },
        ],
        outputs: [{ name: '', type: 'uint256' }],
      },
      chain,
      returnValueTest: { comparator: '>', value: '0' },
    },
  ];
}

export async function encryptForLicense(params: {
  ipId: bigint | string;
  chainId: number;
  data: string | Uint8Array;
}): Promise<VaultDocument> {
  const client = await getLitClient();
  const chain = litChainName(params.chainId);
  const result = (await client.encrypt({
    dataToEncrypt: params.data as never,
    evmContractConditions: licenseConditions(params.ipId.toString(), chain) as never,
  } as never)) as { ciphertext: string; dataToEncryptHash: string };
  return {
    version: 'ghost-lit-vault/1',
    ipId: params.ipId.toString(),
    chain,
    ghostIp: GHOST_IP_ADDRESS,
    ciphertext: result.ciphertext,
    dataToEncryptHash: result.dataToEncryptHash,
  };
}

export async function decryptVault(
  vault: VaultDocument,
  authContext: LitAuthContext,
): Promise<string | Uint8Array> {
  const client = await getLitClient();
  const res = (await client.decrypt({
    ciphertext: vault.ciphertext,
    dataToEncryptHash: vault.dataToEncryptHash,
    evmContractConditions: licenseConditions(vault.ipId, vault.chain) as never,
    authContext,
  } as never)) as { decryptedData: string | Uint8Array };
  return res.decryptedData;
}

/** Build the EOA auth context for a connected (Privy/viem) wallet. */
export async function makeWalletAuthContext(
  walletClient: WalletClient,
  domain: string,
): Promise<LitAuthContext> {
  const authManager = createAuthManager({
    storage: storagePlugins.localStorage({
      appName: 'ghostagent-ip-portal',
      networkName: NETWORK,
      localStorage,
    }),
  });
  return authManager.createEoaAuthContext({
    authConfig: {
      domain,
      statement: 'Sign to decrypt license-gated content. This does not send a transaction.',
    } as never,
    config: { account: walletClient as never },
    litClient: await getLitClient(),
  });
}
