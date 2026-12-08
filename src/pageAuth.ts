/**
 * Seiten-Passwort-Gate (HttpOnly-Cookie).
 *
 * Cookie-Wert: "<ablauf-unix-sekunden>.<HMAC-SHA256>" – signiert mit dem Worker-Secret
 * GATE_SECRET (wrangler secret put GATE_SECRET). Das Passwort selbst steckt nie im Cookie.
 * Die Signatur bindet auch das aktuelle PAGE_PASSWORD ein: Passwort ändern oder GATE_SECRET
 * rotieren widerruft alle ausgestellten Cookies sofort.
 */
import type { Env } from "./types";

const COOKIE = "bsvk_gate";
export const MAX_AGE = 60 * 60 * 24 * 7; // 7 Tage

const enc = new TextEncoder();

function b64url(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function hmac(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return b64url(await crypto.subtle.sign("HMAC", key, enc.encode(message)));
}

/** Konstantzeit-Vergleich zweier Strings (Länge ist bei HMAC-Ausgaben ohnehin fix/öffentlich). */
export function timingSafeEqual(a: string, b: string): boolean {
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export function gateConfigured(env: Env): boolean {
  return Boolean(env.PAGE_PASSWORD && env.GATE_SECRET);
}

async function sign(env: Env, exp: number): Promise<string> {
  return hmac(env.GATE_SECRET, "gate:v2:" + exp + ":" + env.PAGE_PASSWORD);
}

export async function isUnlocked(req: Request, env: Env): Promise<boolean> {
  if (!gateConfigured(env)) return false;
  const cookie = req.headers.get("Cookie") || "";
  const m = cookie.match(new RegExp("(?:^|;\\s*)" + COOKIE + "=([^;]+)"));
  if (!m) return false;
  const parts = m[1].split(".");
  if (parts.length !== 2) return false;
  const exp = Number(parts[0]);
  if (!Number.isInteger(exp)) return false;
  const expected = await sign(env, exp);
  const sigOk = timingSafeEqual(parts[1], expected);
  const notExpired = exp > Math.floor(Date.now() / 1000);
  return sigOk && notExpired;
}

export async function gateCookie(env: Env): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + MAX_AGE;
  const token = exp + "." + (await sign(env, exp));
  const expires = new Date(exp * 1000).toUTCString();
  return (
    COOKIE + "=" + token + "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=" + MAX_AGE +
    "; Expires=" + expires
  );
}

export function lockResponse(): Response {
  const headers = new Headers({ Location: "/" });
  headers.append(
    "Set-Cookie",
    COOKIE + "=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
  );
  return new Response(null, { status: 303, headers });
}

/** Passwort-Vergleich ohne Zeitleck: beide Seiten per HMAC auf feste Länge bringen. */
export async function checkPassword(given: string, env: Env): Promise<boolean> {
  if (!gateConfigured(env) || !given) return false;
  const a = await hmac(env.GATE_SECRET, "pw:" + given);
  const b = await hmac(env.GATE_SECRET, "pw:" + env.PAGE_PASSWORD);
  return timingSafeEqual(a, b);
}

// --- Rate-Limit für Fehlversuche (Durable Object; 15-Minuten-Fenster) ---
// Zwei Zähler: pro Client (IPv4 bzw. IPv6-/64) max. 5 Fehlversuche, plus ein globaler Zähler
// als Notbremse gegen offensichtliche Floods (IP-Wechsel per IPv6/Proxy-Pool). Der globale Zähler
// ist bewusst hoch (200), damit Fremde den Besitzer nicht mit ein paar Fehlversuchen aussperren.
const MAX_PER_CLIENT = 5;
const MAX_GLOBAL = 200;

function clientKey(req: Request): string {
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";
  if (ip.includes(":")) {
    // IPv6 -> /64-Präfix (erste vier Gruppen; "::" vorher expandieren)
    const [head, tail = ""] = ip.split("::");
    const h = head ? head.split(":") : [];
    const t = tail ? tail.split(":") : [];
    const groups = h.concat(Array(Math.max(0, 8 - h.length - t.length)).fill("0"), t);
    return "v6:" + groups.slice(0, 4).join(":");
  }
  return "v4:" + ip;
}

function stub(env: Env, name: string) {
  return env.UNLOCK_LIMITER.get(env.UNLOCK_LIMITER.idFromName(name));
}

/** Sekunden bis zur Entsperrung, wenn gesperrt (Client oder global), sonst 0. */
export async function lockedOutFor(req: Request, env: Env): Promise<number> {
  const [a, b] = await Promise.all([
    stub(env, clientKey(req)).check(MAX_PER_CLIENT),
    stub(env, "global").check(MAX_GLOBAL),
  ]);
  return Math.max(a, b);
}

export async function recordFailure(req: Request, env: Env): Promise<void> {
  await Promise.all([stub(env, clientKey(req)).fail(), stub(env, "global").fail()]);
}

/** Erfolgreiche Anmeldung setzt nur den Zähler dieses Clients zurück. */
export async function clearFailures(req: Request, env: Env): Promise<void> {
  await stub(env, clientKey(req)).clear();
}
