/**
 * IServ session cache in Workers KV.
 * One login per TTL window. NEVER auto-retry login in a tight loop on 401 —
 * only refresh once, then surface the error.
 */

import type { Env, StoredSession, CookieMap } from "./types";
import { doLogin } from "./login";

const SESSION_KEY = "iserv:session";
/** Reuse cookies for 45 minutes; IServ sessions last longer, but we refresh early. */
const TTL_MS = 45 * 60 * 1000;
/** KV expiration a bit longer than TTL so cold starts still find it briefly. */
const KV_TTL_S = 60 * 60;

export async function loadSession(env: Env): Promise<StoredSession | null> {
  const raw = await env.SESSION.get(SESSION_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as StoredSession;
  } catch {
    return null;
  }
}

export async function saveSession(env: Env, cookies: CookieMap, username: string): Promise<void> {
  const s: StoredSession = { cookies, refreshedAt: Date.now(), username };
  await env.SESSION.put(SESSION_KEY, JSON.stringify(s), { expirationTtl: KV_TTL_S });
}

export async function clearSession(env: Env): Promise<void> {
  await env.SESSION.delete(SESSION_KEY);
}

/**
 * Ensure we have a usable IServ cookie jar.
 * - Reuses KV session if fresh.
 * - Otherwise performs exactly ONE login (no loop).
 * - otp is only used when the caller explicitly provides it (2FA).
 */
export async function ensureSession(
  env: Env,
  opts: { force?: boolean; otp?: string } = {},
): Promise<{ cookies: CookieMap; username: string; loggedInNow: boolean }> {
  if (!env.ISERV_USER || !env.ISERV_PASS) {
    throw new Error("ISERV_USER / ISERV_PASS Secrets fehlen.");
  }
  if (!opts.force) {
    const existing = await loadSession(env);
    if (existing && Date.now() - existing.refreshedAt < TTL_MS) {
      return { cookies: existing.cookies, username: existing.username, loggedInNow: false };
    }
  }

  const result = await doLogin({
    host: env.ISERV_HOST || "bbs-l.schule",
    username: env.ISERV_USER,
    password: env.ISERV_PASS,
    otp: opts.otp,
  });

  if (!result.ok || !result.cookies) {
    const err = new Error(result.error || "Login fehlgeschlagen") as Error & {
      twoFactor?: boolean;
      steps?: unknown;
    };
    err.twoFactor = result.twoFactor;
    err.steps = result.steps;
    throw err;
  }

  await saveSession(env, result.cookies, env.ISERV_USER);
  return { cookies: result.cookies, username: env.ISERV_USER, loggedInNow: true };
}
