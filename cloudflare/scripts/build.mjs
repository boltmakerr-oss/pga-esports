// PGA ESPORTS Cloudflare build: original v0.69 server.js ko bina feature badle
// Durable Object ke andar chalane layak factory me badalta hai + index.html me
// sirf polling->push fallback tabdeeli karta hai. UI/feature/text same rehta hai.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let s = readFileSync(join(root, 'source/server-v0.69.js'), 'utf8');

const must = (from, to, label) => {
  if (!s.includes(from)) throw new Error('build replace fail: ' + label);
  s = s.split(from).join(to);
};
// 1) Node requires -> factory params (shims worker.js deta hai)
must("const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto'),zlib=require('zlib');\nconst {DatabaseSync}=require('node:sqlite');",
     '/* Cloudflare: http/fs/path/crypto/zlib/DatabaseSync shims factory se aate hain */', 'requires');
// 1b) DO duration fix: ghante wala setInterval DO ko hibernate nahi hone
// deta tha, free duration quota jal jati thi. Cleanup ab worker throttled bulata hai.
must("setInterval(()=>{try{const cut7", "globalThis.__pgaCleanup=()=>{try{const cut7", 'cleanup interval hatao');
must("},3600000).unref();", "};", 'cleanup interval band');
// 2) public-state leak strip: blueTick/verified/block moderation keys bahar nahi
must("delete r.blockCall;delete r.blockChat;if(r.pfp&&r.pfp.length>250000)r.pfp='';",
     "delete r.blockCall;delete r.blockChat;delete r.blueTick;delete r.verified;delete r.blockCallUntil;delete r.blockChatUntil;delete r.blockCallPermanent;delete r.blockChatPermanent;if(r.pfp&&r.pfp.length>120000)r.pfp='';",
     'public-state strip');
// 2b) Turso restore pura hone tak pehla request ruke (data race na ho)
must("initDb().catch(e=>console.error('initDb',e)).finally(()=>{",
     "const __pgaInitPromise=initDb().catch(e=>console.error('initDb',e));__pgaInitPromise.finally(()=>{",
     'init promise');
// 2c) Turso restore safety: restore fail ho to journal BAND + factory reset
// band — fresh seed galti se Turso ka purana data kabhi overwrite/delete na kare
must("let journal=[],journalOn=false,flushing=false,flushTimer=null;",
     "let journal=[],journalOn=false,flushing=false,flushTimer=null,tursoRestoreOk=false;",
     'turso restore flag');
must("  }catch(e){console.error('Turso init fail, local DB se chal raha hai:',e.message)}",
     "   tursoRestoreOk=true;\n  }catch(e){console.error('Turso init fail, local DB se chal raha hai, journal BAND hai taaki purana data na ude:',e.message)}",
     'turso restore ok flag');
must(" journalOn=true;\n dedupeAccounts();",
     " journalOn=!TURSO_ON||tursoRestoreOk;\n dedupeAccounts();",
     'journal sirf restore ok par');
must("function factoryReset(force){\n const done=",
     "function factoryReset(force){\n if(!force&&TURSO_ON&&!tursoRestoreOk)return false; /* restore fail = reset kabhi nahi */\n const done=",
     'factory reset guard');
// 2d) presence heartbeat slow poll ke hisab se: window 12s -> 3min,
// admin chat presence expiry 6s -> 3min (ring/connected feel waisa hi)
must("if(nowMs-ts<12000)return true", "if(nowMs-ts<180000)return true", 'presence window');
must("global.__pgaAdminPresence[uid]=Date.now()+6000",
     "global.__pgaAdminPresence[uid]=Date.now()+180000", 'admin presence expiry');

// 2e) ANALYTICS + SPONSOR AD (daily report, halki request):
// din ke counter Turso journal me, purana data untouched. AdSense/AdMob nahi,
// sirf admin ka apna sponsor banner (khaali = jagah hide).
must("const TABLES=['match_records','call_history','accounts','admins','matches','settings','sessions','admin_sessions','bookings','tickets','records','reset_requests','clips','notifications','proofs','otp_codes'];",
     "const TABLES=['match_records','call_history','accounts','admins','matches','settings','sessions','admin_sessions','bookings','tickets','records','reset_requests','clips','notifications','proofs','otp_codes','analytics_daily','analytics_seen'];",
     'analytics tables list');
must("CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY,v TEXT);",
     "CREATE TABLE IF NOT EXISTS analytics_daily(day TEXT PRIMARY KEY,visits INTEGER DEFAULT 0,uniques INTEGER DEFAULT 0,signups INTEGER DEFAULT 0,logins INTEGER DEFAULT 0,bookings INTEGER DEFAULT 0,duration_sec INTEGER DEFAULT 0,duration_count INTEGER DEFAULT 0,ad_impressions INTEGER DEFAULT 0,ad_clicks INTEGER DEFAULT 0);CREATE TABLE IF NOT EXISTS analytics_seen(day TEXT,device TEXT,ad_count INTEGER DEFAULT 0,PRIMARY KEY(day,device));CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY,v TEXT);",
     'analytics local schema');
must("`CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY,v TEXT)`,",
     "`CREATE TABLE IF NOT EXISTS analytics_daily(day TEXT PRIMARY KEY,visits INTEGER DEFAULT 0,uniques INTEGER DEFAULT 0,signups INTEGER DEFAULT 0,logins INTEGER DEFAULT 0,bookings INTEGER DEFAULT 0,duration_sec INTEGER DEFAULT 0,duration_count INTEGER DEFAULT 0,ad_impressions INTEGER DEFAULT 0,ad_clicks INTEGER DEFAULT 0)`,`CREATE TABLE IF NOT EXISTS analytics_seen(day TEXT,device TEXT,ad_count INTEGER DEFAULT 0,PRIMARY KEY(day,device))`,`CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY,v TEXT)`,",
     'analytics turso schema');
must("const setSet=(k,v)=>db.prepare('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k,String(v));",
     `const setSet=(k,v)=>db.prepare('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k,String(v));
const pgaDay=()=>new Date(Date.now()+19800000).toISOString().slice(0,10); /* IST din */
const pgaBump=(col,n)=>{try{db.prepare('INSERT INTO analytics_daily(day,'+col+') VALUES(?,?) ON CONFLICT(day) DO UPDATE SET '+col+'=COALESCE('+col+',0)+excluded.'+col).run(pgaDay(),n||1)}catch(e){}};
const pgaToday=()=>{const r=db.prepare('SELECT * FROM analytics_daily WHERE day=?').get(pgaDay())||{day:pgaDay()};
 return {day:pgaDay(),visits:r.visits||0,uniques:r.uniques||0,signups:r.signups||0,logins:r.logins||0,
  bookings:r.bookings||0,avgDurationSec:r.duration_count?Math.round((r.duration_sec||0)/r.duration_count):0,
  durationCount:r.duration_count||0,adImpressions:r.ad_impressions||0,adClicks:r.ad_clicks||0}};
const pgaSponsor=()=>({image:getSet('sponsor_image',''),link:getSet('sponsor_link','')});
const pgaAdsAll=()=>{try{const a=JSON.parse(getSet('ads_json','[]'));if(Array.isArray(a)&&a.length)return a}catch(e){}
 const sp=pgaSponsor();return sp.image&&sp.link?[{id:'ad-1',type:'image',media:[sp.image],link:sp.link,start:'',end:'',active:true}]:[]};
const pgaAdsAuto=()=>getSet('ads_auto','1')!=='0';
const pgaAdsLive=()=>{const nowMs=Date.now();
 let live=pgaAdsAll().filter(a=>a&&a.active!==false&&a.link&&a.media&&a.media.length
   &&(!a.start||Date.parse(a.start)<=nowMs)&&(!a.end||Date.parse(a.end)>=nowMs));
 if(pgaAdsAuto()&&live.length>1){const k=Math.floor(nowMs/3600000)%live.length;
   live=live.slice(k).concat(live.slice(0,k));}
 return live};`,
     'analytics helpers');
// signup/login/booking din ke counter (asal success par hi)
must("return send(res,200,{token:t,account:pub(db.prepare('SELECT * FROM accounts WHERE id=?').get(r.lastInsertRowid))}); /* recovery code hata — Gmail OTP */",
     "pgaBump('signups');return send(res,200,{token:t,account:pub(db.prepare('SELECT * FROM accounts WHERE id=?').get(r.lastInsertRowid))}); /* recovery code hata — Gmail OTP */",
     'signup counter');
