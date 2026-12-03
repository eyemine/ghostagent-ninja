# GhostIP — Self-Sovereign IP Registry Spec

**Replaces:** Story Protocol IP assets + license tokens + royalty module + CDR vaults
(deprecated when Story migrated $IP → $DATA on SUI).
**Design rule:** own the registry, licenses, and money flows on EVM; rent only the
encryption key management — if the encryption layer dies, re-encrypt content without
touching registered IP or issued licenses.

## Components

| Piece | Where | Dependency |
|---|---|---|
| `src/GhostIP.sol` | registry + license ERC-721, immutable, admin-free | none |
| `src/GhostSplits.sol` | pull-payment splitter, recipients+bps fixed at construction | none |
| `src/GhostSplitsFactory.sol` | deploys GhostSplits, emits `SplitsCreated` | none |
| `app/services/ghost-ip.ts` | viem helpers (read/write/event scans) | — |
| `app/services/lit-vault.ts` | Lit encrypt/decrypt gated by `licensedBalanceOf` | Lit (rented, swappable) |
| `app/ip-portal/` | register / licenses / vault UI | — |

## Flow

1. **Terms document** — create with the attest tool (`/attest`), pin to IPFS.
   Provenance lives in the attestation; the contract is only the enforceable index.
2. **Register** — `register(contentHash, termsURI, splits, price)` where contentHash
   is keccak256 of the work. `splits` may be `0x0` (owner direct), an existing
   splitter, or any payout address — including a 0xSplits contract if ever wanted;
   the registry does not care.
3. **License** — owner grants via `issue(ipId, to, termsURI)`; public paid mints via
   `mint(ipId)` when `price > 0`, proceeds forwarded to `splits` in the same tx.
4. **Encrypt** — `encryptForLicense()` in-browser; plaintext never leaves the device.
   Lit access condition: `licensedBalanceOf(ipId, :userAddress) > 0` on the gating chain.
   Output is a plain JSON vault document (`ghost-lit-vault/1`) — pin to IPFS.
5. **Decrypt** — wallet signs a Lit auth message (no transaction); nodes evaluate the
   on-chain read before releasing key shares.

## Invariants

- No owner role, no pause, no upgrade on any contract.
- License counts track transfers/burns via `_update` (7 forge tests green,
  `forge test --skip script`).
- `mint()` requires `price > 0`; `issue()` is owner-only; `transferIP()` moves
  asset ownership without touching licenses.
- Rounding dust in GhostSplits goes to the first recipient.

## Deploy

```bash
forge script script/DeployGhostIP.s.sol --rpc-url base --broadcast   # needs PRIVATE_KEY
```

Then set `NEXT_PUBLIC_GHOST_IP_ADDRESS`, `NEXT_PUBLIC_SPLITS_FACTORY_ADDRESS`,
`NEXT_PUBLIC_LIT_NETWORK` (see env.example).

## Migration note

`.creation.ip` / `.moltbook.ip` domain minting (Story chain 1514) was dropped from the
portal UI with the Story deprecation; `/api/gasless-ip-mint` still exists but should be
considered legacy. `docs/cdr-spike-notes.md` is historical reference only.
