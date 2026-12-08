/**
 * IServ browser-login (form POST + OIDC redirects + optional 2FA).
 * NEVER call this in a loop — IServ throttles failed logins.
 * Credentials must come from Env secrets, never from the request body of public endpoints
 * once PAGE_PASSWORD gate is in place (login endpoint is gated too).
 */

import type { CookieMap, LoginResult } from "./types";
import { NAV_HEADERS, absorbSetCookie, cookieHeader, cloneJar } from "./cookies";

function parseFormInputs(html: string): Record<string, string> {
  const params: Record<string, string> = {};
  const inputRe = /<input\b[^>]*>/gi;
  const attrRe = /([:\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const m of html.matchAll(inputRe)) {
    const tag = m[0];
    const attrs = new Map<string, string>();
    for (const a of tag.matchAll(attrRe)) {
      if (!a[1]) continue;
      attrs.set(a[1].toLowerCase(), a[2] ?? a[3] ?? a[4] ?? "");
    }
    const name = attrs.get("name");
    if (!name) continue;
    const type = (attrs.get("type") || "").toLowerCase();
    if ((type === "checkbox" || type === "radio") && !/\schecked\b/i.test(tag)) continue;
    params[name] = attrs.get("value") ?? "";
  }
  return params;
}

function metaRefreshUrl(html: string, base: string): string | null {
  const meta = html.match(
    /<meta\b[^>]*http-equiv\s*=\s*(?:"refresh"|'refresh'|refresh)[^>]*>/i,
  )?.[0];
  if (meta) {
    const content = meta.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+))/i);
    const raw = (content?.[1] ?? content?.[2] ?? content?.[3] ?? "")
      .replaceAll("&amp;", "&")
      .match(/url=(.+)$/i)?.[1];
    if (raw) return new URL(raw.replaceAll("&amp;", "&"), base).href;
  }
  return null;
}

function isTwoFactorPage(url: string, html: string): boolean {
  try {
    if (new URL(url).pathname === "/iserv/auth/twofactor/confirm") return true;
  } catch { /* ignore */ }
  return html.includes('name="two_factor_login_form[');
}

type FetchResult = { status: number; url: string; html: string; jar: CookieMap };

async function fetchManual(
  url: string,
  jar: CookieMap,
  init: RequestInit = {},
  maxRedirects = 12,
): Promise<FetchResult> {
  let current = url;
  let method = (init.method || "GET").toUpperCase();
  let body = init.body;
  const extraHeaders = (init.headers as Record<string, string>) || {};

  for (let i = 0; i < maxRedirects; i++) {
    const headers: Record<string, string> = {
      ...NAV_HEADERS,
      ...extraHeaders,
    };
    const ck = cookieHeader(jar);
    if (ck) headers.Cookie = ck;

    const res = await fetch(current, {
      method,
      headers,
      body: method === "GET" || method === "HEAD" ? undefined : body,
      redirect: "manual",
    });
    absorbSetCookie(res.headers, jar);

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) {
        const html = await res.text();
        return { status: res.status, url: current, html, jar };
      }
      current = new URL(loc, current).href;
      // After a redirect, subsequent hops are GET without body (browser behaviour).
      method = "GET";
      body = undefined;
      // Drop content-type for the follow-up GET.
      delete extraHeaders["Content-Type"];
      continue;
    }

    const html = await res.text();
    // follow HTML meta-refresh a few times
    let finalUrl = current;
    let finalHtml = html;
    let finalStatus = res.status;
    for (let m = 0; m < 3; m++) {
      const nxt = metaRefreshUrl(finalHtml, finalUrl);
      if (!nxt) break;
      const hop = await fetchManual(nxt, jar, { method: "GET" }, 8);
      finalStatus = hop.status;
      finalUrl = hop.url;
      finalHtml = hop.html;
    }
    return { status: finalStatus, url: finalUrl, html: finalHtml, jar };
  }
  return { status: 0, url: current, html: "", jar };
}

