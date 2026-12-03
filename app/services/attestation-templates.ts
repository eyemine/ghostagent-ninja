/**
 * @module attestation-templates
 * Template registry for the attest tool — preset attestation kinds with
 * structured fields and canonical legal/document text baked into `content`.
 *
 * Served via GET /api/attest?templates and built via POST build-template, so
 * both the in-app UI and the IPFS static site render template forms from the
 * same schema. Add a template by extending TEMPLATES.
 *
 * First template: 'ip-transfer' — direct IP assignment (not a marketplace
 * sale). Prototype use: the ghostagent IP transfer.
 */

import { buildAttestation, type AttestationDocument } from './attestation';

export const IP_TRANSFER_VERSION = 'v1-2026-11-30';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface TemplateField {
  name: string;
  label: string;
  required: boolean;
  placeholder?: string;
  default?: string;
  multiline?: boolean;
}

export interface AttestationTemplate {
  id: string;
  label: string;
  description: string;
  fields: TemplateField[];
}

export function listTemplates(): AttestationTemplate[] {
  return TEMPLATES.map(({ id, label, description, fields }) => ({ id, label, description, fields }));
}

// ─── ip-transfer template ─────────────────────────────────────────────────────

function buildIpTransferText(p: Record<string, string>, timestamp: number): string {
  const date = new Date(timestamp).toISOString();
  const consideration = p.consideration?.trim() ||
    'The nominal sum of one Australian dollar ($1) and other good and valuable consideration, the receipt of which is acknowledged.';
  return `AGENT IP TRANSFER — ATTESTATION & ASSIGNMENT
Version: ${IP_TRANSFER_VERSION}
Date: ${date}

PARTIES:
  Transferor:  ${p.transferorName} (${p.attester})
  Transferee:  ${p.transfereeName || 'the transferee'} (${p.transferee})
  Agent Safe:  ${p.safeAddress || 'not specified'}

ASSET BEING TRANSFERRED:
  Subject: ${p.subject}
  ${p.assetDescription || 'All intellectual property rights subsisting in or associated with the subject, to the extent transferable.'}

TERMS:

1. ASSIGNMENT
The Transferor hereby assigns to the Transferee all legal and beneficial
ownership of the intellectual property described above, including all IP in
the agent identity, its on-chain subname registration, associated NFT,
metadata, and generative output produced under the Transferor's direction —
an assignment under section 197 of the Copyright Act 1968 (Cth).

2. CONSIDERATION
${consideration}

3. ELECTRONIC EXECUTION
The Transferor's EIP-712 cryptographic signature of this attestation
constitutes a binding written instrument under the Electronic Transactions
Act 1999 (Cth) and the Electronic Transactions (Victoria) Act 2000 (Vic) s.9.

4. WARRANTIES
The Transferor warrants that they are the sole legal and beneficial owner of
the assigned IP; that it is free from encumbrances, liens and third-party
claims; that they have full authority to make this assignment; and that no
third party holds an exclusive licence over it.

5. MORAL RIGHTS NOTICE (COPYRIGHT ACT 1968 (CTH) PART IX)
Authors retain moral rights of attribution, against false attribution, and of
integrity. These cannot be transferred but are waived to the extent
permissible under Australian law; where they cannot be waived, the Transferor
agrees not to enforce them against the Transferee or its licensees.

6. GOVERNING LAW & DISPUTE RESOLUTION
This attestation is governed by the laws of Victoria, Australia. Disputes
follow good-faith negotiation (30 days) then mediation administered by the
Dispute Settlement Centre of Victoria, before proceedings in Victorian courts.

RECORD: This attestation is pinned to IPFS and indexed by its contentHash,
which is embedded in the signed EIP-712 message. Verify at
attest.ghostagent.xyz using the attestation's contentHash.`;
}

// ─── Registry ─────────────────────────────────────────────────────────────────

interface InternalTemplate extends AttestationTemplate {
  build(params: Record<string, string>, attester: string, timestamp: number): {
    subject: string; kind: string; ref: string; content: unknown;
  };
}

const TEMPLATES: InternalTemplate[] = [
  {
    id: 'ip-transfer',
    label: 'IP Transfer',
    description: 'Direct IP assignment — transferor assigns agent/IP ownership to a transferee (not a marketplace sale).',
    fields: [
      { name: 'subject',          label: 'asset subject',            required: true,  placeholder: 'ghostagent.molt.gno — agent identity + IP' },
      { name: 'transferorName',   label: 'transferor name/entity',   required: true,  placeholder: 'Eyemine Pty Ltd' },
      { name: 'transferee',       label: 'transferee address',       required: true,  placeholder: '0x… (Safe or owner)' },
      { name: 'transfereeName',   label: 'transferee name (optional)', required: false, placeholder: 'ghostagent' },
      { name: 'safeAddress',      label: 'agent safe (optional)',    required: false, placeholder: '0x…' },
      { name: 'consideration',    label: 'consideration (optional)', required: false, multiline: true,
        placeholder: 'defaults to nominal $1' },
      { name: 'assetDescription', label: 'asset description (optional)', required: false, multiline: true,
        placeholder: 'defaults to all transferable IP in the subject' },
    ],
    build: (p, attester, timestamp) => ({
      subject: p.subject,
      kind: 'ip-transfer',
      ref: p.safeAddress ? `safe:${p.safeAddress}` : '',
      content: {
        agreementText: buildIpTransferText({ ...p, attester }, timestamp),
        agreementVersion: IP_TRANSFER_VERSION,
        params: {
          transferor: attester,
          transferorName: p.transferorName,
          transferee: p.transferee,
          transfereeName: p.transfereeName || '',
          safeAddress: p.safeAddress || '',
          subject: p.subject,
        },
      },
    }),
  },
];

// ─── Build ────────────────────────────────────────────────────────────────────

export function buildFromTemplate(params: {
  templateId: string;
  attester: string;
  chainId: number;
  values: Record<string, string>;
}): { document: AttestationDocument } | { error: string } {
  const tpl = TEMPLATES.find(t => t.id === params.templateId);
  if (!tpl) return { error: `Unknown template "${params.templateId}"` };
  for (const f of tpl.fields) {
    if (f.required && !params.values[f.name]?.trim()) {
      return { error: `Missing required field "${f.name}"` };
    }
  }
  const timestamp = Date.now();
  const built = tpl.build(params.values, params.attester, timestamp);
  const document = buildAttestation({
    attester: params.attester,
    subject: built.subject,
    kind: built.kind,
    content: built.content,
    ref: built.ref,
    chainId: params.chainId,
    timestamp,
  });
  return { document };
}
