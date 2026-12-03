# Agent Safe Governance: Canonical ERC-6551 + Beacon Governor Spec

Status: v0.3 — governance model reset: beacon = identity/tier, authority = control, Safe = treasury (2026-11-30)
Scope: 23 registered agents (live audit 2026-11-30, `scripts/governance-audit.mjs`)

## 0. Governance model reset — authoritative, supersedes §3b where they conflict

Three roles that were previously conflated under the word "key" are now separated.
Every governance claim must name which role it is about.

| Role | What it is | What it is NOT |
|---|---|---|
| **Beacon** | `.gno` / `.nftmail.gno` identity + service-tier NFT. Stable across sales; token-ID parity can set lite/premium tier | A key. Holding it inside the Safe it would otherwise control is fine **only because it has no signing authority** |
| **Authority** | Whatever can authorize `Safe.execTransaction`: a canonical V3 TBA bound to a transferable NFT, or an explicitly permissioned executor | The beacon, unless it is *also* the authority NFT — which it must not be while held inside the Safe |
| **Safe** | The treasury address. Stable across ownership transfers | The identity; an agent keeps its name, Safe address and reputation when the authority NFT changes hands |

### 0.1 Live audit — full registry, 2026-11-30

`node scripts/governance-audit.mjs` (read-only, output:
`/tmp/ghostagent-governance-audit-2026-11-30-v2.json`) over all 23 agents:

- **No circular Safe owner found.** No active foreign-mirror TBA as Safe owner.
- **1 `shared-recovery`:** hopr1 — the only canonical-TBA-governed agent (key NFT's TBA +
  `0xf251…` recovery signer, threshold 1).
- **13 `not-tba-governed`:** every other existing Safe is plain EOA-governed. The recorded
  TBA/tying is not a Safe owner. "Your NFT governs your agent" is false for all but hopr1.
- **9 `no-safe`.**
- **14 BYO candidates missing a source-pairing record** (`paired-source-record-missing`) —
  the pairing was verified at molt time but not persisted in a form the audit can re-verify.
  These are audit gaps to close, not safe-by-default states.

### 0.2 Quarantined paths (2026-11-30) — do not resurrect

- `app/api/molt/collection/route.ts` + `app/molt/collection/page.tsx` — paid 2 xDAI then
  claimed a foreign (Base/Ethereum) NFT's **Gnosis mirror TBA** would govern the Safe.
  A Gnosis contract cannot read `ownerOf` on Base/Ethereum; the mirror TBA's `owner()`
  resolves to whatever the Gnosis-bound copy says — unverifiable, possibly the deployer.
  Stubbed; takes no payment.
- `app/api/admin/retrofit-tba/route.ts`, `app/api/admin/migrate-safe/route.ts` — admin
  paths deriving the same unusable cross-chain mirror accounts. Stubbed.
- `app/services/collection-molt.ts` — still carries the wrong claims in comments; treat as
  historical only. Any future same-chain variant must go through §0.3 gates.
