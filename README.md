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
- Room ID/password sirf booked team ko, match se 10 minute pehle khulega
- Admin: eagle logo par 5 tap, pehla admin tum khud banaoge, max 3 admin
- Admin me: booked squads, room/time set, Account History search, ban/freeze/unban, FPS
- Social customer ko hide hai

## Deploy — Render (free) step by step
1. render.com par jao, Google se free account banao (ye tumhe khud karna hai, main tumhara account nahi bana sakta).
2. Is package ko GitHub par upload karo (github.com free account, naya repository, saari files upload), YA Render me "New Web Service" → GitHub repo connect karo.
3. Settings: Runtime Node, Build Command khali/`echo ok`, Start Command: `node server.js`
4. Environment variables: `NODE_VERSION=22`
5. Deploy dabao. 2-3 minute me link milega jaisa `pga-esports.onrender.com`
6. Link kholo, eagle logo par 5 tap karke apna pehla Admin ID/password banao. Ye password sirf tumhe pata hoga, kahi likh kar rakho.

## Sach wali baatein (zaroor padho)
- **Free hosting so jati hai:** Render free par 15 minute koi na aaye to site so jati hai, pehla banda aane par 30-60 second me jaagti hai. 24 ghante bina soye chahiye to paid plan lagega.
- **Free database reset ho sakta hai:** Free plan me disk permanent nahi hoti, redeploy/restart par SQLite data ud sakta hai. Asli launch se pehle ya to Render paid disk lo, ya free Postgres database (Neon/Supabase) jodo — uske liye code me chhota change lagega, Strider ko bolo kar dega.
- Gmail par asli OTP email abhi nahi jata; Recovery Code + admin approval chalta hai. Email service jodne par Gmail code live hoga.
- Apna domain (jaise pgaesports.com) baad me Render Settings → Custom Domain se jud jayega, domain kharidna padega.

## Local test (PC par)
Node 22 install karo, fir: `node server.js` → browser me `http://localhost:3000`

## Env vars
- `PORT` — hosting khud deta hai
- `DB_PATH` — database file ki jagah (default `./data/pga.db`)
