# PGA ESPORTS — Cloudflare Permanent Free Host

Public link sirf ek: **https://pgaesports.pages.dev**
Card/billing kabhi nahi. Render purana wala backup hai, use chhuna nahi.

## Kaise chalta hai
- `pages/` = Cloudflare Pages project `pgaesports` (static site, unlimited bandwidth free).
  `pages/functions/api/[[path]].js` har `/api/*` request (chat/notification/call
  WebSocket samet) peeche wale Worker ko bhejta hai.
- Peeche wala Worker `pgaesports-api` (internal, player ko iska link nahi milta):
  ek Durable Object (SQLite-backed, free plan) pura original v0.69 `server.js`
  logic chalata hai — koi feature/box/button nahi hata.
- Data permanent **Turso** database me hi hai (wahi purana). DO ki apni SQLite
  mirror hai; har write Turso journal hota hai, startup par restore hota hai.
- Polling band: chat/notification/call/ban/badge **WebSocket push** se turant
  aata hai, poll sirf 20–25 second fallback hai (100k requests/day free limit).
- `source/` me original v0.69 files, `scripts/build.mjs` unse
  `src/server-core.js` + `public/index.html` banata hai. Haath se generated
  file edit mat karo — source badlo, `bun scripts/build.mjs` chalao.

## Deploy — Cloudflare dashboard Git integration (recommended)
Code GitHub repo `boltmakerr-oss/pga-esports` ke `cloudflare/` folder me hai.
Binary assets (eagle.jpg, arena.webp, bermuda.mp3, welcome.mp3) repo root me
hain; build step `node scripts/copy-assets.mjs` unhe `cloudflare/public/` me
copy karta hai (welcome-voice.mp3 base64 text se decode hota hai). Isliye
build command me ye step zaroor rakho, warna tasveer/awaaz gayab hogi.

**1) Peeche wala Worker `pgaesports-api`** (pehle ye, Pages ispar depend hai):
Workers & Pages → Create → Worker → Connect to Git → repo `pga-esports` →
- Root directory: `cloudflare`
- Build command: `node scripts/copy-assets.mjs`
- Deploy command: `npx wrangler deploy`
- Production branch: `main`
Deploy ke baad Worker → Settings → Variables and Secrets me ye secrets lagao
(value Render dashboard → pga-esports → Environment se, ya Turso/Brevo
dashboard se nayi banao — chat/file me kabhi mat likho):
`TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `PGA_BREVO_API_KEY`, `PGA_OTP_FROM`

**2) Public Pages project `pgaesports`** (= https://pgaesports.pages.dev):
Workers & Pages → Create → Pages → Connect to Git → repo `pga-esports` →
- Project name: `pgaesports` (available na ho to ruk kar Abdullah se puchho)
- Production branch: `main`
- Root directory: `cloudflare/pages`
- Build command: `node ../scripts/copy-assets.mjs`
- Build output directory: `../public`
- Functions `cloudflare/pages/functions/` se apne aap uthte hain;
  Durable Object binding `pages/wrangler.toml` me hai (script_name
  `pgaesports-api`), isliye Worker pehle deploy hona chahiye.

**3) Live check:** https://pgaesports.pages.dev kholo, login/booking/chat/call
dono account + admin se check karo. Purana data (Deadly #10001) dikhna chahiye.

## Deploy — haath se (wrangler CLI, backup tareeka)
Pehle Cloudflare login: `wrangler login` (browser khulega, boltmakerr@gmail.com
Google login, koi card nahi). Ya API token: dashboard → My Profile → API Tokens
→ "Edit Cloudflare Workers" template, phir `CLOUDFLARE_API_TOKEN=...` env.

1. Build: `bun scripts/build.mjs`
2. Worker deploy: `wrangler deploy`  (pgaesports-api + Durable Object banega)
3. Secrets lagao (value Render dashboard → pga-esports → Environment se milegi,
   ya Turso/Brevo dashboard se nayi banao — chat/file me kabhi mat likho):
   - `wrangler secret put TURSO_DATABASE_URL`
   - `wrangler secret put TURSO_AUTH_TOKEN`
   - `wrangler secret put PGA_BREVO_API_KEY`
   - `wrangler secret put PGA_OTP_FROM`  (boltmakerr@gmail.com)
4. Pages deploy: `cd pages && wrangler pages deploy ../public --project-name pgaesports`
   (project naam `pgaesports` available hona chahiye; na ho to ruk kar Abdullah
   se puchho, dusra naam khud mat chuno.)
5. Live check: https://pgaesports.pages.dev kholo, login/booking/chat/call
   dono account + admin se check karo. Purana data (Deadly #10001) dikhna chahiye.

## Local test
```
printf 'PGA_OWNER_PASSWORD="<local-demo-password>"\n' > .dev.vars
wrangler dev --port 8787 --persist-to /tmp/pga-cf-state
node test/api-test.mjs     # 2 player + admin, saare bade flow
node test/ui-test.mjs      # button/box count + script syntax + click smoke
```
Note: wrangler Bun se mat chalao (fetch proxy bug), Node se chalao.
Local test live Turso ko nahi chhuta (secret nahi = local demo data).

## Dhyaan
- `.dev.vars` aur secret values kabhi git/chat me nahi.
- Free limit: Workers 100,000 requests/day, Durable Objects 100,000/day.
  Push ki wajah se normal use iske andar rahega; bahut zyada player ek saath
  aayein to pehle chat/call slow ho sakta hai, paisa kabhi nahi katega
  (card hi nahi laga).
- Update karna ho: source/ me naya server/index rakho → build → test →
  `wrangler deploy` + Pages deploy. Data Turso me safe rahega.