- `src/GhostRegistry.sol` `molt()` — creates a TBA, installs it as Safe owner, then
  **transfers the TBA's own NFT into that Safe**: `Safe → owns NFT → TBA.owner() = Safe →
  owns Safe`. Circular, unrecoverable without a second owner/module. Do not call it for
  Safe governance. `registerByoGovernor()` only records a mapping — it neither installs
  nor enforces Safe governance.

### 0.3 Target models

**A — home-chain authority + treasury (preferred, default).**
`NFT @ chain X → canonical V3 TBA @ chain X → Safe @ chain X`. `owner()` is read
atomically on the same chain; an NFT transfer moves Safe control with zero watchers,
bridges or rebinding. Chonks → Base Safe, POW → Ethereum Safe, `.gno` → Gnosis Safe.
The Gnosis beacon remains identity/tier metadata and does not control the foreign
treasury. ENS names need a namehash-based authority resolver (wrapping/ENSv2 mutable
token IDs make plain ERC-6551 binding unstable — §3b).

**B — cross-chain governor (only if the treasury must stay on Gnosis).**
`source NFT @ Base/Ethereum → fresh ownership proof → Governor Module @ Gnosis → Safe`.
The beacon stays metadata; no mirror TBA. **Every asset-moving execution must verify
current source-chain authority** — a stale `controller` mapping + watcher lets a seller
drain between sale and freeze. Two honest levels: (1) operator-attested fresh proof
(explicit runtime trust), (2) Hashi/storage-proof verification. A withdrawal timelock is
defence-in-depth, not a substitute.

**Forbidden in both:** mirror TBA of a foreign NFT as Safe owner; authority NFT held
inside its own Safe while that TBA is a Safe owner (circular); removing the last proven
owner before the replacement executes a real tx.

### 0.4 Migration gates — per Safe, in order, all on-chain-verified

1. Enumerate: beacon owner, authority NFT owner, `TBA.token()`/`owner()`, Safe
   owners/threshold, source-chain BYO owner (`governance-audit.mjs` output per agent).
2. Classify with the conformance taxonomy (`governance-audit.test.mjs`): `healthy` /
   `shared-recovery` / `not-tba-governed` / `circular` / `unsupported-foreign-tba` /
   `noncanonical-tba` / `no-safe`.
3. Install authority per model A, B or C (canonical proxy + `initialize(V3_IMPL)`, slot
   verified — §1 rules still apply; model C additionally requires module caps wired
   before first spend).
4. Prove transfer-follows: simulate seller transfer → seller `TBA.execute` fails, buyer
   succeeds. For model B: prove execution without a fresh proof is rejected.
5. Only then remove `0xf251…` / recovery signer **through the TBA**, and flip the public
   copy to "transfer-follows-NFT governance". Until step 5 lands, status stays
   `shared-recovery` and copy stays "your NFT is your login".

### 0.5 The A/B choice is per-treasury and lazy — model C for spend wallets

The governance model is chosen **per treasury at provisioning time, not at agent
creation**. Agent creation fixes only the identity (beacon + ERC-8004 record);
treasuries are additive and revocable. An agent created on Gnosis with an xDAI
treasury is not locked in — when the first x402 quote demands USDC on Base, the
orchestrator provisions a Base treasury **then**.

This matters for ENS names and POW NFTs on Ethereum whose owners cannot know future
spend chains at creation time. Three models, chosen by risk:

| Model | Authority | When |
|---|---|---|
| **A — same-chain** | `NFT → TBA → Safe`, atomic `owner()` | Always when NFT and treasury share a chain. Default. |
| **C — bounded delegated spend** | Verified current controller (or delegated key) owns the Safe; DailyBudget/HITL modules cap it; watcher rebinds/freezes on source-owner divergence | Late-discovered spend chains (e.g. USDC on Base for x402). Small balances only. Honest copy: "the verified owner delegated a capped spend wallet" — NOT transfer-follows-NFT. |
| **B — cross-chain governor** | Foreign NFT + governor module verifying fresh source-chain proof per execution | Only when a foreign NFT must govern a **large** treasury on another chain — when C's risk bound is insufficient. |

Model B is impossible to shortcut: a TBA bound to a foreign-chain NFT is a zombie
(`owner()` → `address(0)`, the exact failure the mirror-TBA path shipped). If the
NFT can't reach the chain trustlessly, either bound the risk (C) or pay for proofs (B).

Spend-wallet (C) invariants: balance ceiling enforced by modules; controller derived
from a fresh source-chain verification at provisioning, not from a stale record;
rebindable on sale; freeze on divergence; never holds the agent's treasury or beacon.

### 0.6 Shipped tools (2026-11-30)

**`POST /api/treasury/provision`** (`app/services/provision-treasury.ts`) —
chain-parameterized Safe provisioning for models A and C on Gnosis (100),
Base (8453) and Ethereum (1). Webhook-secret gated; treasury relayer pays gas.
Model B is rejected with an explicit error until a governor module exists.
Model A deploys the canonical V3 TBA on the treasury chain (fails loudly if
Tokenbound contracts have no code there — never assumes). Model C verifies the
controller against a fresh source-chain `ownerOf` when `authority` is supplied,
wires Safe modules, then the provisioner removes itself — retry-safe.
Records land in worker KV (`treasury:{agent}:{chainId}` + `treasuries:{agent}`
index); `GET /api/treasury?agent=` lists them.

**`POST|GET /api/attest`** (`app/services/attestation.ts`) — standalone
single-function multi-chain attestation tool, generalizing the authorship
declaration stack (Story IPA linkage deprecated — the attestation record is
the canonical artifact, not a `socialLegal` field). An attester EIP-712-signs
`Attestation{attester,subject,kind,contentHash,ref,timestamp}` under domain
`GhostAgent Attestations` on any supported chain; the server verifies the
signature (EOA + ERC-1271/6492 — the old declare route never verified), pins a
self-contained record to IPFS, stores it in worker KV
(`attestation:{contentHash}` + `attestations:{subject}` index), and can anchor
contentHash on-chain via a calldata self-send (no contract needed;
webhook-gated since it spends gas). `kind: 'authorship-declaration'` builds
the existing Victorian-law declaration text via `build-authorship`.
**UI (in-app):** `/attest` + `/attest/verify` — Privy sign-in incl. email/social
embedded wallets, QR verification links, printable certificate,
`file-attestation` kind (client-side keccak, file never uploaded) + verify-page
file re-check.
**UI (IPFS-native):** `apps/attest/` — zero-dependency static site (vite +
viem + qrcode, ~356 KB dist, `base: './'` so any gateway serves it). Injected
wallet only — no Privy, no third-party runtime deps; sign, verify and
**anchor from the user's own wallet** entirely client-side. Calls the CORS-open
`POST /api/attest` only for pinning + KV index (`?api=` override supported).
Pin `dist/` → `attest.ghostagent.xyz` can resolve the CID.

### 0.7 Where nftbackpack.ninja fits

The governance/action **interface**, never an extra owner in the chain: display
beacon vs authority vs treasury distinctly; detect circularity and source-owner
divergence; manage same-chain TBA→Safe relationships; produce/relay cross-chain
ownership proofs; rebind controllers after a sale; batch actions
(`approve + swap + stake`) through the correct account. It must not become a globally
permissioned hot wallet, and Delegate.xyz-style access delegation must never be
presented as asset authority.

## 1. Canonical Tokenbound V3 on Gnosis — DEPLOYED 2026-11-17

Deployed permissionlessly via the CREATE2 factory `0x4e59b44847b379578588920cA78FbF26c0B4956C`
(salt `0x6551…51`, deploy tx payloads from tokenbound/v3-deployer). **Byte-identical addresses
to Ethereum mainnet.** Deployer: `0x1c63C3d9d211641e15cd3aF46De76b4bc84CC382`.

| Contract | Address | Deploy tx |
|---|---|---|
| ERC-6551 Registry | `0x000000006551c19487814612e58FE06813775758` | (pre-existing, 571 B) |
| Authenticated Multicall | `0xcA1167915584462449EE5b4Ea51c37fE81eCDCCD` | `0x24d9d54d5565d9006f6c27e31ec8c0dabdb0be2a2aba71b9be1b5715616be3e1` |
| V3 Account Guardian | `0x2FE5ccb0d7Ea195FEb87987d3573F9fcCE2b5D57` | `0x1dfd1fb08110c51daf3a341c70e51606565b418270bef247d45237e7765fcff4` |
| V3 Implementation | `0x41C8f39463A868d3A88af00cd0fe7102F30E44eC` | `0xabd5fd6c5715abe57616f76597129fe2e68b9dd74369ae3b712d23934e1490d2` |
| V3 AccountProxy | `0x55266d75D1a14E4572138116aF39863Ed6596E7F` | `0x83e8bacc70b17cf759b9ec335889c2b6f74456bb8f56de64dd2350e26c87f8fb` |
| LayerZero V2 Executor | `0x0F220412Bf22E05EBcC5070D60fd7136A08aF22C` | `0x542c91e4d02d891333df4cc7b758bb4ef5b0e78d84a340015de6e0c9545e35ef` |

**Use `0x55266d75D1a14E4572138116aF39863Ed6596E7F` (AccountProxy) as the `implementation`
parameter to `registry.createAccount` — NOT the V3 impl and NOT either legacy address:**

- `0x55266d75d1A14894141022060384218151591515` — corrupted copy of the proxy address
  (in `script/RedeploySLDRegistrars.s.sol:22`), no code exists.
- `0x878E703A93b6e0aaD92f9907332c68fb09765697` — 359-byte stub, cannot execute or sign
  (in `app/utils/chains.ts` as fallback; still referenced by `gnosis-tba.ts`).

**After `createAccount`, call `initialize(0x41C8f39463A868d3A88af00cd0fe7102F30E44eC)` on the
TBA.** The AccountProxy has no immutable fallback — an uninitialized account delegates to
`address(0)` and *silently returns empty data* for every call (the exact failure mode that
hid the broken stubs). Pass the canonical impl directly; guardian's trusted-implementation
check only runs for non-default impls.

## 2. Verified working reference TBA

`0xa26e1d2cCB1B9F9A6EfC54B87B340B5D0C7b415b` — created via canonical registry for
`openclaw.gno #1` (`0xbD8285A8455CCEC4bE671D9eE3924Ab1264fcbbe`, salt 0, chainId 100).