must("const t=tok();db.prepare('INSERT INTO sessions(token,account_id,created) VALUES(?,?,?)').run(t,a.id,now());\n   return send(res,200,{token:t,account:pub(a)});",
     "const t=tok();db.prepare('INSERT INTO sessions(token,account_id,created) VALUES(?,?,?)').run(t,a.id,now());pgaBump('logins');\n   return send(res,200,{token:t,account:pub(a)});",
     'login counter');
must("return send(res,200,{ok:true,matchId:m.id,slot,team:b.team});",
     "pgaBump('bookings');return send(res,200,{ok:true,matchId:m.id,slot,team:b.team});",
     'booking counter');
// analytics + sponsor endpoints (public-state se pehle)
must("if(p==='/api/public-state'){settleEndedBookings();",
     `if(p==='/api/analytics/visit'&&req.method==='POST'){
   const dev=String(b.deviceId||'').slice(0,80);
   if(!rateWin('visit:'+(dev||req.socket.remoteAddress||'x'),300,86400000)){
     pgaBump('visits');
     if(dev){const seen=db.prepare('INSERT OR IGNORE INTO analytics_seen(day,device) VALUES(?,?)').run(pgaDay(),dev);
       if(seen.changes>0)pgaBump('uniques');}}
   const seenRow=dev?db.prepare('SELECT ad_count FROM analytics_seen WHERE day=? AND device=?').get(pgaDay(),dev):null;
   return send(res,200,{ok:true,ad:pgaSponsor(),ads:pgaAdsLive(),adCountToday:(seenRow&&seenRow.ad_count)||0});}
  if(p==='/api/analytics/exit'&&req.method==='POST'){
   const sec=Math.max(0,Math.min(86400,Math.round(Number(b.seconds)||0)));
   if(sec>0){pgaBump('duration_sec',sec);pgaBump('duration_count');}
   return send(res,200,{ok:true});}
  if(p==='/api/analytics/ad'&&req.method==='POST'){
   const n=Math.max(1,Math.min(50,parseInt(b.count)||1));
   if(b.type==='impression'){pgaBump('ad_impressions',n);
     const dev=String(b.deviceId||'').slice(0,80);
     if(dev){db.prepare('INSERT INTO analytics_seen(day,device,ad_count) VALUES(?,?,?) ON CONFLICT(day,device) DO UPDATE SET ad_count=COALESCE(ad_count,0)+excluded.ad_count').run(pgaDay(),dev,n);}}
   else if(b.type==='click')pgaBump('ad_clicks',n);
   return send(res,200,{ok:true});}
  if(p==='/api/admin/analytics'){
   if(!adminAuth(req))return send(res,401,{error:'Admin login required'});
   const days=Math.max(1,Math.min(30,parseInt(u.searchParams.get('days'))||7));
   const rows=db.prepare('SELECT * FROM analytics_daily ORDER BY day DESC LIMIT ?').all(days)
     .map(r=>({day:r.day,visits:r.visits||0,uniques:r.uniques||0,signups:r.signups||0,
       logins:r.logins||0,bookings:r.bookings||0,
       avgDurationSec:r.duration_count?Math.round((r.duration_sec||0)/r.duration_count):0,
       adImpressions:r.ad_impressions||0,adClicks:r.ad_clicks||0}));
   return send(res,200,{today:pgaToday(),days:rows,sponsor:pgaSponsor(),ads:pgaAdsAll(),adsAuto:pgaAdsAuto()});}
  if(p==='/api/admin/ads'&&req.method==='POST'){
   if(!adminAuth(req))return send(res,401,{error:'Admin login required'});
   const list=Array.isArray(b.ads)?b.ads.slice(0,20):[];
   for(const a of list){
     if(!['image','video','carousel'].includes(a.type))return send(res,400,{error:'Ad type image/video/carousel hona chahiye'});
     if(!Array.isArray(a.media)||!a.media.length||a.media.length>6)return send(res,400,{error:'Ad me 1-6 photo/video do'});
     for(const m of a.media){if(!/^(data:(image|video)\\/|https:\\/\\/)/.test(String(m)))return send(res,400,{error:'Ad photo/video https link ya upload do'});
       if(String(m).length>2000000)return send(res,400,{error:'Ad file bahut badi hai, chhoti do'});}
     if(!/^https:\\/\\//.test(String(a.link||'')))return send(res,400,{error:'Ad link https:// se shuru hona chahiye'});
     if(a.start&&a.end&&Date.parse(a.end)<=Date.parse(a.start))return send(res,400,{error:'Ad end time start ke baad hona chahiye'});}
   setSet('ads_json',JSON.stringify(list));
   if(b.auto!==undefined)setSet('ads_auto',b.auto?'1':'0');
   return send(res,200,{ok:true,ads:pgaAdsAll(),adsAuto:pgaAdsAuto()});}
  if(p==='/api/admin/sponsor'&&req.method==='POST'){
   if(!adminAuth(req))return send(res,401,{error:'Admin login required'});
   const image=String(b.image||''),link=String(b.link||'').trim();
   if(image&&!/^(data:image\\/|https:\\/\\/)/.test(image))return send(res,400,{error:'Sponsor image URL ya photo do'});
   if(image.length>2000000)return send(res,400,{error:'Sponsor photo bahut badi hai, chhoti photo do'});
   if(link&&!/^https:\\/\\//.test(link))return send(res,400,{error:'Sponsor link https:// se shuru hona chahiye'});
   setSet('sponsor_image',image);setSet('sponsor_link',link);
   return send(res,200,{ok:true,sponsor:pgaSponsor()});}
  if(p==='/api/public-state'){settleEndedBookings();`,
     'analytics endpoints');
// admin stats me aaj ke number
must("emailOtp:!!(((process.env.PGA_RESEND_API_KEY",
     "analytics:pgaToday(),emailOtp:!!(((process.env.PGA_RESEND_API_KEY",
     'stats analytics');

// 2f) BANNER 7-DAY LOCK (audit 2026-12-16: PFP par lock tha, banner par nahi)
must("'ALTER TABLE accounts ADD COLUMN banner TEXT',",
     "'ALTER TABLE accounts ADD COLUMN banner TEXT','ALTER TABLE accounts ADD COLUMN banner_at TEXT',",
     'banner_at local column');
must("`ALTER TABLE accounts ADD COLUMN banner TEXT`,",
     "`ALTER TABLE accounts ADD COLUMN banner TEXT`,`ALTER TABLE accounts ADD COLUMN banner_at TEXT`,",
     'banner_at turso column');
must("db.prepare('UPDATE accounts SET banner=? WHERE id=?').run(d||null,a.id);",
     "if(a.banner&&a.banner_at&&a.banner!==d&&Date.now()-new Date(a.banner_at).getTime()<7*86400000)return send(res,403,{error:'Banner can be changed once in 7 days'});db.prepare('UPDATE accounts SET banner=?,banner_at=? WHERE id=?').run(d||null,now(),a.id);",
     'banner 7-day lock');

// 2g) SQUAD XP SIRF REGISTERED KO (Abdullah 2026-12-16): booking +50 aur
// Live End +100/Total Match +1 captain ke saath squad ke har REGISTERED
// player ko ek-ek baar; UNREGISTERED ko bilkul nahi. Cancel/admin-delete
// par sab registered se wapas. counted flag repeat rokta hai.
must("function pubMatchRecord(r){",
     `function squadRegIds(players,captainId){const ids=new Set();
 if(captainId)ids.add(captainId);
 let pl=players;if(typeof pl==='string'){try{pl=JSON.parse(pl||'[]')}catch{pl=[]}}
 for(const x of (pl||[])){const a=regAccByUid(x&&x.uid);if(a)ids.add(a.id)}
 return [...ids]}
function pubMatchRecord(r){`,
     'squad registered ids helper');
must("db.prepare('UPDATE accounts SET xp=COALESCE(xp,0)+50 WHERE id=?').run(a.id); /* +50 XP ek baar; Total Match Live End par settleEndedBookings se */",
     "for(const rid of squadRegIds(norm,a.id))db.prepare('UPDATE accounts SET xp=COALESCE(xp,0)+50 WHERE id=?').run(rid); /* +50 XP squad ke registered sab ko ek baar, unregistered ko nahi */",
     'booking xp registered squad');
must("const rows=db.prepare('SELECT bk.id,bk.captain_id,m.name,m.match_time,m.opts FROM bookings bk JOIN matches m ON m.id=bk.match_id WHERE COALESCE(bk.counted,0)=0').all();",
     "const rows=db.prepare('SELECT bk.id,bk.captain_id,bk.players,m.name,m.match_time,m.opts FROM bookings bk JOIN matches m ON m.id=bk.match_id WHERE COALESCE(bk.counted,0)=0').all();",
     'settle players select');
