// Agent Inbox Configuration - KV-backed settings for PREMIUM tier
// Stores: forward-only toggle, backup preferences, etc.

const WORKER_URL = process.env.NEXT_PUBLIC_WORKER_URL || 'https://nftmail-email-worker.richard-159.workers.dev';
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET;

export interface InboxConfig {
  // For PREMIUM tier: forward without storing to KV (reduce clutter)
  forwardOnly: boolean;
  // Enable 0G decentralized backup when available
  enable0GBackup: boolean;
  // Forward address (if different from default)
  forwardAddress?: string;
  updatedAt: number;
}

export async function getInboxConfig(agentName: string): Promise<InboxConfig | null> {
  try {
    const res = await fetch(`${WORKER_URL}/getInboxConfig`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentName, secret: WEBHOOK_SECRET })
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function setInboxConfig(
  agentName: string, 
  config: Partial<InboxConfig>
): Promise<boolean> {
  try {
    const res = await fetch(`${WORKER_URL}/setInboxConfig`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ 
        agentName, 
        config,
        secret: WEBHOOK_SECRET 
      })
    });
    return res.ok;
  } catch {
    return false;
  }
}

// Default config for new PREMIUM accounts
export const DEFAULT_PREMIUM_CONFIG: InboxConfig = {
  forwardOnly: false,  // Default: store + forward (for backup compatibility)
  enable0GBackup: false,
  updatedAt: Date.now()
};