- `token()` → `(100, 0xbD8285…, 1)` correct binding
- `owner()` → `0xf251…` resolves live NFT owner
- `isValidSignature` → `0x0` for non-owner sig (positive case needs NFT-owner key)
- createAccount tx `0x6e1a76c6…`, initialize tx `0x5ea58dad…`

notapaperclip.red verifies the same facts independently (safe-governance.ts now reads
owners/threshold from the Safe contract and classifies TBA health from bytecode).

## 3. Two paths by NFT home chain

### 3a. Gnosis-native `.gno` identity NFTs — direct TBA governance

`openclaw.gno`, `molt.gno`, `nftmail.gno` tokens live on Gnosis. A V3 TBA bound to the NFT
reads `owner()` on-chain — transfer the NFT, control moves with it. Flow:

1. `createAccount(V3_PROXY, salt=0, chainId=100, registrar, tokenId)`
2. `TBA.initialize(V3_IMPL)`
3. Add TBA as Safe owner (`addOwnerWithThreshold`, keep threshold)
4. Prove liveness: NFT owner calls `TBA.execute(safe, 0, addOwnerCalldata, 0)` — or the Safe
   validates an EIP-1271 sig from the TBA signed by the NFT owner
5. Only after (4) succeeds: remove `0xf251…` / ghostagent.eth signer

