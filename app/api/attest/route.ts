/// /api/attest — standalone multi-chain attestation tool
///
/// POST { action: 'build',  attester, subject, kind, content, ref?, chainId? }
///   → { document, typedData } — client signs typedData via signTypedData.
///
/// POST { action: 'submit', document, signature, anchor? }
///   → verify signature (EOA + ERC-1271/6492) → pin to IPFS (non-fatal)
///   → optional on-chain anchor (webhook-secret gated, pays relayer gas)
///   → KV record → AttestationRecord.
///
/// POST { action: 'build-authorship', authorWallet, safeAddress, agentName,
///        domain, agentTokenId, abn?, chainId? }
///   → authorship-declaration convenience: builds the Victorian-law
///     declaration text via authorship-declaration.ts, returns document+typedData.
///
/// GET /api/attest?hash=0x… — fetch record, re-verify signature + anchor.

import { NextRequest, NextResponse } from 'next/server';
import {
  buildAttestation,
  buildTypedData,
  verifyAttestationSignature,
  pinAttestation,
  anchorAttestation,
  verifyAnchor,
  recordAttestation,
  fetchAttestation,
  listAttestations,
  type AttestationDocument,
  type AttestationRecord,
} from '../../services/attestation';
import {
  buildDeclarationDocument,
  type AuthorshipDeclarationParams,
} from '../../services/authorship-declaration';
import {
  buildFromTemplate,
  listTemplates,
} from '../../services/attestation-templates';

export const dynamic = 'force-dynamic';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Webhook-Secret',
};

function json(body: unknown, init?: ResponseInit) {
  const res = NextResponse.json(body, init);
  for (const [k, v] of Object.entries(CORS_HEADERS)) res.headers.set(k, v);
  return res;
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}


const SUPPORTED_CHAINS = new Set([100, 8453, 1]);
const HASH_RE = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

function authorized(req: NextRequest, secret?: string): boolean {
  const s = secret ?? req.headers.get('x-webhook-secret') ?? '';
  return !!process.env.WEBHOOK_SECRET && s === process.env.WEBHOOK_SECRET;
}

