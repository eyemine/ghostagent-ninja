import { NextResponse } from 'next/server';

export async function POST() {
  return NextResponse.json({
    status: 'error',
    code: 'LEGACY_GOVERNANCE_DISABLED',
    error: 'Legacy Safe migration is disabled pending the governance audit. It used a deprecated account implementation and an unverifiable cross-chain owner model. No Safe, registry, or KV changes were made.',
  }, { status: 410 });
}
