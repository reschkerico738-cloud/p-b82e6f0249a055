/** Shared Env + types for the IServ Worker. */

export interface Env {
  ASSETS: Fetcher;
  SESSION: KVNamespace;
  ISERV_HOST: string;
  ISERV_USER: string;
  ISERV_PASS: string;
  PAGE_PASSWORD: string;
  /** HMAC-Schlüssel für das Gate-Cookie (wrangler secret put GATE_SECRET). */
  GATE_SECRET: string;
  UNLOCK_LIMITER: DurableObjectNamespace<import("./rateLimiter").UnlockLimiter>;
}

export type CookieMap = Record<string, string>;

export interface StoredSession {
  cookies: CookieMap;
  /** Unix ms when we last refreshed the IServ session. */
  refreshedAt: number;
  username: string;
}

export interface LoginResult {
  ok: boolean;
  twoFactor?: boolean;
  error?: string;
  cookies?: CookieMap;
  finalUrl?: string;
  steps?: Array<{ step: string; code: number; url: string }>;
}

export interface Address {
  host?: string;
  mailbox?: string;
  bare_address?: string;
  personal?: string | null;
}

export interface MailItem {
  date: string;
  id: { accountId: string; mailboxId: string; uid: number };
  mailboxInfo?: { name: string; path: string; type: string };
  from: Address[];
  to: Address[];
  subject: string;
  size: number;
  attachmentCount: number;
  tags: string[];
  read: boolean;
  flagged: boolean;
  answered: boolean;
  forwarded: boolean;
  messageId?: string;
}

export interface NotificationItem {
  id: number;
  title: string;
  content?: string;
  message?: string;
  url?: string;
  icon?: string;
  date?: string;
  type?: string;
}

export interface CalendarEventSource {
  label: string;
  id: string;
  subscription: boolean;
  color: string;
  textColor: string;
  url: string;
  type: string;
  droppable: boolean;
}