export async function GET(req: NextRequest) {
  if (req.nextUrl.searchParams.has('templates')) {
    return json({ templates: listTemplates() });
  }
  // subject-indexed listing — public provenance read
  const subject = req.nextUrl.searchParams.get('subject');
  if (subject) {
    const records = await listAttestations(subject);
    return json({ subject: subject.toLowerCase(), count: records.length, records });
  }
  const hash = req.nextUrl.searchParams.get('hash') ?? '';
  if (!HASH_RE.test(hash)) {
    return json({ error: 'Missing or invalid ?hash= (bytes32)' }, { status: 400 });
  }
  const record = await fetchAttestation(hash);
  if (!record) {
    return json({ error: 'No attestation for this hash' }, { status: 404 });
  }
  const sig = await verifyAttestationSignature(record.document, record.signature as `0x${string}`);
  const anchorOk = record.anchorTx
    ? await verifyAnchor(record.document.chainId, record.anchorTx as `0x${string}`, hash)
    : null;
  return json({
    record,
    signatureCurrentlyValid: sig.verified,
    signatureError: sig.error,
    anchorVerified: anchorOk,
  });
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json() as Record<string, unknown>;
    const action = body.action as string | undefined;

    // ── build-authorship: wrap the existing declaration builder ──
    if (action === 'build-authorship') {
      const p = body as unknown as AuthorshipDeclarationParams & { chainId?: number };
      if (!p.authorWallet || !ADDRESS_RE.test(p.authorWallet) ||
          !p.safeAddress || !ADDRESS_RE.test(p.safeAddress) ||
          !p.agentName || !p.domain || p.agentTokenId === undefined) {
        return json(
          { error: 'Missing authorWallet, safeAddress, agentName, domain or agentTokenId' },
          { status: 400 },
        );
      }
      const chainId = p.chainId ?? 100;
      if (!SUPPORTED_CHAINS.has(chainId)) {
        return json({ error: 'Unsupported chainId' }, { status: 400 });
      }
      const decl = await buildDeclarationDocument({
        authorWallet: p.authorWallet,
        safeAddress: p.safeAddress,
        agentName: p.agentName,
        domain: p.domain,
        agentTokenId: p.agentTokenId,
        abn: p.abn,
      });
      const document = buildAttestation({
        attester: p.authorWallet,
        subject: `${p.agentName}.${p.domain}`,
        kind: 'authorship-declaration',
        ref: `nft:100:agentTokenId:${p.agentTokenId}`,
        chainId,
        timestamp: decl.timestamp,
        content: {
          declarationText: decl.text,
          declarationTextHash: decl.textHash,
          declarationVersion: decl.version,
          params: decl.params,
        },
      });
      return json({ document, typedData: buildTypedData(document) });
    }

    // ── build-template: registry template → document + typed data ──
    if (action === 'build-template') {
      const { templateId, attester, chainId, values } = body as {
        templateId?: string; attester?: string; chainId?: number;
        values?: Record<string, string>;
      };
      if (!templateId || !attester || !ADDRESS_RE.test(attester)) {
        return json({ error: 'Missing templateId or attester (address)' }, { status: 400 });
      }
      const cid = chainId ?? 100;
      if (!SUPPORTED_CHAINS.has(cid)) {
        return json({ error: 'Unsupported chainId' }, { status: 400 });
      }
      const built = buildFromTemplate({
        templateId, attester, chainId: cid, values: values ?? {},
      });
      if ('error' in built) {
        return json({ error: built.error }, { status: 400 });
      }
      return json({ document: built.document, typedData: buildTypedData(built.document) });
    }

    // ── build: generic typed data for client signing ──
    if (action === 'build') {
      const { attester, subject, kind, content, ref, chainId } = body as {
        attester?: string; subject?: string; kind?: string;
        content?: unknown; ref?: string; chainId?: number;
      };
      if (!attester || !ADDRESS_RE.test(attester) || !subject || !kind || content === undefined) {
        return json(
          { error: 'Missing attester (address), subject, kind or content' },
          { status: 400 },
        );
      }
      const cid = chainId ?? 100;
      if (!SUPPORTED_CHAINS.has(cid)) {
        return json({ error: 'Unsupported chainId' }, { status: 400 });
      }
      const document = buildAttestation({ attester, subject, kind, content, ref, chainId: cid });
      return json({ document, typedData: buildTypedData(document) });
    }

    // ── submit: verify → pin → anchor → record ──
    if (action === 'submit') {
      const doc = body.document as AttestationDocument | undefined;
      const signature = body.signature as string | undefined;
      if (!doc || !signature || !/^0x[0-9a-fA-F]+$/.test(signature)) {
        return json({ error: 'Missing document or signature' }, { status: 400 });
      }
      const recomputed = buildAttestation({
        attester: doc.attester, subject: doc.subject, kind: doc.kind,
        content: doc.content, ref: doc.ref, chainId: doc.chainId, timestamp: doc.timestamp,
      });
      if (recomputed.contentHash !== doc.contentHash) {
        return json({ error: 'contentHash does not match canonical content' }, { status: 400 });
      }
      const sig = await verifyAttestationSignature(doc, signature as `0x${string}`);
      if (!sig.verified) {
        return json(
          { error: `Signature verification failed: ${sig.error ?? 'not signed by attester'}` },
          { status: 400 },
        );
      }

      const ipfsCid = await pinAttestation(doc, signature);

      let anchorTx: string | null = null;
      if (body.anchor === true) {
        if (!authorized(req, body.webhookSecret as string | undefined)) {
          return json({ error: 'Anchoring requires webhook secret' }, { status: 401 });
        }
        const relayerKey = process.env.TREASURY_PRIVATE_KEY || process.env.PRIVATE_KEY;
        if (!relayerKey) {
          return json({ error: 'Anchor relayer key not configured' }, { status: 500 });
        }
        const anchored = await anchorAttestation(doc, relayerKey);
        if (anchored.error) {
          return json({ error: `Anchor failed: ${anchored.error}` }, { status: 502 });
        }
        anchorTx = anchored.txHash ?? null;
      }

      const record: AttestationRecord = {
        document: doc,
        signature,
        signatureVerified: true,
        signer: doc.attester,
        ipfsCid,
        anchorTx,
        anchored: !!anchorTx,
        recordedAt: Date.now(),
      };
      const recorded = await recordAttestation(
        record, (body.webhookSecret as string | undefined) ?? (process.env.WEBHOOK_SECRET ?? ''),
      );
      return json({ ...record, recorded });
    }

    return json({ error: `Unknown action: ${action}` }, { status: 400 });
  } catch (err: unknown) {
    return json(
      { error: err instanceof Error ? err.message : 'Internal error' },
      { status: 500 },
    );
  }
}