must(`   db.prepare('UPDATE accounts SET xp=COALESCE(xp,0)+100,matches=COALESCE(matches,0)+1 WHERE id=?').run(r.captain_id);
   const a=db.prepare('SELECT xp,matches FROM accounts WHERE id=?').get(r.captain_id);
   playerNotif(r.captain_id,'🏆 '+r.name+' played! +100 XP boost — Total Matches '+(a?a.matches:1)+', Level '+(Math.floor(Math.sqrt(((a&&a.xp)||0)/100))+1)+'.','winner');`,
     `   for(const rid of squadRegIds(r.players,r.captain_id)){
    db.prepare('UPDATE accounts SET xp=COALESCE(xp,0)+100,matches=COALESCE(matches,0)+1 WHERE id=?').run(rid);
    const a=db.prepare('SELECT xp,matches FROM accounts WHERE id=?').get(rid);
    playerNotif(rid,'🏆 '+r.name+' played! +100 XP boost — Total Matches '+(a?a.matches:1)+', Level '+(Math.floor(Math.sqrt(((a&&a.xp)||0)/100))+1)+'.','winner');}`,
     'live end xp registered squad');
must("const bk0=db.prepare('SELECT counted FROM bookings WHERE match_id=? AND captain_id=?').get(m.id,a.id);",
     "const bk0=db.prepare('SELECT counted,players FROM bookings WHERE match_id=? AND captain_id=?').get(m.id,a.id);",
     'cancel players select');
must("if(r.changes){db.prepare('UPDATE accounts SET xp=MAX(0,xp-?),matches=MAX(0,matches-?) WHERE id=?').run(bk0&&bk0.counted?150:50,bk0&&bk0.counted?1:0,a.id);",
     "if(r.changes){for(const rid of squadRegIds(bk0&&bk0.players,a.id))db.prepare('UPDATE accounts SET xp=MAX(0,xp-?),matches=MAX(0,matches-?) WHERE id=?').run(bk0&&bk0.counted?150:50,bk0&&bk0.counted?1:0,rid);",
     'cancel xp wapas registered squad');
must("if(r.changes&&bk)db.prepare('UPDATE accounts SET xp=MAX(0,xp-?),matches=MAX(0,matches-?) WHERE id=?').run(bk.counted?150:50,bk.counted?1:0,bk.captain_id);",
     "if(r.changes&&bk)for(const rid of squadRegIds(bk.players,bk.captain_id))db.prepare('UPDATE accounts SET xp=MAX(0,xp-?),matches=MAX(0,matches-?) WHERE id=?').run(bk.counted?150:50,bk.counted?1:0,rid);",
     'admin delete xp wapas registered squad');

// 2h) NAAM+KILL SE AUTOMATIC XP (Abdullah 2026-12-16): Abdullah sirf naam
// aur kill dega, system khud login wale registered account ko dhundhkar XP
// dega + notification bhejega. Ek-ek bande ko select nahi karna. Match
// Record me naam/PGAID/UID/game name teeno se match, ranking screenshot me
// bhi, winner me bhi. Unregistered ko kuch nahi.
must(`     const entriesIn=(Array.isArray(b.entries)?b.entries:[]).slice(0,60)
       .map(x=>({uid:String(x.uid||'').replace(/\\D/g,''),
         kills:Math.max(0,Math.min(60,parseInt(x.kills)||0))}))
       .filter(x=>x.uid);`,
     `     const entriesIn=(Array.isArray(b.entries)?b.entries:[]).slice(0,60)
       .map(x=>({uid:String(x.uid||'').replace(/\\D/g,''),
         name:String(x.name||x.ign||'').trim().slice(0,40),
         pgaid:String(x.pgaid||'').trim(),
         kills:Math.max(0,Math.min(60,parseInt(x.kills)||0))}))
       .filter(x=>x.uid||x.name||x.pgaid);`,
     'record kills naam entry');
must(`      for(const en of entriesIn){
       if(seen.has(en.uid))continue;seen.add(en.uid);
       const a=slotUids.has(en.uid)?regAccByUid(en.uid):null;`,
     `      const slotPlayers=[];pub.slots.forEach(x=>x.players.forEach(p=>slotPlayers.push(p)));
      const nrm=s=>String(s||'').toLowerCase().replace(/[^a-z0-9]/g,'');
      const cor=s=>nrm(s).replace(/\\d+$/,'');
      for(const en of entriesIn){
       /* naam/PGAID/UID/game name se automatic match — select nahi karna */
       let sp=slotPlayers.find(p=>en.uid&&p.uid===en.uid)
         ||slotPlayers.find(p=>en.pgaid&&p.pgaid===en.pgaid)
         ||slotPlayers.find(p=>en.name&&nrm(p.name)===nrm(en.name));
       if(!sp&&en.name&&cor(en.name).length>=3){
         const cand=slotPlayers.filter(p=>cor(p.name)===cor(en.name));
         if(cand.length===1)sp=cand[0];}
       const enUid=sp?sp.uid:en.uid;
       if(seen.has(enUid))continue;seen.add(enUid);
       const a=sp?regAccByUid(sp.uid):null;`,
     'record kills automatic naam match');
must("if(delta!==0||first)playerNotif(a.id,'🏆 '+rec.folder+' ('+rec.title+') — 🎯 '+en.kills+' kills! Leaderboard update ho gaya, total kills '+(after.kills||0)+', Level '+(Math.floor(Math.sqrt((after.xp||0)/100))+1)+'.','winner');",
     "if(delta!==0||first)playerNotif(a.id,'🏆 '+rec.folder+' ('+rec.title+') — 🎯 '+en.kills+' kills, +'+(delta*10+matchBonus*100)+' XP! Leaderboard update ho gaya, total kills '+(after.kills||0)+', total XP '+(after.xp||0)+', Level '+(Math.floor(Math.sqrt((after.xp||0)/100))+1)+'.','winner');",
     'record kills notification me XP');
must(`         let cand=accs.filter(a=>norm(a.name)===nk);
         if(!cand.length&&core(name).length>=3)cand=accs.filter(a=>core(a.name)===core(name));`,
     `         let cand=accs.filter(a=>(pl.uid&&String(a.uid)===String(pl.uid).replace(/\\D/g,''))
           ||(pl.pgaid&&a.pgaid===String(pl.pgaid).trim()));
         if(!cand.length)cand=accs.filter(a=>norm(a.name)===nk||norm(a.ign)===nk);
         if(!cand.length&&core(name).length>=3)cand=accs.filter(a=>core(a.name)===core(name)||core(a.ign)===core(name));`,
     'ranking naam pgaid uid automatic match');
must("for(const pl of players){if(pl.registered===false)continue;const a=db.prepare('SELECT * FROM accounts WHERE uid=? OR pgaid=?').get(String(pl.uid||''),String(pl.pgaid||''));if(a){const k=Math.max(0,Math.min(60,parseInt(pl.kills)||0));db.prepare('UPDATE accounts SET kills=kills+?,wins=wins+1,xp=xp+? WHERE id=?').run(k,100+k*10,a.id)}}",
     "for(const pl of players){if(pl.registered===false)continue;let a=db.prepare('SELECT * FROM accounts WHERE uid=? OR pgaid=?').get(String(pl.uid||'').replace(/\\D/g,'')||'x',String(pl.pgaid||''));if(!a&&pl.name){const nk=String(pl.name).toLowerCase().replace(/[^a-z0-9]/g,'');const cand=db.prepare(\"SELECT * FROM accounts WHERE status='active'\").all().filter(x=>String(x.name||'').toLowerCase().replace(/[^a-z0-9]/g,'')===nk||String(x.ign||'').toLowerCase().replace(/[^a-z0-9]/g,'')===nk);if(cand.length===1)a=cand[0]}if(a){const k=Math.max(0,Math.min(60,parseInt(pl.kills)||0));db.prepare('UPDATE accounts SET kills=kills+?,wins=wins+1,xp=xp+? WHERE id=?').run(k,100+k*10,a.id);const after=db.prepare('SELECT * FROM accounts WHERE id=?').get(a.id);playerNotif(a.id,'🏆 BOOYAH winner! 🎯 '+k+' kills, +'+(100+k*10)+' XP. Total XP '+(after.xp||0)+', Level '+(Math.floor(Math.sqrt((after.xp||0)/100))+1)+'.','winner')}}",
     'winner naam automatic XP notification');
