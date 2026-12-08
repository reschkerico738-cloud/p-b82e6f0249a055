/**
 * Cloudflare Worker: page-password gate + IServ JSON API.
 * Frontend is served from ./public via Assets binding.
 */
import type { Env } from "./types";
import {
  isUnlocked,
  gateCookie,
  lockResponse,
  checkPassword,
  lockedOutFor,
  recordFailure,
  clearFailures,
} from "./pageAuth";
import { ensureSession, clearSession } from "./session";
import {
  getBadges,
  getNotifications,
  getUpcoming,
  getEventSources,
  getMailList,
  getExercises,
  getFiles,
} from "./iservApi";

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function err(message: string, status = 400, extra: Record<string, unknown> = {}): Response {
  return json({ ok: false, error: message, ...extra }, status);
}

async function requireGate(req: Request, env: Env): Promise<Response | null> {
  if (!(await isUnlocked(req, env))) {
    return err("Nicht freigeschaltet – bitte Seiten-Passwort eingeben.", 401, { gate: true });
  }
  return null;
}

async function withIserv<T>(
  env: Env,
  fn: (ctx: { host: string; cookies: Record<string, string>; username: string }) => Promise<T>,
  otp?: string,
): Promise<T> {
  const host = env.ISERV_HOST || "bbs-l.schule";
  const sess = await ensureSession(env, { otp });
  try {
    return await fn({ host, cookies: sess.cookies, username: sess.username });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // One soft refresh if it looks like the session died — still only ONE login.
    if (/ausgeloggt|HTTP 401|HTTP 403/i.test(msg) && !sess.loggedInNow) {
      const fresh = await ensureSession(env, { force: true, otp });
      return await fn({ host, cookies: fresh.cookies, username: fresh.username });
    }
    throw e;
  }
}

export { UnlockLimiter } from "./rateLimiter";

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

function withSecurityHeaders(res: Response): Response {
  const out = new Response(res.body, res);
  out.headers.set("Content-Security-Policy", CSP);
  out.headers.set("X-Frame-Options", "DENY");
  out.headers.set("X-Content-Type-Options", "nosniff");
  out.headers.set("Referrer-Policy", "no-referrer");
  out.headers.set("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload");
  out.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  return out;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    return withSecurityHeaders(await handle(req, env));
  },
};