export type DoLoginOpts = {
  host: string;
  username: string;
  password: string;
  /** Optional 6-digit OTP if 2FA is enabled. */
  otp?: string;
};

/**
 * Perform exactly one login attempt. Callers must NOT retry on failure.
 */
export async function doLogin(opts: DoLoginOpts): Promise<LoginResult> {
  const base = `https://${opts.host}`;
  const jar: CookieMap = {};
  const steps: LoginResult["steps"] = [];

  // 1) Hit /iserv/ → redirects to login form, sets IServAuthSession
  const page = await fetchManual(`${base}/iserv/`, jar);
  steps!.push({ step: "GET /iserv/", code: page.status, url: page.url });

  if (!page.html.includes('name="_username"') && !page.html.includes('name="_password"')) {
    return {
      ok: false,
      error: "Login-Formular nicht gefunden (unerwartete Antwort von IServ).",
      steps,
      cookies: cloneJar(jar),
      finalUrl: page.url,
    };
  }

  const form = parseFormInputs(page.html);
  form._username = opts.username;
  form._password = opts.password;
  // Do NOT force _remember_me unless the form already has it checked; keep defaults.

  // 2) ONE form POST to the current login URL
  const post = await fetchManual(page.url, jar, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });
  steps!.push({ step: "POST login", code: post.status, url: post.url });

  const body = post.html;
  if (body.includes("Account existiert nicht")) {
    return { ok: false, error: "Account existiert nicht!", steps, cookies: cloneJar(jar), finalUrl: post.url };
  }
  if (body.includes("Anmeldung fehlgeschlagen")) {
    return {
      ok: false,
      error: "Anmeldung fehlgeschlagen! (falsches Passwort)",
      steps,
      cookies: cloneJar(jar),
      finalUrl: post.url,
    };
  }
  if (/bitte warten|Sekunden, bevor/i.test(body)) {
    return {
      ok: false,
      error: "Login gedrosselt – zu viele Fehlversuche. Später erneut versuchen.",
      steps,
      cookies: cloneJar(jar),
      finalUrl: post.url,
    };
  }

  if (isTwoFactorPage(post.url, body)) {
    if (!opts.otp || !/^\d{6}$/.test(opts.otp)) {
      return {
        ok: false,
        twoFactor: true,
        error: "2FA erforderlich – bitte 6-stelligen Code mitschicken.",
        steps,
        cookies: cloneJar(jar),
        finalUrl: post.url,
      };
    }
    const tf = parseFormInputs(body);
    [...opts.otp].forEach((d, i) => {
      tf[`two_factor_login_form[two_factor_code_digit_${i + 1}]`] = d;
    });
    tf.otp = opts.otp;
    const tfRes = await fetchManual(post.url, jar, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(tf).toString(),
    });
    steps!.push({ step: "POST 2FA", code: tfRes.status, url: tfRes.url });
    if (isTwoFactorPage(tfRes.url, tfRes.html)) {
      return {
        ok: false,
        twoFactor: true,
        error: "2FA-Code falsch.",
        steps,
        cookies: cloneJar(jar),
        finalUrl: tfRes.url,
      };
    }
  }

  // 3) Verify app session
  const home = await fetchManual(`${base}/iserv/`, jar);
  steps!.push({ step: "GET /iserv/ verify", code: home.status, url: home.url });
  if (home.url.includes("/iserv/auth/")) {
    return {
      ok: false,
      error: "Session nicht etabliert (zurück auf Login).",
      steps,
      cookies: cloneJar(jar),
      finalUrl: home.url,
    };
  }

  // Expect IServSession / IServSAT after successful login.
  if (!jar.IServSession && !jar.IServSAT) {
    return {
      ok: false,
      error: "Login scheinbar ok, aber Session-Cookies fehlen.",
      steps,
      cookies: cloneJar(jar),
      finalUrl: home.url,
    };
  }

  return { ok: true, twoFactor: false, cookies: cloneJar(jar), steps, finalUrl: home.url };
}

export { fetchManual, cookieHeader, absorbSetCookie };