### 3b. Cross-chain BYO NFTs (Chonk@Base, POW/ENS@Ethereum) — SUPERSEDED by §0.3

**SUPERSEDED.** The "beacon's TBA governs the Safe" model below conflated identity and
authority; §0.3 separates them (beacon = metadata only; authority = same-chain TBA or a
real cross-chain governor module). Kept for the still-valid design notes on rebind
proofs, freeze-on-divergence, and ENS/ENSv2 namehash resolution.

A Gnosis contract can never read an Ethereum/Base NFT owner. So "pair your NFT" means:
the source NFT is verified once, then a **Gnosis-side beacon NFT** represents it. The
open problem the governor module solves is keeping Safe control in sync when the source
NFT moves.

Design (proposed — needs review before Solidity):

- **Beacon = existing `.nftmail.gno` identity NFT** minted at pair time
  (`{type}.{tokenId}.nftmail.gno` or the ENS-label mint). One stable token per agent —
  do NOT burn/remint on source-NFT transfer; agent identity, email, Safe address,
  reputation and HOPR earnings must survive an NFT sale.
- **Governor module on the Safe** holds `controller[beaconId]` (an address with authority
  to act for the beacon) and a `frozen[beaconId]` flag.
- **rebind(proof)** sets `controller[beaconId] = newHolder` and clears `frozen` atomically.
  Proof phase A: EIP-712 attestation by our server after checking `ownerOf` on the source
  chain (trust-minimized, label it as such). Phase B: storage proof via Hashi — removes
  the trust assumption entirely (strong GIP talking point: Gnosis cross-chain infra
  verifying Ethereum NFT ownership).