must("for(const rid of squadRegIds(norm,a.id))db.prepare('UPDATE accounts SET xp=COALESCE(xp,0)+50 WHERE id=?').run(rid); /* +50 XP squad ke registered sab ko ek baar, unregistered ko nahi */",
     "for(const rid of squadRegIds(norm,a.id)){db.prepare('UPDATE accounts SET xp=COALESCE(xp,0)+50 WHERE id=?').run(rid);playerNotif(rid,'🎟️ '+m.name+' slot '+slot+' booked — +50 XP! Squad ke registered player ko XP mil gaya.','winner')} /* +50 XP squad ke registered sab ko ek baar, unregistered ko nahi */",
     'booking XP notification registered squad');


// 2f) TEST ADMIN seed (Abdullah order 2026-12-16): Strider ka apna real admin
// test account, daily check/changes ke liye. Password sirf scrypt hash me hai,
// plain password code me nahi. Sirf tab banta hai jab pehle se na ho aur
// max-4 admin rule na toote. Owner admin bilkul nahi chhedta.
must("const MAX_ADMINS=4;",
     "const MAX_ADMINS=4;\nconst TEST_ADMIN_ID='PGA-TEST-ADMIN';\nconst TEST_ADMIN_HASH='9b2e7f51ca79d4ecce5fcd69f9874d6d:e29443375c91544008c6469e3c3f28cc57421886648fe1189d8b3126e7e91587df2c4a494c99b92f0d87dc17217ed4fbdb9f08f9e896dbe4033c26095e23d1a0';\nfunction seedTestAdmin(){try{const ex=db.prepare('SELECT * FROM admins WHERE admin_id=?').get(TEST_ADMIN_ID);if(ex)return;const c=db.prepare('SELECT COUNT(*) c FROM admins').get().c;if(c>=MAX_ADMINS)return;db.prepare('INSERT INTO admins(admin_id,pass,main,created,name) VALUES(?,?,0,?,?)').run(TEST_ADMIN_ID,TEST_ADMIN_HASH,now(),'PGA TEST ADMIN');console.log('Test admin seeded:',TEST_ADMIN_ID)}catch(e){console.error('seedTestAdmin',e)}}",
     'test admin seed define');
must(" seedOwnerAdmin();\n factoryReset(false);",
     " seedOwnerAdmin();seedTestAdmin();\n factoryReset(false);",
     'test admin seed call');

// 2g) OTP EMAIL bada premium design (Abdullah order 2026-12-17): sirf email
// ka design/text, OTP flow/expiry/limit/Brevo sab pehle jaisa. Subject me
// code nahi. Email me clipboard script nahi chalta, isliye code bada
// selectable box me + long-press copy instruction + site kholne ka button.
must("    const mail=key?await fetch('https://api.resend.com/emails'",
`    const otpText='PGA ESPORTS — Password Reset Code\\n\\nYour password reset code is:\\n\\n        '+code+'\\n\\nThis code works for 10 minutes only.\\n\\nHow to use:\\n1. Copy the 6-digit code above.\\n2. Go back to PGA ESPORTS and paste it in the code box.\\n3. Set your new password and log in.\\n\\nNever share this code with anyone. PGA ESPORTS team will never ask for this code in chat, call or message. If you did not ask to reset your password, ignore this email — your account stays safe.\\n\\nPGA ESPORTS — Free practice matches, slot booking and rankings.\\nhttps://pgaesports.pages.dev';
    const otpHtml='<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>'
      +'<body style="margin:0;padding:0;background:#050b1d;font-family:Arial,Helvetica,sans-serif;">'
      +'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#050b1d;padding:28px 12px;"><tr><td align="center">'
      +'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;background:linear-gradient(160deg,#0a1a3f,#071228 60%,#1a0530);border:2px solid #ffb300;border-radius:24px;overflow:hidden;">'
      +'<tr><td align="center" style="padding:36px 24px 8px 24px;"><img src="https://pgaesports.pages.dev/eagle.jpg" width="110" height="110" alt="PGA ESPORTS" style="border-radius:50%;border:3px solid #ffb300;display:block;">'
      +'<div style="color:#ffb300;font-size:42px;font-weight:900;letter-spacing:2px;margin-top:16px;">PGA ESPORTS</div>'
      +'<div style="color:#ffffff;font-size:30px;font-weight:800;margin-top:10px;">🔑 Password Reset Code</div>'
      +'<p style="color:#cfe3ff;font-size:20px;line-height:1.6;margin:18px 6px 0 6px;">Namaste Player! 👋<br>Aapne apna PGA ESPORTS password reset karne ke liye code manga hai.<br>Neeche diya gaya bada code copy karke app/website me paste karo.</p></td></tr>'
      +'<tr><td align="center" style="padding:26px 24px 6px 24px;">'
      +'<div style="background:#020617;border:3px dashed #22d3ee;border-radius:20px;padding:26px 10px;">'
      +'<div style="color:#22d3ee;font-size:17px;font-weight:800;letter-spacing:3px;">YOUR 6-DIGIT CODE</div>'
      +'<div style="color:#ffffff;font-size:64px;font-weight:900;letter-spacing:14px;margin-top:10px;">'+code+'</div>'
      +'<div style="color:#fde68a;font-size:18px;font-weight:700;margin-top:12px;">⏰ Ye code sirf 10 minute ke liye kaam karega</div></div>'
      +'<p style="color:#ffffff;font-size:19px;line-height:1.6;margin:20px 4px 0 4px;">📋 <b>Copy karne ke liye:</b> upar wale bade code par <b>long-press</b> karo, phir <b>Copy</b> dabao.<br>Phir PGA ESPORTS me wapas jaakar code wale box me paste kar do.</p>'
      +'<a href="https://pgaesports.pages.dev" style="display:inline-block;background:linear-gradient(135deg,#ffb300,#ff7a00);color:#1a1200;font-size:24px;font-weight:900;text-decoration:none;padding:18px 38px;border-radius:999px;margin-top:22px;">🦅 Open PGA ESPORTS</a>'
      +'</td></tr>'
      +'<tr><td style="padding:24px 34px 8px 34px;"><div style="color:#ffffff;font-size:21px;font-weight:800;">Kaise use karein?</div>'
      +'<p style="color:#cfe3ff;font-size:19px;line-height:1.7;margin:10px 0 0 0;">1️⃣ Upar wala 6-digit code copy karo.<br>2️⃣ PGA ESPORTS app/website par wapas jao.<br>3️⃣ Code wale box me paste karke <b>Verify Code</b> dabao.<br>4️⃣ Naya password banao aur login karo. 🎉</p></td></tr>'
      +'<tr><td style="padding:16px 24px 30px 24px;"><div style="background:rgba(255,60,60,.14);border:2px solid #ff5c5c;border-radius:16px;padding:18px 20px;">'
      +'<div style="color:#ffb4b4;font-size:20px;font-weight:900;">⚠️ Safety pehle!</div>'
      +'<p style="color:#ffe1e1;font-size:18px;line-height:1.6;margin:8px 0 0 0;">Ye code kisi ke saath share mat karo. PGA ESPORTS team chat, call ya message me kabhi ye code nahi mangegi.<br>Agar aapne password reset nahi manga, to is email ko ignore karo — aapka account bilkul safe hai. 🛡️</p></div>'
      +'<p align="center" style="color:#8fb3e8;font-size:16px;line-height:1.6;margin:24px 0 0 0;">PGA ESPORTS — Free practice matches, slot booking aur rankings 🏆<br><a href="https://pgaesports.pages.dev" style="color:#22d3ee;font-weight:700;">pgaesports.pages.dev</a></p>'
      +'</td></tr></table></td></tr></table></body></html>';
    const mail=key?await fetch('https://api.resend.com/emails'`,
     'OTP email bada design define');
must("        text:'Your PGA ESPORTS password reset code is '+code+'. It works for 10 minutes. Never share this code with anyone.'})})",
     "        text:otpText,html:otpHtml})})",
     'OTP email Resend html');
must("        textContent:'Your PGA ESPORTS password reset code is '+code+'. It works for 10 minutes. Never share this code with anyone.'})});",
     "        textContent:otpText,htmlContent:otpHtml})});",
     'OTP email Brevo html');

// 3) har DB write par push hook (chat/notification/call turant dusri side)
must("st.run=(...args)=>{const r=run(...args);dataVersion++;queueJournal(sql,args,r);return r};",
     "st.run=(...args)=>{const r=run(...args);dataVersion++;queueJournal(sql,args,r);try{if(globalThis.__pgaOnWrite)globalThis.__pgaOnWrite(sql)}catch(e){}return r};",
     'push hook');

