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
