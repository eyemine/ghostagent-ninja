import { NextResponse } from 'next/server';

export async function POST() {
  return NextResponse.json({
    status: 'error',
    code: 'LEGACY_GOVERNANCE_DISABLED',
    error: 'Mirror-TBA retrofit is disabled. A Gnosis account bound to a foreign NFT cannot resolve its owner or provide transfer-following Safe governance. No Safe or KV changes were made.',
  }, { status: 410 });
}