const core = `// GENERATED by scripts/build.mjs — haath se edit mat karo. Source: source/server-v0.69.js
export function createPgaServer({ http, fs, path, crypto, zlib, DatabaseSync, env }) {
const process = { env: env || {}, on() {}, exit() {} };
const __dirname = '/';
${s}
return { handler: __pgaHandler, auth, adminAuth, flushJournal, db, initPromise: __pgaInitPromise };
}
`;
// handler capture: http shim createServer(handler) ko __pgaHandler me rakhta hai;
// server.on('upgrade') shim ignore karta hai (WS DO khud handle karta hai).
writeFileSync(join(root, 'src/server-core.js'),
  core.replace('const server=http.createServer(async(req,res)=>{',
               'const __pgaHandler=async(req,res)=>{')
      .replace(/\n\}\);\n\n\/\* v0\.62 SERVER AWAAZ RELAY/,
               '\n};\nconst server=http.createServer(__pgaHandler);\n\n/* v0.62 SERVER AWAAZ RELAY'));
console.log('src/server-core.js written', core.length);

// ---------- index.html: polling fallback slow + push client ----------
let h = readFileSync(join(root, 'source/index-v0.69.html'), 'utf8');
// SMART POLL: WS connected 90-120s, disconnect 20-25s (call 4s), hidden 3min
const reps = [
  ["setInterval(function(){window.__pgaNotifSync()},900)", "window.__pgaPoll(function(){window.__pgaNotifSync()},20000,120000)"],
  ["setInterval(pollMe,900)", "window.__pgaPoll(pollMe,20000,120000)"],
  ["poll();setInterval(poll,700);", "poll();window.__pgaPoll(poll,20000,120000);"],
  ["setInterval(function(){if(!panelOpen)paintBadge()},700)", "setInterval(function(){if(!panelOpen)paintBadge()},25000)"],
  ["var poll=setInterval(function(){if(!document.getElementById('pgaMyChats')){clearInterval(poll);return}load()},450)", "var poll=window.__pgaPoll(function(){if(!document.getElementById('pgaMyChats')){clearInterval(poll);return}load()},20000,90000)"],
  ["setInterval(function(){\n if(!document.hidden&&document.getElementById('pgaThread'))window.__pgaRefreshThread(false);\n},450);", "window.__pgaPoll(function(){\n if(!document.hidden&&document.getElementById('pgaThread'))window.__pgaRefreshThread(false);\n},20000,90000);"],
  ["setInterval(pollReplies,3000)", "window.__pgaPoll(pollReplies,20000,90000)"],
  ["setInterval(function(){pollNotif();pollPresence()},2000)", "window.__pgaPoll(function(){pollNotif();pollPresence()},20000,120000)"],
  ["setInterval(poll,300);poll();", "window.__pgaPoll(poll,4000,90000);poll();document.addEventListener('pga-push-change',function(){poll()});"],
  ["setInterval(presence,1000);presence();", "window.__pgaPoll(presence,20000,90000);presence();"],
  ["setInterval(beat,2000)}", "window.__pgaPoll(beat,20000,90000)}"],
  ["setInterval(function(){if(tok()&&!document.hidden)window.__pgaChatsBadge()},5000)", "window.__pgaPoll(function(){if(tok()&&!document.hidden)window.__pgaChatsBadge()},20000,120000)"],
  ["setInterval(function(){announceNewNotifs(false);paintClientNotifBadge()},900)", "setInterval(function(){announceNewNotifs(false);paintClientNotifBadge()},25000)"],
  ["window.__pgaChatPoll=setInterval(function(){var list=document.getElementById('pgaChatList')", "window.__pgaChatPoll=window.__pgaPoll(function(){var list=document.getElementById('pgaChatList')"],
  ["renderChatList(inp?inp.value:'')}).catch(function(){})},700);", "renderChatList(inp?inp.value:'')}).catch(function(){})},20000,90000);"],
  ["if(poll)clearInterval(poll);poll=setInterval(function(){if(!document.getElementById('waThread')){clearInterval(poll);poll=null;return}refresh()},700);", "if(poll)clearInterval(poll);poll=window.__pgaPoll(function(){if(!document.getElementById('waThread')){clearInterval(poll);poll=null;return}refresh()},20000,90000);"],
  ["setInterval(function(){\n if(!tok()||document.hidden)return;\n fetch('/api/me?lite=1'", "window.__pgaPoll(function(){\n if(!tok()||document.hidden)return;\n fetch('/api/me?lite=1'"],
  ["}).catch(function(){});\n},700);", "}).catch(function(){});\n},20000,120000);"],
  ["setInterval(function(){var m=document.getElementById('adminModal');", "window.__pgaPoll(function(){var m=document.getElementById('adminModal');"],
  ["if(m&&!m.classList.contains('hidden')&&atok())load()},2500);", "if(m&&!m.classList.contains('hidden')&&atok())load()},20000,120000);"],
  ["setInterval(function(){if(adminActive()&&document.getElementById('pgaBlockedList'))loadBlocked()},4000);", "window.__pgaPoll(function(){if(adminActive()&&document.getElementById('pgaBlockedList'))loadBlocked()},20000,120000);"],
  ["setInterval(function(){\n  var panel=$(\"#loginSupportPanel\");", "window.__pgaPoll(function(){\n  var panel=$(\"#loginSupportPanel\");"],
  ["if(window.__lsServerFetch)window.__lsServerFetch();\n},4000);", "if(window.__lsServerFetch)window.__lsServerFetch();\n},20000,90000);"],
  ["setInterval(function(){if(!document.hidden)window.__pgaMePoll()},10000);", "window.__pgaPoll(function(){if(!document.hidden)window.__pgaMePoll()},20000,120000);"],
  ["setInterval(function(){if(!document.hidden)window.__pgaSync()},20000);", "window.__pgaPoll(function(){if(!document.hidden)window.__pgaSync()},20000,120000);"],
  ["syncState();setInterval(function(){if(!document.hidden)syncState()},15000);", "syncState();window.__pgaPoll(function(){if(!document.hidden)syncState()},20000,120000);"],
  ["setInterval(status,15000);", "window.__pgaPoll(status,20000,120000);"],
  ["setInterval(function(){var b=$('autoRecList');if(b&&b.offsetParent!==null)load(false)},20000);", "window.__pgaPoll(function(){var b=$('autoRecList');if(b&&b.offsetParent!==null)load(false)},20000,120000);"],
  ["return api(\"/api/matches\").then(function(r2){applyMatches(r2.matches);\n        enterApp();try{renderAll()}catch(e){}\n        if(window.checkWarningNow)checkWarningNow();});", "enterApp();try{renderAll()}catch(e){}\n        if(window.checkWarningNow)checkWarningNow();"],
];
let applied = 0;
for (const [from, to] of reps) {
  if (h.includes(from)) { h = h.split(from).join(to); applied++; }
  else console.log('WARN index replace not found:', from.slice(0, 70));
}
console.log('index polling replacements applied:', applied, '/', reps.length);

// ---------- public link pgaesports.web.app (Firebase Hosting) ----------
// Page Firebase par khulta hai, API/WebSocket peeche wale Cloudflare Worker
// par jata hai. pages.dev/local par relative hi rehta hai. UI same hai,
// sirf /api wale fetch + WebSocket ka pata badalta hai (sabse pehla script,
// taaki har api() helper aur call audio relay cover ho jaye).
h = h.split('https://pga-esports.onrender.com').join('https://pgaesports.web.app');

const smartPollScript = `<script id="pga-smart-poll">
/* SMART POLL (Cloudflare free limit bachao): WebSocket push connected hai to
   safety poll 90-120s, disconnect ho to 20-25s fallback (call 4s), page
   hidden ho to 3 minute. Chat/notification/call/ban/badge push se turant
   aata hai, isliye feel waisa hi rehta hai. UI/feature kuch nahi badla. */
(function(){'use strict';
window.__pgaWsConnected=false;
var polls=[];
function delayFor(p){if(document.hidden)return 180000;
 if(window.__pgaWsConnected)return p.slow;return p.fast}
function schedule(p){clearTimeout(p.timer);
 p.timer=setTimeout(function(){if(p.stopped)return;
  try{p.fn()}catch(e){}schedule(p)},delayFor(p))}
window.__pgaPoll=function(fn,fast,slow){
 var p={fn:fn,fast:fast,slow:slow||120000,stopped:false,timer:null,
  _stop:function(){p.stopped=true;clearTimeout(p.timer)}};
 polls.push(p);schedule(p);return p};
window.__pgaPollReschedule=function(){polls=polls.filter(function(p){return !p.stopped});
 polls.forEach(schedule)};
var origClear=window.clearInterval;
window.clearInterval=function(id){if(id&&id._stop){id._stop();return}
 return origClear(id)};
document.addEventListener('visibilitychange',function(){
 if(!document.hidden)window.__pgaPollReschedule()});
})();
</script>`;

