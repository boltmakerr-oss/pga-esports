# PGA ESPORTS Website — Deploy Guide (Hinglish)

Ye proper website package hai: frontend + backend + database.
Ek link milega, sab bande wahi se signup/booking karenge, data server par save hoga, admin panel live chalega.

## Package me kya hai
- `server.js` — backend (Node 22, koi extra install nahi chahiye)
- `public/index.html` — website (eagle logo, FREE MATCH booking, AI support)
- `public/eagle.jpg`, `public/arena.webp`, `public/bermuda.mp3`, `public/welcome-voice.mp3` — tumhara logo, arena background, music + welcome voice (alag files, page halka aur fast load hota hai)
- `render.yaml` — Render deploy setting
- Database: SQLite file (`DB_PATH`)

## Features
- Signup: Game UID + Gmail (dono ek baar hi register honge, duplicate band)
- Login: UID + password, ek baar login = logout tak yaad
- Password hashed save hota hai, plain text kabhi nahi
- Signup par Recovery Code milta hai — password bhoolne par AI chat se reset
- FREE MATCH 12 slot × 4 = 48, slot book hote hi sabko BOOKED dikhega
- Room ID/password + Room QR code sirf booked team ko, match se 10 minute pehle khulega. Note: chaaro bande group me rehkar join karein
- Admin: eagle logo par 5 tap, Owner Admin ID `PGA-OWNER-01` server par pehle se set hai (password Strider ne alag se diya hai, is file/ZIP me plain password nahi hai). Owner total max 4 admin bana sakta hai (Owner + 3), 5th nahi banega. Har admin apni Admin ID + password se login karega; ek device par login update ke baad bhi rahega, logout tak dobara password nahi mangega
- Admin me: booked squads, room/time/QR set, Account History search, ban (reason + timer) / freeze / unban, support board (player UID se message, reply seedha player chat me), FPS
- Social customer ko hide hai

## Deploy — Render (free) step by step
1. render.com par jao, Google se free account banao (ye tumhe khud karna hai, main tumhara account nahi bana sakta).
2. Is package ko GitHub par upload karo (github.com free account, naya repository, saari files upload), YA Render me "New Web Service" → GitHub repo connect karo.
3. Settings: Runtime Node, Build Command khali/`echo ok`, Start Command: `node server.js`
4. Environment variables: `NODE_VERSION=22`
5. Deploy dabao. 2-3 minute me link milega jaisa `pga-esports.onrender.com`
6. Link kholo, eagle logo par 5 tap karke Owner Admin ID `PGA-OWNER-01` + Strider ka diya password dalo. Password kahi safe likh kar rakho, kisi ko mat do.

## Sach wali baatein (zaroor padho)
- **Free hosting so jati hai:** Render free par 15 minute koi na aaye to site so jati hai, pehla banda aane par 30-60 second me jaagti hai. 24 ghante bina soye chahiye to paid plan lagega.
- **Data permanent karna (FREE, card nahi lagta):** Render free disk redeploy par ud jati hai, isliye code me free **Turso** database support lag gaya hai. Ek baar setup kar do, fir har update me account/login/admin/ban history safe rahegi, login banda seedha profile khulega bina password:
  1. turso.tech par free account banao (GitHub/Google login).
  2. "Create Database" → naam `pga-esports` → ban jayega.
  3. Database page se **URL** (`libsql://...`) copy karo aur **Create Token** se token banao.
  4. Render dashboard → pga-esports service → Environment → do env vars dalo: `TURSO_DATABASE_URL` = wo URL, `TURSO_AUTH_TOKEN` = wo token. Save karte hi redeploy hoga.
  5. Website kholo → admin panel → Settings → "DATA SAFETY" box me **✅ Permanent database ON** dikhna chahiye.
  - ⚠️ Order dhyan se: pehle ye naya code upload/deploy karo, admin Settings se **Backup Download** kar lo, fir Turso env dalo. Agar redeploy ke baad purane account na dikhe to wahi backup file **Backup Restore** se dal do — sab wapas aa jayega aur permanent DB me chala jayega.
  - Banned banda login karega to "account exist nahi" nahi, **🚫 ACCOUNT BANNED + reason + kitne din bache** dikhega.
- Gmail par asli OTP email abhi nahi jata; Recovery Code + admin approval chalta hai. Email service jodne par Gmail code live hoga.
- Apna domain (jaise pgaesports.com) baad me Render Settings → Custom Domain se jud jayega, domain kharidna padega.

## Local test (PC par)
Node 22 install karo, fir: `node server.js` → browser me `http://localhost:3000`

## Env vars
- `PORT` — hosting khud deta hai
- `PGA_OWNER_PASSWORD` — optional: set karne par owner password wahi ho jayega (secret rakho, GitHub par mat likho)
- `DB_PATH` — database file ki jagah (default `./data/pga.db`)

## Gmail OTP (optional)
Gmail code bhejne ke liye Render Environment me `PGA_RESEND_API_KEY` + `PGA_OTP_FROM` (verified sender) set karo. Bina iske site sach bolegi ki email sending ON nahi hai — Recovery Code + Admin Approval kaam karte rahenge, koi fake OTP nahi jayega.

## One-time reset 2026-12-14
Is update ke pehle live start par sab player account/tournament data ek baar saaf hoga, admin panel/admins bachege, ek FREE MATCH (time not set) rahega. Marker save hone ke baad dobara reset nahi hoga.
