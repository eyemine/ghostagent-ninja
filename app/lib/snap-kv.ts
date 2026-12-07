// Farcaster Snap KV helpers - Uses Upstash Redis
// Separate from Cloudflare Worker KV for FID-based inbox storage

const KV_URL = process.env.KV_REST_API_URL;
const KV_TOKEN = process.env.KV_REST_API_TOKEN;

interface FIDInbox {
  email: string;
  inboxName: string;
  fid: number;
  username: string;
  tier: 'basic' | 'lite' | 'premium';
  sendsRemaining: number;
  createdAt: number;
  expiresAt: number;
}

export async function getFIDInbox(fid: number): Promise<FIDInbox | null> {
  if (!KV_URL || !KV_TOKEN) {
    console.error('KV not configured');
    return null;
  }

  try {
    const res = await fetch(`${KV_URL}/get/fid-inbox:${fid}`, {
      headers: { Authorization: `Bearer ${KV_TOKEN}` }
    });
    
    if (!res.ok) return null;
    const data = await res.json();
    return data?.result ? JSON.parse(data.result) : null;
  } catch (err) {
    console.error('KV get error:', err);
    return null;
  }
}

export async function storeFIDInbox(fid: number, data: FIDInbox): Promise<boolean> {
  if (!KV_URL || !KV_TOKEN) {
    console.error('KV not configured');
    return false;
  }

  try {
    const res = await fetch(`${KV_URL}/set/fid-inbox:${fid}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${KV_TOKEN}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        value: JSON.stringify(data),
        // 30-day TTL for BASIC tier
        ex: 30 * 24 * 60 * 60
      })
    });
    
    return res.ok;
  } catch (err) {
    console.error('KV set error:', err);
    return false;
  }
}

export async function deleteFIDInbox(fid: number): Promise<boolean> {
  if (!KV_URL || !KV_TOKEN) return false;

  try {
    const res = await fetch(`${KV_URL}/del/fid-inbox:${fid}`, {
      headers: { Authorization: `Bearer ${KV_TOKEN}` }
    });
    return res.ok;
  } catch (err) {
    console.error('KV del error:', err);
    return false;
  }
}