const apiBaseScript = `<script id="pga-api-base">
/* Public link pgaesports.web.app (Firebase) hai; server Cloudflare Worker par hai.
   Sirf in do hostname par /api fetch + WebSocket Worker par jayega,
   baaki jagah (pages.dev/local) relative hi rahega. UI/feature same hai. */
(function(){'use strict';
var host=location.hostname;
if(host!=='pgaesports.web.app'&&host!=='pgaesports.firebaseapp.com')return;
var API='https://pgaesports-api.boltmakerr.workers.dev';
var WSAPI='wss://pgaesports-api.boltmakerr.workers.dev';
window.__PGA_API_BASE=API;
var origFetch=window.fetch;
window.fetch=function(input,init){
 try{
  if(typeof input==='string'&&input.indexOf('/api/')===0)
   return origFetch.call(window,API+input,init);
  if(typeof input==='string'&&input.indexOf(location.origin+'/api/')===0)
   return origFetch.call(window,API+input.slice(location.origin.length),init);
  if(input&&typeof input==='object'&&input.url){
   var u=new URL(input.url);
   if(u.origin===location.origin&&u.pathname.indexOf('/api/')===0)
    return origFetch.call(window,new Request(API+u.pathname+u.search,input),init);
  }
 }catch(e){}
 return origFetch.call(window,input,init);
};
var OrigWS=window.WebSocket;
function PGAWebSocket(url,protocols){
 var u=String(url);
 var sameWs=(location.protocol==='https:'?'wss://':'ws://')+location.host+'/api/';
 if(u.indexOf(sameWs)===0)u=WSAPI+'/api/'+u.slice(sameWs.length);
 else if(u.indexOf('/api/')===0)u=WSAPI+u;
 return protocols!==undefined?new OrigWS(u,protocols):new OrigWS(u);
}
PGAWebSocket.prototype=OrigWS.prototype;
PGAWebSocket.CONNECTING=OrigWS.CONNECTING;PGAWebSocket.OPEN=OrigWS.OPEN;
PGAWebSocket.CLOSING=OrigWS.CLOSING;PGAWebSocket.CLOSED=OrigWS.CLOSED;
window.WebSocket=PGAWebSocket;
})();
</script>`;
if (!h.includes('<meta charset="utf-8">')) throw new Error('index meta charset nahi mila');
h = h.replace('<meta charset="utf-8">', '<meta charset="utf-8">\n' + smartPollScript + '\n' + apiBaseScript);

// BOX SHAPE CLIP (Abdullah 2026-12-16 screenshot): har box ki photo/banner
// usi gol border line ke shape me kate, chaukor kone border ke bahar kabhi
// na nikle, photo chipkai hui na lage — box ke andar attached lage.
// Shadow/glow box par hi rehta hai (clip-path nahi, warna shadow kat jata).
const boxClipStyle = `<style id="pga-box-clip">
/* admin portal: khula box bhi border ke andar clip (pehle overflow:visible
   tha, isliye AI Board banner ke chaukor kone gol border se bahar the) */
.admin-section-box,.admin-section-box.open,
.admin-box,.admin-box-collapsible,.admin-subbox,.nested-tile,
.admin-panel .card{overflow:hidden!important}
.admin-section-box>.admin-nav-btn{border-radius:inherit}
.admin-section-box.open>.admin-nav-btn{border-radius:16px 16px 0 0}
/* client portal: har card/box/banner wahi shape, kone andar hi katein */
.card,.match-box,.mode,.folder,.free-hero,.page-hero,.hs-slide,
.rank-row,.roombox,.slot,.stat,.auth-card,.modal .sheet,.pga-card,
.clip,.wa-row,.rules,.pga-badge-box{overflow:hidden!important}
.mode .pic{border-radius:16px 16px 0 0}
.match-box .mb-img{border-radius:16px 16px 0 0}
.free-hero>img,.page-hero>img{border-radius:inherit}
.banner-img{border-radius:16px}
.home-slides{overflow:hidden!important;border-radius:22px}
/* ad banner: chhota banner bhi box shape me, kone bahar nahi */
.pga-ad-slot{border-radius:14px;overflow:hidden!important}
.pga-ad-slot a{border-radius:14px;overflow:hidden}
.pga-ad-slot img,.pga-ad-slot video{border-radius:14px}
/* LOGIN CORNER FRAME FIX (Abdullah 2026-12-16 screenshot): cyan corner
   frame page ke saath scroll hokar hil rahe the aur corner par fix nahi
   baith rahe the. Ab auth-bg screen par fixed hai, chaaro corner frame
   screen ke corner par pakke chipke rahenge, scroll par hilenge nahi. */
.auth-bg{position:fixed!important;inset:0!important;left:0!important;right:0!important;width:100%!important;height:100dvh!important;transform:none!important}
.auth-bg .hud{animation:none!important;transform:none!important}
.auth-bg .hud.tl{top:10px!important;left:10px!important}
.auth-bg .hud.tr{top:10px!important;right:10px!important}
.auth-bg .hud.bl{bottom:10px!important;left:10px!important}
.auth-bg .hud.br{bottom:10px!important;right:10px!important}
@media(min-width:900px){
.auth-bg .hud.tl{top:18px!important;left:18px!important}
.auth-bg .hud.tr{top:18px!important;right:18px!important}
.auth-bg .hud.bl{bottom:18px!important;left:18px!important}
.auth-bg .hud.br{bottom:18px!important;right:18px!important}}
</style>`;
if (!h.includes('</head>')) throw new Error('index </head> nahi mila');
h = h.replace('</head>', boxClipStyle + '\n</head>');

// LOGIN NOTE (Abdullah 2026-12-16): login box ke upar chhota saaf note —
// game ke naam se register/login karo, XP game ke naam se hi milta hai.
const loginNoteAnchor = '<div class="tag">WELCOME, WARRIOR</div>';
if (!h.includes(loginNoteAnchor)) throw new Error('login note anchor nahi mila');
h = h.replace(loginNoteAnchor, loginNoteAnchor +
  '\n    <p id="pgaLoginNote" style="font-size:12.5px;line-height:1.45;font-weight:700;color:#ffe9b8;background:rgba(255,197,49,.10);border:1px solid rgba(255,197,49,.35);border-radius:10px;padding:7px 10px;margin:0 0 12px">⭐ Register &amp; login with your exact in-game name — XP is given by your game name only.</p>');

const pushClient = `<script id="pga-cloudflare-push">
/* Cloudflare permanent host: server push (WebSocket) — chat/notification/call/
   ban/badge turant aayega bina har second poll kiye. WS connected par poll 90-120s safety, disconnect par 20-25s fallback hai.
   UI/feature kuch nahi badla, sirf data fresh karne ka tareeka badla hai. */
(function(){'use strict';
var ws=null,retry=0,lastRun=0,pending=false;
function tokens(){var t='',a='';try{t=localStorage.getItem('pga_api_token')||''}catch(e){}
 try{a=localStorage.getItem('pga_admin_token')||''}catch(e){}
 return{t:t,a:a}}
function refresh(){var now=Date.now();
 if(now-lastRun<700){if(!pending){pending=true;setTimeout(function(){pending=false;refresh()},750)}return}
 lastRun=now;
 try{if(window.__pgaMePoll)window.__pgaMePoll()}catch(e){}
 try{if(window.__pgaAdminSync)window.__pgaAdminSync()}catch(e){}
 try{if(window.__pgaNotifSync)window.__pgaNotifSync()}catch(e){}
 try{if(window.__pgaSync)window.__pgaSync()}catch(e){}
 try{if(window.__pgaSupportPoll)window.__pgaSupportPoll()}catch(e){}
 try{if(window.__pgaChatsBadge)window.__pgaChatsBadge()}catch(e){}
 try{if(window.__pgaRefreshThread&&document.getElementById('pgaThread'))window.__pgaRefreshThread(false)}catch(e){}
 try{document.dispatchEvent(new CustomEvent('pga-push-change'))}catch(e){}}
window.__pgaPushRefresh=refresh;
function connect(){var tk=tokens();
 if(ws&&(ws.readyState===0||ws.readyState===1))return;
 var proto=location.protocol==='https:'?'wss:':'ws:';
 var url=proto+'//'+location.host+'/api/push?t='+encodeURIComponent(tk.t)+'&a='+encodeURIComponent(tk.a);
 try{ws=new WebSocket(url)}catch(e){schedule();return}
 ws.onopen=function(){retry=0;window.__pgaWsConnected=true;if(window.__pgaPollReschedule)window.__pgaPollReschedule();refresh()};
 ws.onmessage=function(ev){try{var j=JSON.parse(ev.data);if(j&&j.type==='change')refresh()}catch(e){}};
 ws.onclose=function(){ws=null;window.__pgaWsConnected=false;if(window.__pgaPollReschedule)window.__pgaPollReschedule();schedule()};
 ws.onerror=function(){try{ws.close()}catch(e){}}}
function schedule(){retry=Math.min(retry+1,6);setTimeout(connect,1000*Math.pow(2,retry))}
document.addEventListener('visibilitychange',function(){if(!document.hidden){connect();refresh()}});
window.addEventListener('focus',connect);
window.addEventListener('storage',connect);
setInterval(connect,30000);
connect();
})();
</script>
</body>`;
if (!h.includes('</body>')) throw new Error('index </body> nahi mila');

