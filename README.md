# Static worker app

Private personal dashboard behind a page password. Secrets are set with `wrangler secret put` and never committed.

## Local

```bash
npm install
cp .dev.vars.example .dev.vars
npm run dev
```

## Deploy

```bash
npx wrangler kv namespace create SESSION
# put the id into wrangler.toml
npx wrangler secret put ISERV_USER
npx wrangler secret put ISERV_PASS
npx wrangler secret put PAGE_PASSWORD
npm run deploy
```

`.dev.vars` and `samples/` are gitignored.

## Gate-Secret
`GATE_SECRET` (32 Byte Hex) signiert das Gate-Cookie per HMAC-SHA256 (7 Tage gültig). Setzen mit `npx wrangler secret put GATE_SECRET`; Rotation widerruft alle Cookies. Unlock: max. 5 Fehlversuche / 15 Min pro Client (IPv6 als /64), global max. 200 (nur Notbremse gegen Floods; Durable Object UnlockLimiter), danach 429.
