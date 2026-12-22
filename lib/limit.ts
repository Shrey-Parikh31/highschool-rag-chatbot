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

export function clientIp(req: Request): string {
  // Proxies set x-forwarded-for; take the first hop, which is the real client.
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0]!.trim();
  return req.headers.get("x-real-ip") || "unknown";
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
