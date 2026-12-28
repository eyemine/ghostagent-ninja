# GhostAgent Ninja — Agent Instructions

AI coding agents (Cascade, Codex, Copilot, etc.) working in this repo should follow these instructions.

## Project Overview

**ghostagent.ninja** is a Next.js 14 app + Cloudflare Worker + Solidity contracts implementing the ERC-8004 trustless agent protocol on Gnosis Chain and Base.

- **Framework:** Next.js 14 (App Router), TypeScript, TailwindCSS
- **Smart contracts:** Foundry (Solidity), deployed on Gnosis mainnet + Base
- **Worker:** Bun worker on the Hetzner box (SQLite KV for agent profiles, beacons, handshakes)
- **IPFS:** Lighthouse.storage for genome metadata, agent cards, attestations
- **Auth:** Privy (wallet connect), Gnosis Safe (multi-sig treasury)
- **Deploy:** Netlify (main app), Hetzner systemd `nftmail-bun-worker.service` (worker)

## Architecture

```
app/
  api/           — Next.js API routes (agent-card, handshake, beacon, erc8004/*)
  services/      — Business logic (erc8004-registration, beacon-metadata, molt-path-tracker)
  dashboard/     — Owner UI (agent profile editor, handshake manager)
  agent/[name]/  — Public agent profile pages
workers/
  nftmail-email-worker/  — Cloudflare Worker: KV store, listAgents, setBeacon, setAgentProfile
src/             — Solidity contracts (GhostRegistry, BrainModule, ERC6551Account)
script/          — Foundry deploy scripts
```

## Key Agents

| Agent | SLD | Gnosis agentId | Safe |
|---|---|---|---|
| ghostagent | molt.gno | 3199 | 0xb7e493e3d226f8fE722CC9916fF164B793af13F4 |
| eyemine | nftmail.gno | 3205 | 0xb7e493e3d226f8fE722CC9916fF164B793af13F4 |
| victor | openclaw.gno | 3206 | 0x316aC7032d1a2b00faAB8A72185f5Ef8b4c75E70 |

## Key Contracts (Gnosis mainnet, chain 100)

- **Identity Registry (ERC-8004):** `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432`
- **GhostRegistry v2 (BYO governor mapping):** `0x194f200b2C624e27a14865292d1C50cF46211565`
- **GhostRegistry v1 (old):** `0x73f2f2ef73dc512cac0f5b0372f1d58a84ed13e6`
- **molt.gno Registrar:** `0x4b54213c1e5826497ff39ba8c87a7b75d2bc3c50`
- **openclaw.gno Registrar:** `0xbD8285A8455CCEC4bE671D9eE3924Ab1264fcbbe`
- **HumanInTheLoopModule:** `0x012A0571d0DFd7eF85d0706875FEc39555e99A96`
- **DailyBudgetModule:** `0xdd80e384cAc42b4e17e0edf0609573E4A16C6d4e`
- **ERC-6551 Registry (canonical):** `0x000000006551c19487814612e58FE06813775758`
- **Tokenbound V3 AccountProxy:** `0x55266d75D1a14E4572138116aF39863Ed6596E7F` — use THIS as `implementation` in `createAccount`
- **Tokenbound V3 Impl:** `0x41C8f39463A868d3A88af00cd0fe7102F30E44eC` — pass to `initialize()` after `createAccount`
- **V3 Guardian / Multicall / LZ Exec:** `0x2FE5ccb0d7Ea195FEb87987d3573F9fcCE2b5D57` / `0xcA1167915584462449EE5b4Ea51c37fE81eCDCCD` / `0x0F220412Bf22E05EBcC5070D60fd7136A08aF22C`
- Deployed 2026-11-17 at mainnet-identical addresses — see `docs/TBA_GOVERNOR_SPEC.md`.
- Deprecated impls (do NOT use): `0x55266d75d1A14894141022060384218151591515` (typo, no code), `0x878E703A93b6e0aaD92f9907332c68fb09765697` (359B stub, cannot sign/execute)

## Worker (Bun on Hetzner)

Live code is `/opt/ghostagent/bun-worker/index.ts` on `46.225.158.75` — NOT its `src/` folder, and it has drifted from
`workers/nftmail-email-worker/src/index.ts`, so port changes by hand and `systemctl restart nftmail-bun-worker`.
The old Cloudflare deployment is pending retirement; its KV is stale.

URL: `https://worker.nftmail.box`

