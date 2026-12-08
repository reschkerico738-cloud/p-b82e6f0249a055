/**
 * Thin wrappers around IServ HTTP APIs using a cookie jar.
 * Shapes verified against live samples in /samples/ (2026-12-08).
 */

import type { CookieMap, MailItem, NotificationItem, CalendarEventSource } from "./types";
import { XHR_HEADERS, NAV_HEADERS, cookieHeader, absorbSetCookie } from "./cookies";

function base(host: string) {
  return `https://${host}`;
}

async function iservFetch(
  host: string,
  jar: CookieMap,
  path: string,
  init: RequestInit & { xhr?: boolean } = {},
): Promise<{ status: number; url: string; text: string; headers: Headers }> {
  const url = path.startsWith("http") ? path : `${base(host)}${path}`;
  const headers: Record<string, string> = {
    ...(init.xhr === false ? NAV_HEADERS : XHR_HEADERS),
    ...((init.headers as Record<string, string>) || {}),
  };
  const ck = cookieHeader(jar);
  if (ck) headers.Cookie = ck;

  const res = await fetch(url, {
    method: init.method || "GET",
    headers,
    body: init.body,
    redirect: "follow",
  });
  absorbSetCookie(res.headers, jar);
  const text = await res.text();
  return { status: res.status, url: res.url, text, headers: res.headers };
}

function assertJson(text: string, ctx: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // Often means we got bounced to the HTML login page.
    const hint = text.includes("login-form") || text.includes("/iserv/auth/login")
      ? " (scheint ausgeloggt – Session abgelaufen)"
      : "";
    throw new Error(`Kein JSON von ${ctx}${hint}`);
  }
}

export async function getBadges(host: string, jar: CookieMap): Promise<Record<string, number>> {
  const r = await iservFetch(host, jar, "/iserv/app/navigation/badges");
  if (r.status >= 400) throw new Error(`badges HTTP ${r.status}`);
  return assertJson(r.text, "badges") as Record<string, number>;
}

export async function getNotifications(
  host: string,
  jar: CookieMap,
): Promise<{ count: number; notifications: NotificationItem[]; raw: unknown }> {
  const r = await iservFetch(host, jar, "/iserv/user/api/notifications");
  if (r.status >= 400) throw new Error(`notifications HTTP ${r.status}`);
  const j = assertJson(r.text, "notifications") as {
    status?: string;
    data?: { count?: number; notifications?: NotificationItem[] };
  };
  const data = j.data ?? { count: 0, notifications: [] };
  return { count: data.count ?? 0, notifications: data.notifications ?? [], raw: j };
}

export async function getUpcoming(
  host: string,
  jar: CookieMap,
  limit = 20,
): Promise<{ events: unknown[]; errors: unknown[] }> {
  const r = await iservFetch(
    host,
    jar,
    `/iserv/calendar/api/upcoming?limit=${limit}&includeSubscriptions=true`,
  );
  if (r.status >= 400) throw new Error(`calendar upcoming HTTP ${r.status}`);
  const j = assertJson(r.text, "calendar upcoming") as { events?: unknown[]; errors?: unknown[] };
  return { events: j.events ?? [], errors: j.errors ?? [] };
}

export async function getEventSources(
  host: string,
  jar: CookieMap,
): Promise<CalendarEventSource[]> {
  const r = await iservFetch(host, jar, "/iserv/calendar/api/eventsources");
  if (r.status >= 400) throw new Error(`eventsources HTTP ${r.status}`);
  return assertJson(r.text, "eventsources") as CalendarEventSource[];
}