// sponsor banner jagah: home par badge box ke baad (match/booking ke beech
// me nahi, button ke upar nahi); admin ne ad na lagaya ho to hide rahega
const sponsorAnchor = '<section class="pga-badge-box" id="pgaBadgeBox" aria-label="PGA Badge criteria"></section>';
if (!h.includes(sponsorAnchor)) throw new Error('sponsor anchor nahi mila');
h = h.replace(sponsorAnchor, sponsorAnchor +
  '\n    <div class="pga-ad-slot" data-ad-slot="home" style="display:none;margin:14px 0"></div>');
/* baaki client jagah: live screen, upcoming/all matches, leaderboard ke
   neeche — section ke end me, match/booking button ke paas bilkul nahi.
   Admin panel me ad slot hai hi nahi. Result/winner slide home par hai,
   home slot usi screen par neeche aata hai. */
for (const [anchor, slot] of [
  ['<div class="match-grid" id="matchListLive"></div>', 'live'],
  ['<div class="match-grid" id="matchListUpcoming"></div>', 'upcoming'],
  ['<div id="rankingsBox"></div>', 'leaderboard'],
]) {
  if (!h.includes(anchor)) throw new Error('ad slot anchor nahi mila: ' + slot);
  h = h.replace(anchor, anchor +
    '\n    <div class="pga-ad-slot" data-ad-slot="' + slot + '" style="display:none;margin:14px 0"></div>');
}

const analyticsClient = `<script id="pga-analytics">
/* Daily report analytics (halki): page khulne par EK visit request (usi me
   sponsor ad bhi aa jata hai), band/background hone par sendBeacon se EK
   duration request. Har second heartbeat bilkul nahi. */
(function(){'use strict';
var start=Date.now(),sent=false;
function base(){return window.__PGA_API_BASE||''}
function deviceId(){try{var d=localStorage.getItem('pga_device_id');
 if(!d){d='dev-'+Math.random().toString(36).slice(2)+Date.now().toString(36);
  localStorage.setItem('pga_device_id',d)}return d}catch(e){return ''}}
function post(path,body){try{return fetch(base()+path,{method:'POST',
 headers:{'Content-Type':'application/json'},body:JSON.stringify(body||{}),
 keepalive:true})}catch(e){return Promise.reject(e)}}
var adSeenToday=0,adPendingImp=0,adPendingClick=0,adClosed=false;
function adFlush(){if(adPendingImp>0){var n=adPendingImp;adPendingImp=0;
  try{var b1=new Blob([JSON.stringify({type:'impression',count:n,deviceId:deviceId()})],{type:'application/json'});
   if(!(navigator.sendBeacon&&navigator.sendBeacon(base()+'/api/analytics/ad',b1)))
    post('/api/analytics/ad',{type:'impression',count:n,deviceId:deviceId()}).catch(function(){});
  }catch(e){}}
 if(adPendingClick>0){var c=adPendingClick;adPendingClick=0;
  post('/api/analytics/ad',{type:'click',count:c,deviceId:deviceId()}).catch(function(){})}}
function adMediaEl(ad){var wrap=document.createElement('div');
 wrap.style.cssText='display:flex;overflow-x:auto;scroll-snap-type:x mandatory;border-radius:14px;scrollbar-width:none';
 (ad.media||[]).forEach(function(m){var el;
  if(ad.type==='video'||/^data:video\\//.test(m)||/\\.(mp4|webm)(\\?|$)/i.test(m)){
   el=document.createElement('video');el.src=m;el.muted=true;el.loop=true;
   el.autoplay=true;el.playsInline=true;el.setAttribute('playsinline','');}
  else{el=document.createElement('img');el.src=m;el.alt='Sponsor';el.loading='lazy';}
  el.style.cssText='width:100%;flex:0 0 100%;scroll-snap-align:start;display:block;max-height:110px;object-fit:cover';
  wrap.appendChild(el)});
 if(ad.type==='carousel'&&(ad.media||[]).length>1){var idx=0;
  setInterval(function(){idx=(idx+1)%ad.media.length;
   wrap.scrollTo({left:wrap.clientWidth*idx,behavior:'smooth'})},4000)}
 return wrap}
function renderAds(ads){if(adClosed||!ads||!ads.length)return;
 var slots=[].slice.call(document.querySelectorAll('.pga-ad-slot'));
 /* din me 25 ad ke baad: sirf 1-2 banner (home+leaderboard) aur close
    button tabhi aayega; usse pehle close nahi. Count client ko kabhi
    dikhta nahi, sab automatic hai. Full-screen/timer/back ad hai hi nahi. */
 var reduced=adSeenToday>=25;
 slots.forEach(function(box,i){
  var slotName=box.getAttribute('data-ad-slot');
  if(reduced&&slotName!=='home'&&slotName!=='leaderboard'){box.style.display='none';return}
  var ad=ads[i%ads.length];box.innerHTML='';
  var a=document.createElement('a');a.href=ad.link;a.target='_blank';
  a.rel='noopener sponsored';a.style.cssText='display:block;position:relative';
  a.appendChild(adMediaEl(ad));
  var tag=document.createElement('span');tag.textContent='SPONSOR';
  tag.style.cssText='position:absolute;right:6px;bottom:4px;font-size:9px;letter-spacing:2px;color:#fff;text-shadow:0 1px 3px #000;opacity:.85';
  a.appendChild(tag);box.appendChild(a);
  if(reduced){var x=document.createElement('button');x.type='button';
   x.textContent='✕';x.setAttribute('aria-label','Close ad');
   x.style.cssText='position:absolute;top:4px;right:6px;z-index:2;background:rgba(0,0,0,.55);color:#fff;border:0;border-radius:50%;width:24px;height:24px;cursor:pointer';
   box.style.position='relative';
   x.onclick=function(ev){ev.preventDefault();ev.stopPropagation();
    adClosed=true;adFlush();
    document.querySelectorAll('.pga-ad-slot').forEach(function(b){b.style.display='none'})};
   box.appendChild(x)}
  box.style.display='block';
  a.addEventListener('click',function(){adPendingClick++;adFlush()});
  var counted=false;
  function impression(){if(counted||adClosed)return;counted=true;
   adSeenToday++;adPendingImp++;
   if(adSeenToday===25)renderAds(ads);}
  if(window.IntersectionObserver){var io=new IntersectionObserver(function(es){
    es.forEach(function(e){if(e.isIntersecting){impression();io.disconnect()}})});
   io.observe(box)}else impression()})}
post('/api/analytics/visit',{deviceId:deviceId()})
 .then(function(r){return r.json()}).then(function(j){adSeenToday=(j&&j.adCountToday)||0;renderAds(j&&j.ads)})
 .catch(function(){});
function exit(){var sec=Math.round((Date.now()-start)/1000);
 if(sec<1)return;start=Date.now();
 try{var blob=new Blob([JSON.stringify({seconds:sec})],{type:'application/json'});
  if(navigator.sendBeacon&&navigator.sendBeacon(base()+'/api/analytics/exit',blob))return;
 }catch(e){}
 post('/api/analytics/exit',{seconds:sec}).catch(function(){})}
document.addEventListener('visibilitychange',function(){
 if(document.hidden){exit();adFlush()}else start=Date.now()});
window.addEventListener('pagehide',function(){exit();adFlush()});
/* Admin Settings me Daily Report + Ad Board (sirf control, admin panel me
   client wala ad kabhi nahi dikhta, sirf chhota preview list me).
   AUTO default ON: board schedule/rotate khud karta hai, khatm ad khud
   hat jata hai. Manual bhi ho sakta hai (auto off + apna order/schedule). */
setInterval(function(){
 var panel=document.querySelector('[data-panel="settings"]');
 var at='';try{at=localStorage.getItem('pga_admin_token')||''}catch(e){}
 if(!panel||!at||document.getElementById('pgaDailyBox'))return;
 var box=document.createElement('div');box.className='card';box.id='pgaDailyBox';
 box.innerHTML='<h3>📊 DAILY REPORT + AD BOARD</h3>'+
  '<p id="pgaDailyNums" style="font-weight:700;margin:8px 0">Number load ho rahe hain…</p>'+
  '<button class="btn btn-ghost btn-sm" type="button" id="pgaDailyRefresh">↻ Refresh</button>'+
  '<label style="display:block;font-weight:800;margin:14px 0 8px"><input type="checkbox" id="pgaAdsAuto" checked> AUTO schedule ON (board khud ad badlega, khatm ad khud hatega)</label>'+
  '<div id="pgaAdsList" style="margin:8px 0"></div>'+
  '<div class="field"><label>Ad type</label><select id="pgaAdType">'+
  '<option value="image">Photo banner</option><option value="video">Chhota video banner</option>'+
  '<option value="carousel">Swipe carousel (kai photo)</option></select></div>'+
  '<div class="field"><label>Photo/Video link (carousel me har line me ek link) ya photo choose karo</label>'+
  '<textarea id="pgaAdMedia" rows="3" placeholder="https://…"></textarea>'+
  '<input type="file" id="pgaAdFile" accept="image/*,video/*"></div>'+
  '<div class="field"><label>Ad click link (https://…)</label><input id="pgaAdLink" placeholder="https://…"></div>'+
  '<div class="field"><label>Start time (khaali = abhi se)</label><input type="datetime-local" id="pgaAdStart"></div>'+
  '<div class="field"><label>End time (khaali = chalta rahega)</label><input type="datetime-local" id="pgaAdEnd"></div>'+
  '<button class="btn btn-gold btn-sm" type="button" id="pgaAdAdd">➕ Ad Board me Lagao</button>'+
  '<p id="pgaAdMsg" style="font-weight:700;margin:8px 0 0"></p>';
 panel.appendChild(box);
 var adsCache=[];
 function msg(t){document.getElementById('pgaAdMsg').textContent=t}
 function renderList(){var el=document.getElementById('pgaAdsList');
  if(!adsCache.length){el.innerHTML='<p style="font-weight:700;opacity:.75">Abhi koi ad nahi laga — client ko ad jagah dikhegi hi nahi.</p>';return}
  el.innerHTML='';
  adsCache.forEach(function(ad,i){var row=document.createElement('div');
   row.style.cssText='display:flex;gap:10px;align-items:center;margin:6px 0';
   var prev=document.createElement(ad.type==='video'?'video':'img');
   prev.src=(ad.media||[])[0]||'';prev.style.cssText='width:72px;height:40px;object-fit:cover;border-radius:8px';
   if(ad.type==='video'){prev.muted=true}
   var info=document.createElement('div');info.style.cssText='flex:1;font-weight:700;font-size:13px';
   info.textContent=ad.type+' · '+ad.link+(ad.end?' · end '+new Date(ad.end).toLocaleString():'');
   var del=document.createElement('button');del.type='button';del.textContent='🗑 Hatao';
   del.className='btn btn-ghost btn-sm';
   del.onclick=function(){adsCache.splice(i,1);saveAds('Ad hat gaya.')};
   row.appendChild(prev);row.appendChild(info);row.appendChild(del);
   el.appendChild(row)})}
 function saveAds(okMsg){fetch(base()+'/api/admin/ads',{method:'POST',
   headers:{'Content-Type':'application/json',Authorization:'Bearer '+at},
   body:JSON.stringify({ads:adsCache,auto:document.getElementById('pgaAdsAuto').checked})})
  .then(function(r){return r.json()}).then(function(j){
   if(j.ok){adsCache=j.ads||[];renderList();msg('✅ '+okMsg)}
   else msg('⚠️ '+(j.error||'Save nahi hua'))})
  .catch(function(){msg('⚠️ Save nahi hua, dobara try karo.')})}
 function load(){fetch(base()+'/api/admin/analytics?days=7',
   {headers:{Authorization:'Bearer '+at}}).then(function(r){return r.json()})
  .then(function(j){var t=j.today||{};
   document.getElementById('pgaDailyNums').textContent=
    'Aaj ('+(t.day||'')+'): bande aaye '+(t.uniques||0)+' (visit '+(t.visits||0)+
    '), naye account '+(t.signups||0)+', login '+(t.logins||0)+', booking '+
    (t.bookings||0)+', average ruke '+(t.avgDurationSec||0)+' sec, ad dikha '+
    (t.adImpressions||0)+', ad click '+(t.adClicks||0);
   adsCache=j.ads||[];
   document.getElementById('pgaAdsAuto').checked=j.adsAuto!==false;
   renderList();
  }).catch(function(){document.getElementById('pgaDailyNums').textContent='Number load nahi hue, Refresh dabao.'})}
 load();
 document.getElementById('pgaDailyRefresh').onclick=load;
 document.getElementById('pgaAdsAuto').onchange=function(){saveAds('Auto setting save ho gayi.')};
 document.getElementById('pgaAdAdd').onclick=function(){
  var type=document.getElementById('pgaAdType').value;
  var link=document.getElementById('pgaAdLink').value.trim();
  var start=document.getElementById('pgaAdStart').value;
  var end=document.getElementById('pgaAdEnd').value;
  function pushAd(media){adsCache.push({id:'ad-'+Date.now(),type:type,media:media,
    link:link,start:start?new Date(start).toISOString():'',
    end:end?new Date(end).toISOString():'',active:true});
   saveAds('Ad lag gaya, client screen par dikhega.')}
  var f=document.getElementById('pgaAdFile').files[0];
  if(f){var rd=new FileReader();rd.onload=function(){pushAd([String(rd.result||'')])};
   rd.readAsDataURL(f)}
  else{var media=document.getElementById('pgaAdMedia').value.split(/\\n|,/).map(function(x){return x.trim()}).filter(Boolean);
   if(!media.length){msg('⚠️ Photo/video link do ya file choose karo.');return}
   pushAd(media)}};
},1500);
})();
</script>
</body>`;
h = h.replace('</body>', pushClient);
h = h.replace('</body>', analyticsClient);

