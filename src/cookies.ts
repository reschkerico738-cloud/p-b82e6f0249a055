/** Minimal cookie jar for IServ (name=value pairs). */

import type { CookieMap } from "./types";

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36";

export const NAV_HEADERS: Record<string, string> = {
  "User-Agent": BROWSER_UA,
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "de-DE,de;q=0.9,en;q=0.8",
  "Upgrade-Insecure-Requests": "1",
};

export const XHR_HEADERS: Record<string, string> = {
  "User-Agent": BROWSER_UA,
  Accept: "application/json, text/plain, */*",
  "Accept-Language": "de-DE,de;q=0.9,en;q=0.8",
  "X-Requested-With": "XMLHttpRequest",
};

/** Parse Set-Cookie header(s) into a name→value map. Workers may expose getSetCookie(). */
export function absorbSetCookie(headers: Headers, jar: CookieMap): void {
  const anyH = headers as Headers & { getSetCookie?: () => string[] };
  const list =
    typeof anyH.getSetCookie === "function"
      ? anyH.getSetCookie()
      : headers.get("set-cookie")
        ? [headers.get("set-cookie")!]
        : [];
  for (const raw of list) {
    // may contain multiple cookies joined by comma (rare); take first segment before attributes
    const first = raw.split(",")[0] ?? raw;
    const nv = first.split(";")[0] ?? "";
    const eq = nv.indexOf("=");
    if (eq <= 0) continue;
    const name = nv.slice(0, eq).trim();
    const value = nv.slice(eq + 1).trim();
    if (name) jar[name] = value;
  }
}

export function cookieHeader(jar: CookieMap): string {
  return Object.entries(jar)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

export function cloneJar(jar: CookieMap): CookieMap {
  return { ...jar };
}