- **freeze()** — anyone (watcher cron) can freeze a beacon when the source owner diverges
  from `controller`; prevents the seller draining the Safe between sale and buyer rebind.
- **ENS names** are keyed by namehash, not by ERC-721/1155 token — wrapping, unwrapping
  and ENSv2 migration leave the beacon stable. Ownership resolution uses the
  registry→NameWrapper hop now live in `delegate-verify.ts` (byo-molt) and
  `ensCheck.tsx`/`check-ens` (nftmail.box), plus the **ENSv2 ETHRegistry**
  (`0xf60aba43e1f7f3dab1186ff03b561401c9df85e2`, live on mainnet since Oct 27 2026).
  **ENSv2 token IDs are mutable** — regenerated on re-registration/role changes — so
  a TBA or KV record must never bind `(registry, tokenId)` for an ENSv2 name; use
  `getOwner(labelhash)` (`0xc41a360a`) for verification and store the label as the
  stable identity.
- **Safe removal of an owner only happens after the replacement is proven** — a TBA or
  controller that cannot sign brick-walls the Safe. (The 359-byte stub proves why.)

### 3c. Shipped: `.gno` key NFT → canonical TBA → Safe owner (2026-11-17)

The module governor in 3b is deferred. What shipped instead is simpler and was verified
end-to-end on a Gnosis fork (`scripts/verify-key-governance.cjs`, 10 assertions) and on
production (hopr1 recovery below):

