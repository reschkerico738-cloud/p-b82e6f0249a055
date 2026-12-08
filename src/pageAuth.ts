/** Simple shared page-password gate (HttpOnly cookie). */

const COOKIE = "bsvk_gate";
const MAX_AGE = 60 * 60 * 24 * 14; // 14 days

function b64url(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function tokenFor(password: string): Promise<string> {
  const key = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("gate:" + password));
  return b64url(key);
}

export async function isUnlocked(req: Request, pagePassword: string): Promise<boolean> {
  if (!pagePassword) return false;
  const cookie = req.headers.get("Cookie") || "";
  const re = new RegExp(COOKIE + "=([^;]+)");
  const m = cookie.match(re);
  if (!m) return false;
  const expected = await tokenFor(pagePassword);
  return m[1] === expected;
}

export async function unlockResponse(pagePassword: string, redirectTo = "/"): Promise<Response> {
  const token = await tokenFor(pagePassword);
  const headers = new Headers({ Location: redirectTo });
  headers.append(
    "Set-Cookie",
    COOKIE + "=" + token + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=" + MAX_AGE,
  );
  return new Response(null, { status: 302, headers });
}

export function lockResponse(): Response {
  const headers = new Headers({ Location: "/login" });
  headers.append(
    "Set-Cookie",
    COOKIE + "=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0",
  );
  return new Response(null, { status: 302, headers });
}

export async function checkPassword(given: string, expected: string): Promise<boolean> {
  if (!expected || !given) return false;
  const a = await tokenFor(given);
  const b = await tokenFor(expected);
  return a === b;
}