async function handle(req: Request, env: Env): Promise<Response> {
  {
    const url = new URL(req.url);
    const path = url.pathname;

    // --- Page unlock / lock ---
    if (path === "/api/unlock" && req.method === "POST") {
      let body: { password?: string } = {};
      try {
        body = (await req.json()) as { password?: string };
      } catch {
        return err("JSON-Body erwartet.");
      }
      const wait = await lockedOutFor(req, env);
      if (wait > 0) {
        const r = err("Zu viele Fehlversuche. Bitte später erneut versuchen.", 429, {
          retryAfter: wait,
        });
        r.headers.set("Retry-After", String(wait));
        return r;
      }
      if (!(await checkPassword(body.password || "", env))) {
        await recordFailure(req, env);
        return err("Falsches Seiten-Passwort.", 403);
      }
      await clearFailures(req, env);
      const headers = new Headers({
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      headers.append("Set-Cookie", await gateCookie(env));
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
    }
    if (path === "/api/lock" && req.method === "POST") {
      return lockResponse();
    }
    if (path === "/api/status" && req.method === "GET") {
      const unlocked = await isUnlocked(req, env);
      if (!unlocked) return json({ ok: true, unlocked: false });
      return json({
        ok: true,
        unlocked,
        hasIservSecrets: Boolean(env.ISERV_USER && env.ISERV_PASS),
        host: env.ISERV_HOST || "bbs-l.schule",
      });
    }

    // All other /api/* need the page gate
    if (path.startsWith("/api/")) {
      const denied = await requireGate(req, env);
      if (denied) return denied;
    }

    try {
      if (path === "/api/login" && req.method === "POST") {
        // Force a fresh IServ login (still exactly one attempt). Optional otp for 2FA.
        let body: { otp?: string } = {};
        try {
          body = (await req.json()) as { otp?: string };
        } catch {
          /* empty body ok */
        }
        try {
          const sess = await ensureSession(env, { force: true, otp: body.otp });
          return json({
            ok: true,
            username: sess.username,
            loggedInNow: sess.loggedInNow,
            cookieNames: Object.keys(sess.cookies),
          });
        } catch (e) {
          const errObj = e as Error & { twoFactor?: boolean; steps?: unknown };
          return err(errObj.message || "Login fehlgeschlagen", 401, {
            twoFactor: Boolean(errObj.twoFactor),
            steps: errObj.steps,
          });
        }
      }

      if (path === "/api/dashboard" && req.method === "GET") {
        const data = await withIserv(env, async ({ host, cookies, username }) => {
          const [badges, notifications, upcoming, mail, exercises, sources] = await Promise.all([
            getBadges(host, cookies),
            getNotifications(host, cookies),
            getUpcoming(host, cookies, 10),
            getMailList(host, cookies, username, { limit: 8 }),
            getExercises(host, cookies),
            getEventSources(host, cookies),
          ]);
          return {
            ok: true,
            username,
            badges,
            notifications: notifications.notifications,
            notificationCount: notifications.count,
            upcoming: upcoming.events,
            mail: mail.items,
            mailTotal: mail.total,
            exercises: exercises.items,
            exercisesHint: exercises.rawHint,
            calendars: sources,
            fetchedAt: new Date().toISOString(),
          };
        });
        return json(data);
      }

      if (path === "/api/notifications" && req.method === "GET") {
        const data = await withIserv(env, async ({ host, cookies }) => {
          const [n, b] = await Promise.all([getNotifications(host, cookies), getBadges(host, cookies)]);
          return { ok: true, ...n, badges: b };
        });
        return json(data);
      }

      if (path === "/api/calendar" && req.method === "GET") {
        const data = await withIserv(env, async ({ host, cookies }) => {
          const [upcoming, sources] = await Promise.all([
            getUpcoming(host, cookies, Number(url.searchParams.get("limit") || 20)),
            getEventSources(host, cookies),
          ]);
          return { ok: true, upcoming: upcoming.events, errors: upcoming.errors, sources };
        });
        return json(data);
      }

      if (path === "/api/mail" && req.method === "GET") {
        const data = await withIserv(env, async ({ host, cookies, username }) => {
          return {
            ok: true,
            ...(await getMailList(host, cookies, username, {
              mailbox: url.searchParams.get("mailbox") || "INBOX",
              limit: Number(url.searchParams.get("limit") || 20),
              offset: Number(url.searchParams.get("offset") || 0),
            })),
          };
        });
        return json(data);
      }

      if (path === "/api/exercises" && req.method === "GET") {
        const data = await withIserv(env, async ({ host, cookies }) => {
          const ex = await getExercises(host, cookies);
          return { ok: true, ...ex };
        });
        return json(data);
      }

      if (path === "/api/files" && req.method === "GET") {
        const data = await withIserv(env, async ({ host, cookies }) => {
          const f = await getFiles(host, cookies, url.searchParams.get("path") || "Files");
          return { ok: true, ...f };
        });
        return json(data);
      }

      if (path === "/api/logout-iserv" && req.method === "POST") {
        await clearSession(env);
        return json({ ok: true });
      }
    } catch (e) {
      const errObj = e as Error & { twoFactor?: boolean };
      console.error("api error", errObj.message);
      return err(errObj.message || "Interner Fehler", 500, {
        twoFactor: Boolean(errObj.twoFactor),
      });
    }

    // Static assets (frontend). /login is the gate page (same index, SPA handles it).
    if (env.ASSETS) {
      return env.ASSETS.fetch(req);
    }
    return new Response("Assets binding missing", { status: 500 });
  }
}