Key actions (POST with JSON body):
- `listAgents` — list agents by safeAddress
- `getAgentProfile` / `setAgentProfile` — off-chain ERC-8004 metadata
- `getAgentIdentity` — full identity including on-chain registrations
- `setBeacon` / `getBeacon` — IPFS beacon CID storage
- `setTld` / `setErc8004AgentId` — KV updates

KV key patterns: `erc8004:gnosis:{name}`, `tld:{name}`, `profile:{name}`, `beacon:{name}`

## Coding Rules

1. **TypeScript strict** — no `any` unless casting through `unknown` first
2. **Non-fatal Lighthouse pins** — always wrap Lighthouse API calls in try/catch, return `null` on failure, never throw. User actions must succeed even if IPFS is unavailable.
3. **No hardcoded agent lists** — use `listAgents` worker action keyed by wallet address
4. **Cache-Control: no-store** on all agent-card API routes — Netlify edge caching must not vary by stale query params
5. **SLD-keyed data** — agent capabilities and MCP servers are defined per SLD (`molt`, `nftmail`, `openclaw`, `picoclaw`, `vault`, `agent`) in `app/services/erc8004-registration.ts`
6. **Commit style** — `feat:`, `fix:`, `chore:` prefixes. Push to `main` (auto-deploys to Netlify)

## Environment Variables

See `env.example` for all required vars. Key ones:
- `LIGHTHOUSE_API_KEY` — Lighthouse.storage upload key
- `WEBHOOK_SECRET` — worker **admin** secret (see "Worker secrets" below)
- `NEXT_PUBLIC_WORKER_URL` — Cloudflare worker URL
- `NEXT_PUBLIC_PRIVY_APP_ID` — Privy auth app ID

## Worker secrets — two DIFFERENT values, do not conflate

| Secret | What it gates | Sent as |
|---|---|---|
| `WORKER_SECRET` | Every non-public request to the worker (`router.ts` step 5) | `X-Worker-Secret` header |
| `WEBHOOK_SECRET` | Admin-only actions / admin bypass (`index.ts`, e.g. backfills, 0G archive) | body `secret` or `X-Webhook-Secret` |

Many app routes use `process.env.WORKER_SECRET || process.env.WEBHOOK_SECRET` — the fallback only works if
`WORKER_SECRET` is unset; never set them to the same value to "fix" an auth error.

Where each lives (rotate ALL of a secret's locations together; there is no dual-accept window):
- Cloudflare worker `nftmail-email-worker`: both (`wrangler secret put`, from `workers/nftmail-email-worker/`)
- Hetzner bun worker `nftmail-bun-worker.service`: both, in `/opt/ghostagent/bun-worker/.env` (`systemctl restart`)
- Hetzner `/opt/nftfax/.env`, `/opt/nftmail/.env` (+ `.env.production`): both (`docker compose up -d --force-recreate --no-build`)
- Netlify `ghostagent-ninja`, `nftmailbox`: both + `NFTMAIL_WEBHOOK_SECRET`; Netlify `nftmial-0g`: `WEBHOOK_SECRET` only (redeploy after change)
- Local: `ghostagent_ninja/.env`, `.env.local`, `nftfax/.env.local`, `nftmailbox-netlify/.env.production`

Verify a rotation: POST `{"action":"listAgents",...}` to the worker — new secret → 200, old/none → 401;
then check app logs for 401s. `WORKER_SECRET` + `WEBHOOK_SECRET` last rotated 2026-12-28 (all locations above verified; dead Netlify sites `nftmial-0g`/`euphonious-fairy-7bd295` refused env API updates — retire them rather than rotate).

## Current Pending Work

See `CODE_HEALTH.md` for known issues and tech debt.

High-priority tasks:
- Molt `ghostagent.molt.gno → vault.gno`
- ~~Add victor TBA `0x56e71aa4bddfdfae7805de8f0a1f68c34748efbb` as signer on victor Safe~~ — that TBA is bound to the typo impl (no code); create a NEW TBA via canonical `0x55266d75D1a1…` proxy + `initialize(0x41C8f394…)` instead (see `docs/TBA_GOVERNOR_SPEC.md`)
- Auth guard on `setAgentProfile` worker action (verify Safe ownership)
- Swarm demo data for Swarm Verifier

## Box monitor

`scripts/ops/nftfax-watch.py` runs every 10 min from root's crontab (installed at `/opt/ops/`, log
`/var/log/nftfax-watch.log`): flags either indexer more than ~30 min behind head, and records any on-chain mint the
browser failed to report. Set `HEALTHCHECK_URL` in `/opt/ops/watch.env` to get alerted.

## Self-hosted ghostagent indexer (Hetzner box, added 2026-12-03)

