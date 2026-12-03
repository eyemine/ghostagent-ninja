/// POST /api/treasury/provision
///
/// Provision a per-chain agent treasury Safe. Governance models per
/// docs/TBA_GOVERNOR_SPEC.md §0.3/§0.5:
///   A — same-chain NFT → canonical V3 TBA → Safe (+ recovery controller)
///   B — cross-chain governor module — NOT deployed, rejected
///   C — bounded delegated spend Safe — verified controller, module-capped,
///       provisioner removes itself after wiring
///
/// The A/B/C choice is per-treasury and lazy: call this when a spend need
/// appears on a chain, not at agent creation. Gated by webhook secret —
/// callers are the x402 orchestrator and admin tooling, which are expected to
/// have freshly verified controller authority before calling (enforced
/// on-chain for model A and for model C when `authority` is supplied).

import { NextRequest, NextResponse } from 'next/server';
import {
  provisionTreasury,
  type TreasuryModel,
  type TreasuryPurpose,
} from '../../../services/provision-treasury';

export const dynamic = 'force-dynamic';

const VALID_MODELS = new Set(['A', 'B', 'C']);
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

export async function POST(req: NextRequest) {
  try {
    const body = await req.json() as {
      agent?: string;
      chainId?: number;
      model?: string;
      controller?: string;
      purpose?: string;
      authority?: { tokenContract?: string; tokenId?: string; sourceChainId?: number };
      delegate?: string;
      modules?: string[];
      webhookSecret?: string;
    };

    const secret = body.webhookSecret ?? req.headers.get('x-webhook-secret') ?? '';
    if (!process.env.WEBHOOK_SECRET || secret !== process.env.WEBHOOK_SECRET) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const treasuryKey = process.env.TREASURY_PRIVATE_KEY || process.env.PRIVATE_KEY;
    if (!treasuryKey) {
      return NextResponse.json({ error: 'Treasury key not configured' }, { status: 500 });
    }

    if (!body.agent || typeof body.agent !== 'string') {
      return NextResponse.json({ error: 'Missing agent' }, { status: 400 });
    }
    if (!body.chainId || ![100, 8453, 1].includes(body.chainId)) {
      return NextResponse.json({ error: 'chainId must be one of 100 (Gnosis), 8453 (Base), 1 (Ethereum)' }, { status: 400 });
    }
    if (!body.model || !VALID_MODELS.has(body.model)) {
      return NextResponse.json({ error: 'model must be A, B or C' }, { status: 400 });
    }
    if (!body.controller || !ADDRESS_RE.test(body.controller)) {
      return NextResponse.json({ error: 'Missing or invalid controller address' }, { status: 400 });
    }
    if (body.delegate && !ADDRESS_RE.test(body.delegate)) {
      return NextResponse.json({ error: 'Invalid delegate address' }, { status: 400 });
    }
    if (body.authority && (body.authority.tokenContract || body.authority.tokenId) &&
        (!body.authority.tokenContract || !body.authority.tokenId)) {
      return NextResponse.json({ error: 'authority requires both tokenContract and tokenId' }, { status: 400 });
    }
    if (body.authority?.tokenContract && !ADDRESS_RE.test(body.authority.tokenContract)) {
      return NextResponse.json({ error: 'Invalid authority.tokenContract' }, { status: 400 });
    }
    const modules = (body.modules ?? []).filter((m): m is string => ADDRESS_RE.test(m ?? ''));

    const result = await provisionTreasury({
      agent: body.agent,
      chainId: body.chainId,
      model: body.model as TreasuryModel,
      controller: body.controller as `0x${string}`,
      purpose: body.purpose as TreasuryPurpose | undefined,
      authority: body.authority?.tokenContract && body.authority.tokenId
        ? {
            tokenContract: body.authority.tokenContract as `0x${string}`,
            tokenId: body.authority.tokenId,
            sourceChainId: body.authority.sourceChainId,
          }
        : undefined,
      delegate: body.delegate as `0x${string}` | undefined,
      modules: modules as `0x${string}`[],
      treasuryPrivateKey: treasuryKey,
      webhookSecret: secret,
    });

    if (result.status === 'error') {
      const status = result.step === 'model' || result.step === 'authority' ? 400 : 500;
      return NextResponse.json(result, { status });
    }
    return NextResponse.json(result);
  } catch (err: unknown) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Internal error' },
      { status: 500 },
    );
  }
}