/** Mail v2 list — confirmed working on bbs-l.schule (legacy /mail/api/message/list returns HTML). */
export async function getMailList(
  host: string,
  jar: CookieMap,
  username: string,
  opts: { mailbox?: string; limit?: number; offset?: number } = {},
): Promise<{ items: MailItem[]; offset: number; total: number; all: unknown }> {
  const mailbox = opts.mailbox ?? "INBOX";
  const limit = opts.limit ?? 20;
  const offset = opts.offset ?? 0;
  // Workers: btoa is available
  const mailboxId = btoa(mailbox).replace(/=+$/, "");
  const accountId = encodeURIComponent(`${username}@${host}`);
  const qs = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
    sort: "date",
    order: "desc",
  });
  // mailbox[] must be repeated; URLSearchParams doesn't do that cleanly → append manually
  const url =
    `/iserv/mail/api/v2/account/${accountId}/message?mailbox%5B%5D=${mailboxId}&${qs.toString()}`;
  const r = await iservFetch(host, jar, url, {
    headers: { "X-ISERV-CSRF-PROTECTION": "yes pls" },
  });
  if (r.status >= 400) throw new Error(`mail list HTTP ${r.status}`);
  const j = assertJson(r.text, "mail list v2") as {
    items?: MailItem[];
    offset?: number;
    total?: number;
    all?: unknown;
  };
  return {
    items: j.items ?? [],
    offset: j.offset ?? offset,
    total: j.total ?? (j.items?.length ?? 0),
    all: j.all,
  };
}

/**
 * Exercises: HTML page /iserv/exercise (no JSON API for the list).
 * Live sample 2026-12-08: empty table ("Keine Einträge"), columns Aufgabe / Abgabetermin / Rückmeldungen / Tags.
 * Parser extracts rows when present; returns [] when empty.
 */
export async function getExercises(
  host: string,
  jar: CookieMap,
): Promise<{ items: Array<Record<string, string>>; rawHint: string }> {
  const r = await iservFetch(host, jar, "/iserv/exercise", { xhr: false });
  if (r.status >= 400) throw new Error(`exercise HTTP ${r.status}`);
  if (r.url.includes("/iserv/auth/")) throw new Error("exercise: ausgeloggt");

  if (/Keine Eintr(?:ä|ae)ge/i.test(r.text)) {
    return { items: [], rawHint: "Keine Einträge" };
  }

  const items: Array<Record<string, string>> = [];
  const tableMatch = r.text.match(/id=["']crud-table["'][\s\S]*?<tbody[\s\S]*?<\/tbody>/i);
  if (tableMatch) {
    const rows = [...tableMatch[0].matchAll(/<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi)];
    for (const row of rows) {
      const attrs = row[1] || "";
      if (/\binfo\b/i.test(attrs)) continue;
      const cells = [...row[2].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) =>
        c[1]
          .replace(/<[^>]+>/g, " ")
          .replace(/&nbsp;/g, " ")
          .replace(/\s+/g, " ")
          .trim(),
      );
      const href = row[2].match(/href=["'](\/iserv\/exercise\/\d[^"']*)["']/i)?.[1] || "";
      // Only real exercise rows have a numeric detail link.
      if (!href) continue;
      if (cells[0] === "Aufgabe" && cells[1] === "Abgabetermin") continue;
      items.push({
        title: cells[0] || "",
        due: cells[1] || "",
        feedback: cells[2] || "",
        tags: cells[3] || "",
        href,
      });
    }
  }
  return {
    items,
    rawHint: items.length ? `${items.length} Aufgaben` : "Tabelle geparst, 0 Zeilen",
  };
}

/** Files listing — shape from live call 2026-12-08: { data: FileRow[] }. */
export async function getFiles(
  host: string,
  jar: CookieMap,
  path = "Files",
): Promise<{
  path: string;
  items: Array<{ id: string; name: string; type: string; link: string }>;
  rawCount: number;
}> {
  const r = await iservFetch(host, jar, `/iserv/file/api/list/${encodeURIComponent(path)}`);
  if (r.status >= 400) throw new Error(`files HTTP ${r.status}`);
  const j = assertJson(r.text, "files list") as {
    data?: Array<{
      id?: string;
      name?: { text?: string; link?: string };
      type?: { id?: string; display?: string };
    }>;
  };
  const rows = j.data ?? [];
  const items = rows.map((row) => ({
    id: row.id || "",
    name: row.name?.text || "",
    type: row.type?.id || row.type?.display || "",
    link: row.name?.link || "",
  }));
  return { path, items, rawCount: rows.length };
}

export { iservFetch };