The protocol indexer (Gnosis chain: ERC-8004 registry, GhostRegistry v2, SLD registrars,
ERC-8048 MetadataRegistry) is self-hosted on `46.225.158.75` alongside the nftfax one:

- Source: `/opt/ghostagent-indexer` on the box (copy of `indexer/` in this repo — rsync after changes, then `docker restart ghostagent-envio-indexer`)
- **Live since 2026-12-28: envio 3.21.0 on both indexers.** Live containers are the former staging ones: `nftfax-envio-v321-staging` + `nftfax-hasura-staging` (127.0.0.1:8090, schema `nftfax_next`, source `/opt/nftfax-indexer-v321`) and `ghostagent-envio-v321-staging` + `ghostagent-hasura-staging` (127.0.0.1:8091, schema `ghostagent_next`, source `/opt/ghostagent-indexer-v321`). Old 3.9.0/3.0.2 containers (`envio-indexer`, `ghostagent-envio-indexer`, `envio-hasura`, `ghostagent-envio-hasura`, schemas `public`/`ghostagent`) are kept stopped-but-intact for ~1 week of rollback — rollback = repoint `ENVIO_GRAPHQL_URL` back to `envio-hasura:8080` and nginx ghostindex back to `8082`.
- Data in shared `envio-postgres`. Started with plain `npx envio start` — **never `-r`**: that flag wipes and resyncs from scratch on every container restart
- Public endpoints: nftfax indexer is reached by the app container via `ENVIO_GRAPHQL_URL=http://nftfax-hasura-staging:8080/v1/graphql` (staging hasura is attached to `nftfax_default` docker network); ghostagent indexer via `https://nftfax.app/ghostindex/v1/graphql` (nginx → 127.0.0.1:8091)
- **No HyperSync token needed (since 2026-12-26):** both indexers read plain RPC now (`rpc:` with `for: sync`/`fallback`/`realtime` in config.yaml). Free HyperSync tokens expire 14 days after creation and each org only gets 5 lifetime — do NOT go back to HyperSync without a paid plan. Endpoints: Gnosis `rpc.gnosischain.com` (+ `gnosis-rpc.publicnode.com` fallback), Base `base.gateway.tenderly.co` for `sync` (only free endpoint serving archive `eth_getLogs` over 10k-block ranges — publicnode is recent-blocks-only, drpc free caps ranges at 100 blocks) + `base-rpc.publicnode.com` for fallback/realtime. `mainnet.base.org` rate-limits `eth_getLogs` hard — don't use it as a source.
- **Required env vars when (re)creating containers** (dropping them breaks resume in confusing ways): ghostagent needs `ENVIO_PG_SCHEMA` (`ghostagent_next` on the v321 dir) and `ENVIO_INDEXER_PORT=9899` (nftfax holds 9898 on host networking). No `ENVIO_API_TOKEN`.
- Recreate commands (bind mounts pick up config edits on `docker restart`; env changes need recreate):
  - `docker run -d --name ghostagent-envio-v321-staging --network host --restart unless-stopped --env-file /root/.envio-secrets/indexer-ghostagent.env -e ENVIO_PG_SCHEMA=ghostagent_next -e ENVIO_INDEXER_PORT=9899 -v /opt/ghostagent-indexer-v321:/app -w /app node:22-bookworm bash -c "npx envio start"`
  - `docker run -d --name nftfax-envio-v321-staging --network host --restart unless-stopped --env-file /root/.envio-secrets/indexer-nftfax.env -e ENVIO_PG_SCHEMA=nftfax_next -v /opt/nftfax-indexer-v321:/app -w /app node:22-bookworm bash -c "npx envio start"`
- **Credentials (rotated 2026-12-27):** Postgres and Hasura secrets live only in `/root/.envio-secrets/*.env` (root, 0600). Always use `--env-file`, never envio's default password. Postgres (5433) and all Hasura ports (8080/8082/8090/8091) must stay published on `127.0.0.1` only. Pre-rotation DB backup at `/root/.envio-secrets/backup-20261227-233213.sql.gz`
- The hosted envio.dev deployment (`eyemine/ghostagent-indexer`) is redundant now — safe to let expire
- **Fixed 2026-12-28:** the IdentityRegistry event was `AgentRegistered(...)` but the contract emits `Registered(uint256 indexed agentId, string agentURI, address indexed owner)` — live had 0 ERC-8004 registrations, v321 has ~4,255. `GhostAgent`/`ByoAgent` tables are legitimately empty (GhostRegistry v2 unused).
