import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assessGovernance,
  governanceMode,
  CANONICAL_V3_IMPLEMENTATION,
} from './governance-audit.mjs';

const TBA = '0x0000000000000000000000000000000000000011';
const SAFE = '0x0000000000000000000000000000000000000022';
const OWNER_A = '0x00000000000000000000000000000000000000aa';
const OWNER_B = '0x00000000000000000000000000000000000000bb';
const RECOVERY = '0x00000000000000000000000000000000000000cc';
const NFT = '0x00000000000000000000000000000000000000dd';

function fixture(overrides = {}) {
  return {
    safeAddress: SAFE,
    safeChainId: 100,
    safeOwners: [TBA],
    threshold: 1n,
    tbaAddress: TBA,
    tbaDeployed: true,
    implementation: CANONICAL_V3_IMPLEMENTATION,
    token: { chainId: 100, contract: NFT, tokenId: '2' },
    authorityOwner: OWNER_A,
    pairedNft: null,
    sourceOwner: null,
    ...overrides,
  };
}

test('same-chain NFT account controls its Safe', () => {
  const result = assessGovernance(fixture());
  assert.equal(result.status, 'nft-controlled');
  assert.equal(result.healthy, true);
  assert.equal(result.tbaControlsSafe, true);
  assert.equal(result.safeOwnsAuthorityNft, false);
});

test('an NFT ownership transfer preserves the TBA and Safe relationship', () => {
  const before = assessGovernance(fixture());
  const after = assessGovernance(fixture({ authorityOwner: OWNER_B }));
  assert.equal(before.status, 'nft-controlled');
  assert.equal(after.status, 'nft-controlled');
  assert.equal(after.tbaControlsSafe, true);
});

test('additional recovery signer is reported separately', () => {
  const result = assessGovernance(fixture({ safeOwners: [TBA, RECOVERY] }));
  assert.equal(result.status, 'shared-recovery');
  assert.equal(result.healthy, true);
  assert.ok(result.warnings.includes('recovery-or-additional-signer-present'));
});

test('Safe-held authority NFT with TBA control is circular', () => {
  const result = assessGovernance(fixture({ authorityOwner: SAFE }));
  assert.equal(result.status, 'circular-control');
  assert.equal(result.healthy, false);
  assert.equal(result.safeOwnsAuthorityNft, true);
});

test('Safe-held identity beacon without TBA authority is not circular', () => {
  const result = assessGovernance(fixture({ authorityOwner: SAFE, safeOwners: [OWNER_A] }));
  assert.equal(result.status, 'not-tba-governed');
  assert.equal(result.safeOwnsAuthorityNft, true);
  assert.ok(result.warnings.includes('safe-held-nft-has-no-tba-authority'));
});

test('foreign mirror TBA cannot be accepted as Gnosis Safe authority', () => {
  const result = assessGovernance(fixture({
    token: { chainId: 8453, contract: NFT, tokenId: '599' },
    pairedNft: { sourceChainId: 8453, contract: NFT, tokenId: '599' },
  }));
  assert.equal(result.status, 'unsupported-foreign-authority');
  assert.equal(result.healthy, false);
  assert.equal(result.targetGovernanceMode, 'cross-chain-proof-required');
});

test('missing TBA code is not healthy', () => {
  const result = assessGovernance(fixture({ tbaDeployed: false }));
  assert.equal(result.status, 'missing-tba-code');
  assert.equal(result.healthy, false);
});

test('noncanonical account implementation is flagged', () => {
  const result = assessGovernance(fixture({ implementation: RECOVERY }));
  assert.equal(result.status, 'noncanonical-tba');
  assert.equal(result.healthy, false);
});

test('recorded TBA that is not a Safe owner is not NFT governance', () => {
  const result = assessGovernance(fixture({ safeOwners: [OWNER_A] }));
  assert.equal(result.status, 'not-tba-governed');
  assert.equal(result.tbaControlsSafe, false);
  assert.ok(result.warnings.includes('recorded-tba-is-not-safe-owner'));
});

test('source BYO owner divergence is visible without conflating tier and authority', () => {
  const result = assessGovernance(fixture({
    safeOwners: [TBA, RECOVERY],
    pairedNft: { sourceChainId: 8453, contract: NFT, tokenId: '599' },
    sourceOwner: OWNER_B,
  }));
  assert.equal(result.status, 'shared-recovery');
  assert.equal(result.sourceDiverged, true);
  assert.ok(result.warnings.includes('source-owner-differs-from-key-holder'));
});

test('BYO identity without a source-pairing record is an audit gap', () => {
  const result = assessGovernance(fixture({ byoCandidate: true }));
  assert.equal(result.targetGovernanceMode, 'source-record-required');
  assert.ok(result.warnings.includes('paired-source-record-missing'));
});

test('governance mode is same-chain only when authority and treasury share a chain', () => {
  assert.equal(governanceMode(8453, 8453), 'same-chain-tba');
  assert.equal(governanceMode(8453, 100), 'cross-chain-proof-required');
  assert.equal(governanceMode(100, 100), 'same-chain-tba');
  assert.equal(governanceMode(1, 100), 'cross-chain-proof-required');
});