// PWA APP (Abdullah 2026-12-16): web + app dono chale. Manifest + eagle icon
// + service worker (API cache nahi) + chhota Install App button client me.
// Admin panel me install ka bojh nahi, purana interface/feature same.
const pwaHead = `<link rel="manifest" href="/manifest.webmanifest">
<meta name="theme-color" content="#0a0a1a">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="PGA ESPORTS">
<link rel="apple-touch-icon" href="/icon-192.png">
<link rel="icon" type="image/png" sizes="192x192" href="/icon-192.png">`;
h = h.replace('</head>', pwaHead + '\n</head>');
const pwaClient = `<script id="pga-pwa">
/* PGA ESPORTS app: service worker + Install App button (sirf client, admin
   panel khula ho to button hide). Pehle se app me khula ho to button nahi. */
(function(){'use strict';
if('serviceWorker' in navigator){window.addEventListener('load',function(){
 navigator.serviceWorker.register('/sw.js').catch(function(){});});}
var deferred=null;
var standalone=window.matchMedia('(display-mode: standalone)').matches||window.navigator.standalone;
if(standalone)return;
var btn=document.createElement('button');
btn.id='pgaInstallBtn';btn.type='button';
btn.textContent='📲 Install App';
btn.style.cssText='position:fixed;left:14px;bottom:86px;z-index:9990;display:none;'+
 'background:linear-gradient(135deg,#ffb300,#ff7a00);color:#1a1200;font-weight:900;'+
 'border:none;border-radius:999px;padding:10px 16px;font-size:14px;'+
 'box-shadow:0 6px 18px rgba(0,0,0,.45);cursor:pointer';
function adminOpen(){var m=document.getElementById('adminModal');
 return m&&!m.classList.contains('hidden')}
function paint(){btn.style.display=(deferred&&!adminOpen())?'block':'none'}
window.addEventListener('beforeinstallprompt',function(e){
 e.preventDefault();deferred=e;paint();});
window.addEventListener('appinstalled',function(){deferred=null;paint()});
btn.onclick=function(){if(!deferred)return;deferred.prompt();
 deferred.userChoice.then(function(){deferred=null;paint()})};
setInterval(paint,1500);
function add(){if(document.body&&!document.getElementById('pgaInstallBtn'))
 document.body.appendChild(btn)}
if(document.body)add();else document.addEventListener('DOMContentLoaded',add);
})();
</script>
</body>`;
h = h.replace('</body>', pwaClient);

writeFileSync(join(root, 'public/index.html'), h);
console.log('public/index.html written', h.length);
