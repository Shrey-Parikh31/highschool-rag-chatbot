// Per-IP rate limiting.
//
// The site is public and unauthenticated, so /api/chat is the one endpoint that
// can spend real money on someone else's behalf. Measured cost is roughly
// $0.002 per question, so a script left running overnight is the only realistic
// way to blow a $5/month budget.
//
// shortcut: in-memory, so the window is per warm instance rather than global,
// and a serverless platform may run several. That still turns "unbounded" into
// "bounded per instance", which is the difference that matters. Move to a
// shared store only if the bill says the instance count is defeating this.

const WINDOW_MS = 5 * 60 * 1000;
const MAX_PER_WINDOW = Number(process.env.RATE_LIMIT_PER_5MIN || 15);

/** ip -> request timestamps inside the window */
const hits = new Map<string, number[]>();

/**
 * Who to count this request against.
 *
 * x-forwarded-for is a list a client can start: a proxy APPENDS the address it
 * saw, it does not replace what arrived. So the leftmost entry is whatever the
 * caller typed, and counting against it means a script can rotate a header
 * value and never hit the limit. Count from the RIGHT instead, which is the
 * part each proxy actually observed.
 *
 * TRUSTED_PROXY_HOPS is how many proxies sit in front of this server:
 *   1 (default)  one load balancer, so the last entry is the real client
 *   2            CloudFront in front of a load balancer
 * Too high and clients share a bucket, which over-limits; too low and the
 * limit is bypassable. One is right for a plain ALB and for Vercel.
 */
export function clientIp(req: Request): string {
  // Vercel sets x-real-ip at the edge and overwrites whatever the client sent,
  // so there it is trustworthy. Nothing else guarantees that: an ALB passes a
  // client's x-real-ip straight through, which is why this is gated on
  // actually running on Vercel rather than on the header merely being present.
  if (process.env.VERCEL) {
    const real = req.headers.get("x-real-ip");
    if (real) return real.trim();
  }

  const fwd = req.headers.get("x-forwarded-for");
  if (!fwd) return "unknown";
  const chain = fwd.split(",").map((s) => s.trim()).filter(Boolean);
  if (!chain.length) return "unknown";

  const hops = Math.max(1, Math.trunc(Number(process.env.TRUSTED_PROXY_HOPS)) || 1);
  // Clamped, so a misconfigured hop count falls back to the leftmost entry
  // rather than reading past the start of the list.
  return chain[Math.max(0, chain.length - hops)]!;
}

export function rateLimit(req: Request): { allowed: boolean; retryAfter?: number } {
  const now = Date.now();
  const ip = clientIp(req);

  // Prune whole entries occasionally so the map cannot grow without bound.
  if (hits.size > 5000) {
    for (const [k, times] of hits) {
      if (!times.some((t) => now - t < WINDOW_MS)) hits.delete(k);
    }
  }

  const recent = (hits.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= MAX_PER_WINDOW) {
    hits.set(ip, recent);
    return { allowed: false, retryAfter: Math.ceil((WINDOW_MS - (now - recent[0]!)) / 1000) };
  }

  recent.push(now);
  hits.set(ip, recent);
  return { allowed: true };
}
