// The single place a role is decided.
//
// Two ways to be staff, and the client's claim is never one of them:
//
//   1. The shared TEACHER_PASSCODE. Still here because it is the only thing
//      that works before a Google client id exists, and because a substitute
//      teacher on a school laptop with no Google account still needs in.
//   2. A Google ID token whose verified email is on the STAFF_EMAILS list.
//      This is the real one: it identifies a person rather than a secret that
//      spreads, and it is revoked by editing a list instead of by telling
//      everybody a new passcode.
//
// Either an unset TEACHER_PASSCODE or an unset STAFF_EMAILS closes that route
// rather than opening it. Both default to nobody.
//
// Signing in with Google still does not by itself grant anything: the email
// has to be on the list. Students sign in with exactly the same button.
import type { Identity, Role } from "./types";

const TOKENINFO = "https://oauth2.googleapis.com/tokeninfo";
const ISSUERS = new Set(["accounts.google.com", "https://accounts.google.com"]);

/** Lowercased staff emails. Blank input means an empty set. */
export function parseStaffEmails(raw: unknown): Set<string> {
  return new Set(
    String(raw ?? "")
      .split(/[,;\s]+/)
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s.includes("@"))
  );
}

/**
 * Is this verified email a staff member?
 * An empty or unset list means NOBODY, which is the whole point: the failure
 * mode of an allowlist is defaulting to "allow" when it is not configured.
 */
export function isStaffEmail(email: unknown, raw: unknown = process.env.STAFF_EMAILS): boolean {
  if (typeof email !== "string" || !email.includes("@")) return false;
  const allow = parseStaffEmails(raw);
  return allow.size > 0 && allow.has(email.trim().toLowerCase());
}

/** Exact match against the server's passcode, and never a match when unset. */
export function verifyPasscode(passcode: unknown): boolean {
  const expected = process.env.TEACHER_PASSCODE;
  return Boolean(expected) && passcode === expected;
}

// A conversation is many requests with the same token, and re-verifying each
// one would put a Google round trip in front of every message. Keyed on the
// token itself, so a different token is a different entry and nothing is
// shared between users. Only verified identities are cached, never refusals.
const verified = new Map<string, { identity: Identity; until: number }>();

interface TokenInfo {
  aud?: string;
  iss?: string;
  sub?: string;
  name?: string;
  email?: string;
  email_verified?: string | boolean;
  exp?: string;
}

/**
 * Verify a Google ID token and return who it belongs to, or null.
 *
 * This answers "who is this", not "what may they do". Students go through it
 * too: it is how a saved conversation gets an owner that the browser cannot
 * simply claim to be.
 *
 * shortcut: verification is delegated to Google's tokeninfo endpoint rather
 * than checking the signature locally against their JWKS. That is one network
 * round trip per cold token and it trusts Google to be reachable, but it means
 * no hand-rolled RS256 verification, which is exactly where this kind of code
 * goes quietly wrong. Move to local JWKS validation if this ever serves enough
 * traffic for the round trip to matter.
 */
export async function verifyGoogleToken(token: unknown): Promise<Identity | null> {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  // No client id means no expected audience, and a token we cannot pin to this
  // app is a token from some other app. Refuse rather than accept.
  if (!clientId) return null;
  if (typeof token !== "string" || token.length < 40 || token.length > 4096) return null;

  const now = Date.now();
  const hit = verified.get(token);
  if (hit) {
    if (hit.until > now) return hit.identity;
    verified.delete(token);
  }
  if (verified.size > 200) {
    for (const [k, v] of verified) if (v.until <= now) verified.delete(k);
  }

  let claims: TokenInfo;
  try {
    const res = await fetch(`${TOKENINFO}?id_token=${encodeURIComponent(token)}`, {
      signal: AbortSignal.timeout(5000),
    });
    // 400 is Google's answer for a forged, malformed or expired token.
    if (!res.ok) return null;
    claims = (await res.json()) as TokenInfo;
  } catch {
    // Unreachable or slow. Fail closed; the passcode route still works.
    return null;
  }

  // tokeninfo checks the signature and the expiry. The audience it does NOT
  // check for us: a valid Google token issued to a different application would
  // come back perfectly verified, so comparing aud is what stops someone
  // signing in to their own app and presenting that token here.
  if (claims.aud !== clientId) return null;
  if (!claims.iss || !ISSUERS.has(claims.iss)) return null;
  // Strings, not booleans: this endpoint returns everything as text.
  if (String(claims.email_verified) !== "true") return null;
  if (typeof claims.sub !== "string" || !claims.sub) return null;
  if (typeof claims.email !== "string" || !claims.email.includes("@")) return null;

  const identity: Identity = { sub: claims.sub, email: claims.email, name: claims.name || claims.email };
  const expSeconds = Number(claims.exp) * 1000;
  const until = Math.min(expSeconds || 0, now + 5 * 60 * 1000);
  if (until > now) verified.set(token, { identity, until });
  return identity;
}

/** The verified email behind a token, but only when it is on the staff list. */
export async function staffEmailFromToken(token: unknown): Promise<string | null> {
  const identity = await verifyGoogleToken(token);
  return identity && isStaffEmail(identity.email) ? identity.email : null;
}

/** Who sent this request, if they proved it. Null for guest and demo sign-ins. */
export const identify = (req: Request): Promise<Identity | null> =>
  verifyGoogleToken(req.headers.get("x-google-id-token"));

/**
 * The role for one request. Passcode first because it is free and local; the
 * token is only checked when the passcode is absent or wrong.
 *
 * @param req          the incoming request, for its headers.
 * @param bodyPasscode passcode from a JSON body, for routes that send it there.
 */
export async function verifyRole(req: Request, bodyPasscode?: unknown): Promise<Role> {
  const passcode = bodyPasscode ?? req.headers.get("x-teacher-passcode");
  if (verifyPasscode(passcode)) return "teacher";
  return (await staffEmailFromToken(req.headers.get("x-google-id-token"))) ? "teacher" : "student";
}
