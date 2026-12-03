import { NextResponse } from 'next/server';

export async function POST() {
  return NextResponse.json({
    status: 'error',
    step: 'governance',
    code: 'LEGACY_GOVERNANCE_DISABLED',
    error: 'Legacy collection molt is disabled. Its cross-chain mirror-TBA model cannot verify source-NFT ownership and does not provide transfer-following Safe governance. No payment or provisioning action was performed.',
    pairUrl: '/pair-nft',
  }, { status: 410 });
}
