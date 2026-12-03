# CDR SDK Spike — Findings

> **⚠ HISTORICAL — superseded by `GHOST_IP_SPEC.md`.** Story deprecated CDR when migrating $IP → $DATA on SUI. The replacement stack (GhostIP + GhostSplits + Lit) is documented there.


**Date:** May 26, 2026
**SDK version:** `@piplabs/cdr-sdk@0.2.1`
**Network:** Story Aeneid testnet
**Sandbox:** `/Users/richieogorman/CascadeProjects/cdr-spike/`

## Spike 01 — Query DKG State (✅ PASS)

Read-only spike: no wallet, no WASM init, no gas. Confirms the SDK + network plumbing.

### Setup

```bash
cd /Users/richieogorman/CascadeProjects/cdr-spike
npm install
npm run spike:dkg
```

### Outcome

```
RPC: https://aeneid.storyrpc.io
CDR API: http://172.192.41.96:1317

→ getOperationalThreshold
  threshold = 500n
→ getGlobalPubKey
  globalPubKey = 0x04 + 33 bytes (uncompressed secp256k1)
→ Fees
  allocate = 30000000000000000  (0.03 IP)
  write    = 30000000000000000  (0.03 IP)
  read     = 30000000000000000  (0.03 IP)

✅ DKG state reachable. SDK + network confirmed.
```

### Findings

- **SDK installs cleanly** in Node 25.1 + npm 11.6 (no pnpm required despite the README).
  Three packages land: `@piplabs/cdr-sdk`, `@piplabs/cdr-crypto`, `@piplabs/cdr-contracts`.
- **Aeneid public RPC works** at `https://aeneid.storyrpc.io` without auth.
- **CDR API REST endpoint** is plain HTTP on validator-5 (`http://172.192.41.96:1317`).
  This **will be a problem in production**:
  - Mixed-content (HTTP from HTTPS Next.js page) blocked in browsers
  - Cloudflare Workers refuse plain-HTTP fetches in some envs
  - Mitigations: (a) wait for TLS subdomain on `aeneid.storyrpc.io`, (b) proxy through
    a Next.js API route, (c) use Story-API on mainnet via `https://api.story.foundation`.
- **Per-vault cost on Aeneid:** ~**0.09 IP** for one full round trip
  (allocate 0.03 + write 0.03 + first read 0.03). Subsequent reads: 0.03 IP each.
  Mainnet fees TBD — likely higher.
- **DKG threshold:** 500 (units unclear — likely 500 basis points = 50% of validator set).
  Confirm before relying on UX timing.

### Risks unblocked

- ✅ The SDK is real and ships working artifacts
- ✅ Network is live
- ✅ Free-tier read-only diagnostics work — we can wire a CDR health-check API route
  into `/api/health` immediately

### Risks still open

- ❌ Mixed-content from HTTPS Next.js to plain-HTTP CDR API (needs proxy)
- ❌ Full encryption round-trip not yet validated (Spike 02)
- ❌ Storage provider behavior on large files not validated (Spike 03)
- ❌ WASM module load in Cloudflare Workers context not validated

## Spike 02 — Upload + Access (✅ PASS)

### Outcome

Full CDR round-trip working on Aeneid testnet:
- `allocate` → vault UUID 3416, tx `0x1e6952b8d427...`
- `write`    → tx `0x578dceb97122...`
- `accessCDR` → tx `0x0d980eb3b872...`, plaintext recovered intact

### Key Discovery

The correct API pattern (from [jacob-tucker/cdr-skill](https://github.com/jacob-tucker/cdr-skill)) is **NOT** the high-level `uploadCDR` wrapper, but the lower-level `allocate` + `encryptDataKey` + `write` flow:

```typescript
// 1. Encode write condition data: just the owner address ABI-encoded
const writeConditionData = encodeAbiParameters([{ type: 'address' }], [owner]);

// 2. Allocate vault
const { uuid } = await client.uploader.allocate({
  updatable: false,
  writeConditionAddr: '0x4C9bFC96d7092b590D497A191826C3dA2277c34B', // OwnerWriteCondition
  writeConditionData,                                                // ← was the missing piece
  readConditionAddr: owner,                                          // EOA, not contract
  readConditionData: '0x',
  skipConditionValidation: true,                                     // EOAs don't implement condition iface
});

// 3. Encrypt locally with UUID-derived label
const label = uuidToLabel(uuid);
const ciphertext = await client.uploader.encryptDataKey({ dataKey, globalPubKey, label });

// 4. Write on-chain
await client.uploader.write({ uuid, accessAuxData: '0x', encryptedData: toHex(ciphertext.raw) });

// 5. Read back — SDK handles partial decryption collection automatically
const { dataKey } = await client.consumer.accessCDR({ uuid, accessAuxData: '0x', timeoutMs: 120_000 });
```

### Why uploadCDR Failed

Earlier failures were caused by:
1. **Missing `writeConditionData`** — `OwnerWriteCondition` requires the owner address ABI-encoded, not `'0x'`
2. **Wrong `readConditionAddr`** — was passing the sample read condition contract; should be the EOA itself
3. The CDR precompile treats an EOA condition as "only this exact address can perform the action" — no contract needed

The CDR contract's `maxEncryptedDataSize=1024` is **not** a blocker. Verified ciphertext size: 220 bytes for the test payload.

### Risks unblocked
- ✅ Full TDH2 round-trip works
- ✅ `OwnerWriteCondition` (`0x4C9bFC96...`) is reusable for any wallet — gates by `writeConditionData`
- ✅ EOA-as-read-condition pattern works without deploying custom contracts
- ✅ `accessCDR` is high-level — collects partials and combines automatically (no manual threshold/pubkey wiring)

### Risks still open
- ❌ Mixed-content from HTTPS Next.js to plain-HTTP CDR API (needs proxy)
- ❌ Storage provider behavior on large files not validated (Spike 03)
- ❌ WASM module load in Cloudflare Workers context not validated
- ❌ License-gated read condition (for non-owner consumers) not yet tested — see jacob-tucker `03-license-gated.ts`

## Spike 03 — File via Storacha (SCAFFOLDED, NOT RUN)

Pending Spike 02 success + Storacha account credentials. The scaffold is in
`cdr-spike/src/03-file-roundtrip.ts` with TODO markers for the storage provider wiring.

## Next steps

1. **Run Spike 02** once you have a funded test wallet
2. **Wire `getDkgState`** in `app/services/cdr-vault.ts` (1-line stub-replacement once SDK is installed in ghostagent_ninja)
3. **Add `/api/cdr/health` route** exposing the DKG state — useful as a public proof we're live on CDR
4. **Draft `CreationIPCondition.sol`** — the read condition that gates by Story license OR Chonk NFT ownership

## Reference

| Field | Value |
|---|---|
| Aeneid chain ID | 1315 |
| RPC | `https://aeneid.storyrpc.io` |
| CDR API | `http://172.192.41.96:1317` |
| DKG contract | `0xcccccc0000000000000000000000000000000004` |
| CDR contract | `0xcccccc0000000000000000000000000000000005` |
| Sample write condition | `0x4C9bFC96d7092b590D497A191826C3dA2277c34B` |
| Sample read condition | `0xC0640AD4CF2CaA9914C8e5C44234359a9102f7a3` |
| Operational threshold | 500 (basis points?) |
| Allocate fee | 0.03 IP |
| Write fee | 0.03 IP |
| Read fee | 0.03 IP |