- The BYO source NFT is a **pairing identity** — verified once at molt time against the
  exact `(contract, tokenId)` the client resolved (incl. ENSv2's registry). It does not
  govern on-chain; selling it does not move the agent. The UI now says this plainly.
- The agent's key is a **`.gno` key NFT minted to the verified owner's wallet** — held
  OUTSIDE the Safe it controls (a key held inside its own Safe is circular ownership and
  is now detected + flagged by the oracle).
- The key NFT's **canonical V3 TBA** (AccountProxy + `initialize(V3_IMPL)`, slot verified)
  is added as a Safe owner **alongside the key holder as recovery signer** (threshold 1).
- Execution is proven by simulating `TBA.execute → Safe.execTransaction` with the
  prevalidated contract signature (`r = TBA, v = 1`) — valid only when the TBA itself
  calls the Safe, so an EOA cannot forge it (asserted on the fork).
- The recovery signer is removed **through the TBA only**, after a real executed tx —
  not on provisioning. Status reports `governance: 'shared-recovery'` until then.
- Provisioning is idempotent: `findRecentKeyMint` reuses a label only while
  `ownerOf(tokenId)` still equals the requester; Safe CREATE2 prediction + owner-set
  verification make every step safe to retry with the same payment.
- **Cross-chain sync** (source NFT sold → key should follow) is still the open problem
  from 3b — `sourceNftTransferSync: false` is reported in the API response. The
  freeze/rebind governor module remains the design for that; do not pretend otherwise.

## 4. Retrofit program (dry-run first)

Population: 14 agents from `/api/agents` panel minus 4 picoclaw.gno + 4 fakenormie = the
14 listed in the audit. 11 distinct existing Safes (eyemine+ghostagent share `0xb7e4…`),
2 agents have no Safe (chonk676, super.normie → pair-your-NFT flow, no retrofit).
Note: the legacy collection/pair-your-NFT flow is quarantined (§0.2); any replacement
must satisfy the §0.4 gates.

Order:
1. `chonk.588`-class single-agent Safes first (1-of-1, ghostagent.eth only)
2. victor — its TBA `0x56e7…` is already deployed but bound to the typo impl;
   needs a *new* TBA via the canonical proxy (old one is bound permanently to the bad impl)
3. `0xb7e4…` LAST — 7 modules, owns the HOPR Safe `0xcecff18a…` (which itself is being
   governed correctly via module `0x2b8c504d…` — untouched by this program)

Per-Safe sequence (each step independently verified on-chain + notapaperclip):
`createAccount → initialize → addOwner(TBA) → test exec via TBA → removeOwner(0xf251)`

## 5. Copy corrections (before any of this ships publicly)

- "Your NFT governs your agent" → currently: login-gated, not chain-governed.
  Accurate phrasing: "your NFT is your login; transfer-follows-NFT governance is rolling out"
- notapaperclip.red now says this correctly per-agent (governedBy verdict).

## 6. Production recovery — hopr1 (executed 2026-11-17)

First molt (old pipeline) bricked the Safe: `hopr1.agent.gno` #12 locked inside
`0xEEe8AC0c7db48476bDA0529140b3cf496d21647c` whose sole owner was the 359-byte stub TBA
`0x2598FAC1a5eAb3573d263F96A40117748698C732` — unrecoverable, no modules. Recovery used the
new pipeline with a fresh key name (the old label's NFT can never move):

| Component | Value | Tx |
|---|---|---|
| Key NFT | `hopr1.vault.gno` #2 → `0xf251…` (vault registrar `0xc6b1…`) | `0x7058ec39…` |
| Canonical TBA | `0x1D3a56EC96Ccc6CE6bbF59a6BBdEc2e6b6Bb7D64` | deploy `0x6c0c8c58…`, init `0xdfa736cc…` |
| Safe | `0x4ba1Dc282fbc1bea6Ee79fE485B01521BC23Da9C` — owners `[TBA, 0xf251…]` threshold 1 | — |
| Resolver | `setSafe(hopr1.vault.gno → Safe)` on `0xc97c7166…` | `0xf111dce8…` |

Verified on-chain after execution: `tba.token() = (100, 0xc6b1…, 2)`, `tba.owner() = 0xf251…`,
Safe owners correct, execution simulation passed. notapaperclip oracle independently reports
`governedBy: 'shared'` + `executionCheck: 'passed'` (was `tba-broken` + `cannot-sign` on the
old Safe). ERC-8004 agentId 4187 remains with treasury (same as all agents).

Recovery-signer removal is pending a signed tx from `0xf251…` through the TBA — after which
`governedBy` flips to `nft`. The bricked Safe + `hopr1.agent.gno` #12 stay on-chain forever;
the `tba:hopr1` KV record carries `supersedes` provenance.

## Open questions for review

1. Guardian's `tokenboundSafe` owner (`0x781b6A527482828bB04F33563797d4b696ddF328`) controls
   trusted-implementation upgrades for all V3 accounts — fine for us, just know the trust edge.
2. Beacon governor: does `rebind` need a timelock/dispute window, or is
   freeze-on-divergence + rebind sufficient?
3. ~~Owner vs module~~ — resolved by implementation: the key TBA is a Safe **owner** via the
   prevalidated signature path (proven on fork + production); the recovery EOA is a second
   owner until the holder removes it through the TBA. The governor *module* remains the
   design for cross-chain sync only, not for Safe ownership.
4. Should source-NFT transfer sync (3b) ever move the `.gno` key NFT automatically, or only
   flag divergence + freeze? Current stance: flag only — auto-moving the key would let a
   source-chain sale seize the agent.
