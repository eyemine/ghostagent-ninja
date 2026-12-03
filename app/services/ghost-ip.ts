/**
 * @module ghost-ip
 * On-chain IP registry + license NFT + revenue splits (replaces Story Protocol).
 * Client-side viem helpers for the ip-portal. Contracts are immutable and
 * admin-free; provenance documents live in attestations + IPFS.
 */

import { parseAbi, type Address, type PublicClient, type WalletClient } from 'viem';

export const GHOST_IP_ADDRESS = (process.env.NEXT_PUBLIC_GHOST_IP_ADDRESS ?? '') as Address;
export const SPLITS_FACTORY_ADDRESS = (process.env.NEXT_PUBLIC_SPLITS_FACTORY_ADDRESS ?? '') as Address;

export const GHOST_IP_ABI = parseAbi([
  'function register(bytes32 contentHash, string termsURI, address splits, uint256 price) returns (uint256 ipId)',
  'function setTerms(uint256 ipId, string termsURI, address splits, uint256 price)',
  'function issue(uint256 ipId, address to, string termsURI) returns (uint256)',
  'function mint(uint256 ipId) payable returns (uint256)',
  'function assets(uint256 ipId) view returns (address owner, bytes32 contentHash, string termsURI, address splits, uint256 price)',
  'function licenses(uint256 licenseId) view returns (uint256 ipId, string termsURI)',
  'function licensedBalanceOf(uint256 ipId, address holder) view returns (uint256)',
  'function nextIpId() view returns (uint256)',
  'function nextLicenseId() view returns (uint256)',
  'function ownerOf(uint256 tokenId) view returns (address)',
  'event IPRegistered(uint256 indexed ipId, address indexed owner, bytes32 contentHash, string termsURI)',
  'event LicenseIssued(uint256 indexed licenseId, uint256 indexed ipId, address indexed to, string termsURI)',
]);

export const SPLITS_FACTORY_ABI = parseAbi([
  'function createSplits(address[] recipients, uint256[] bps) returns (address splits)',
  'event SplitsCreated(address indexed splits, address indexed creator, address[] recipients, uint256[] bps)',
]);

export const SPLITS_ABI = parseAbi([
  'function pending(address) view returns (uint256)',
  'function withdraw()',
  'function withdrawTo(address to)',
]);

export interface IpAsset {
  owner: Address;
  contentHash: `0x${string}`;
  termsURI: string;
  splits: Address;
  price: bigint;
}

export async function readAsset(client: PublicClient, ipId: bigint): Promise<IpAsset> {
  const [owner, contentHash, termsURI, splits, price] = (await client.readContract({
    address: GHOST_IP_ADDRESS,
    abi: GHOST_IP_ABI,
    functionName: 'assets',
    args: [ipId],
  })) as [Address, `0x${string}`, string, Address, bigint];
  return { owner, contentHash, termsURI, splits, price };
}

/** All IP assets registered by an owner (event scan — small ranges on public RPCs). */
export async function assetsOwnedBy(client: PublicClient, owner: Address): Promise<bigint[]> {
  const logs = await client.getLogs({
    address: GHOST_IP_ADDRESS,
    event: {
      type: 'event',
      name: 'IPRegistered',
      inputs: [
        { name: 'ipId', type: 'uint256', indexed: true },
        { name: 'owner', type: 'address', indexed: true },
        { name: 'contentHash', type: 'bytes32', indexed: false },
        { name: 'termsURI', type: 'string', indexed: false },
      ],
    },
    args: { owner },
    fromBlock: 0n,
    toBlock: 'latest',
  });
  return logs.map((l) => l.args.ipId as bigint);
}

/** Licenses issued to a holder (event scan — small ranges on public RPCs). */
export async function licensesIssuedTo(
  client: PublicClient,
  holder: Address,
): Promise<Array<{ licenseId: bigint; ipId: bigint }>> {
  const logs = await client.getLogs({
    address: GHOST_IP_ADDRESS,
    event: {
      type: 'event',
      name: 'LicenseIssued',
      inputs: [
        { name: 'licenseId', type: 'uint256', indexed: true },
        { name: 'ipId', type: 'uint256', indexed: true },
        { name: 'to', type: 'address', indexed: true },
        { name: 'termsURI', type: 'string', indexed: false },
      ],
    },
    args: { to: holder },
    fromBlock: 0n,
    toBlock: 'latest',
  });
  return logs.map((l) => ({
    licenseId: l.args.licenseId as bigint,
    ipId: l.args.ipId as bigint,
  }));
}

export async function registerIp(
  wallet: WalletClient,
  chain: NonNullable<WalletClient['chain']>,
  params: { contentHash: `0x${string}`; termsURI: string; splits: Address; price: bigint },
): Promise<`0x${string}`> {
  return wallet.writeContract({
    address: GHOST_IP_ADDRESS,
    abi: GHOST_IP_ABI,
    functionName: 'register',
    args: [params.contentHash, params.termsURI, params.splits, params.price],
    chain,
    account: wallet.account!,
  });
}

export async function issueLicense(
  wallet: WalletClient,
  chain: NonNullable<WalletClient['chain']>,
  ipId: bigint,
  to: Address,
  termsURI: string,
): Promise<`0x${string}`> {
  return wallet.writeContract({
    address: GHOST_IP_ADDRESS,
    abi: GHOST_IP_ABI,
    functionName: 'issue',
    args: [ipId, to, termsURI],
    chain,
    account: wallet.account!,
  });
}

export async function createSplits(
  wallet: WalletClient,
  chain: NonNullable<WalletClient['chain']>,
  recipients: Address[],
  bps: bigint[],
): Promise<`0x${string}`> {
  return wallet.writeContract({
    address: SPLITS_FACTORY_ADDRESS,
    abi: SPLITS_FACTORY_ABI,
    functionName: 'createSplits',
    args: [recipients, bps],
    chain,
    account: wallet.account!,
  });
}
