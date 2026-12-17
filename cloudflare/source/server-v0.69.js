// PGA ESPORTS — zero-dependency Node server (Node 22+)
// DB: local SQLite mirror + optional FREE permanent Turso (libSQL) sync.
// Render free disk redeploy par ud jati hai, isliye TURSO_DATABASE_URL +
// TURSO_AUTH_TOKEN set hote hi har write Turso par journal hota hai aur
// startup par wahi data wapas restore hota hai — account/login/admin/ban
// history update ke baad bhi gayab nahi hoti. Bina Turso ke purana local
// mode chalta hai + admin Backup/Restore buttons se manual migration.
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto'),zlib=require('zlib');
const {DatabaseSync}=require('node:sqlite');
const PORT=process.env.PORT||3000;
const DB_PATH=process.env.DB_PATH||path.join(__dirname,'data','pga.db');
fs.mkdirSync(path.dirname(DB_PATH),{recursive:true});
const db=new DatabaseSync(DB_PATH);
db.exec(`CREATE TABLE IF NOT EXISTS accounts(id INTEGER PRIMARY KEY,uid TEXT UNIQUE,gmail TEXT UNIQUE,name TEXT,real_name TEXT,pass TEXT,recovery TEXT,status TEXT DEFAULT 'active',xp INTEGER DEFAULT 0,matches INTEGER DEFAULT 0,created TEXT);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,account_id INTEGER,created TEXT);
CREATE TABLE IF NOT EXISTS admins(id INTEGER PRIMARY KEY,admin_id TEXT UNIQUE,pass TEXT,main INTEGER DEFAULT 0,created TEXT);
CREATE TABLE IF NOT EXISTS admin_sessions(token TEXT PRIMARY KEY,admin_id INTEGER,created TEXT);
CREATE TABLE IF NOT EXISTS bookings(id INTEGER PRIMARY KEY,slot INTEGER UNIQUE,team TEXT,captain_id INTEGER UNIQUE,players TEXT,created TEXT);
CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY,v TEXT);
CREATE TABLE IF NOT EXISTS tickets(id INTEGER PRIMARY KEY,account_id INTEGER,msg TEXT,proof TEXT,status TEXT DEFAULT 'open',created TEXT);
CREATE TABLE IF NOT EXISTS records(id INTEGER PRIMARY KEY,title TEXT,detail TEXT,created TEXT);
CREATE TABLE IF NOT EXISTS reset_requests(id INTEGER PRIMARY KEY,uid TEXT,gmail TEXT,note TEXT,status TEXT DEFAULT 'pending',created TEXT);
CREATE TABLE IF NOT EXISTS clips(id INTEGER PRIMARY KEY,folder TEXT,title TEXT,url TEXT,note TEXT,created TEXT);
CREATE TABLE IF NOT EXISTS notifications(id INTEGER PRIMARY KEY,text TEXT,slot INTEGER,team TEXT,created TEXT);
CREATE TABLE IF NOT EXISTS proofs(id INTEGER PRIMARY KEY,account_id INTEGER,uid TEXT,ign TEXT,name TEXT,proof_type TEXT,proof_data TEXT,proof_name TEXT,status TEXT DEFAULT 'pending',created TEXT);
CREATE TABLE IF NOT EXISTS otp_codes(id INTEGER PRIMARY KEY,account_id INTEGER,code_hash TEXT,expires TEXT,attempts INTEGER DEFAULT 0,created TEXT);
CREATE TABLE IF NOT EXISTS call_history(id INTEGER PRIMARY KEY,call_id TEXT,direction TEXT,uid TEXT,name TEXT,pgaid TEXT,status TEXT,started_at TEXT,ended_at TEXT,duration_sec INTEGER DEFAULT 0,ended_by TEXT);
CREATE TABLE IF NOT EXISTS match_records(id INTEGER PRIMARY KEY,record_key TEXT UNIQUE,match_id TEXT,folder TEXT,title TEXT,type TEXT,mode TEXT,map TEXT,start_time TEXT,end_time TEXT,room_id TEXT,slots TEXT,entries TEXT,applied TEXT,status TEXT DEFAULT 'pending_kills',created TEXT,updated TEXT);
CREATE TABLE IF NOT EXISTS matches(id TEXT PRIMARY KEY,name TEXT,type TEXT DEFAULT 'free',mode TEXT DEFAULT 'squad',map TEXT DEFAULT 'Bermuda',match_time TEXT,room_id TEXT DEFAULT '',room_pass TEXT DEFAULT '',entry_price INTEGER DEFAULT 0,prize_pool INTEGER DEFAULT 0,opts TEXT DEFAULT '{}',created TEXT);`);
try{db.exec('ALTER TABLE accounts ADD COLUMN edited_at TEXT')}catch(e){}
for(const q of ['ALTER TABLE admins ADD COLUMN name TEXT','ALTER TABLE admins ADD COLUMN last_login TEXT','ALTER TABLE matches ADD COLUMN room_qr TEXT','ALTER TABLE tickets ADD COLUMN uid TEXT','ALTER TABLE tickets ADD COLUMN ign TEXT','ALTER TABLE tickets ADD COLUMN admin_reply TEXT','ALTER TABLE tickets ADD COLUMN replied_at TEXT','ALTER TABLE tickets ADD COLUMN reply_by TEXT','ALTER TABLE accounts ADD COLUMN ban_type TEXT','ALTER TABLE accounts ADD COLUMN ban_until TEXT','ALTER TABLE accounts ADD COLUMN last_login TEXT','ALTER TABLE bookings ADD COLUMN rank TEXT','ALTER TABLE bookings ADD COLUMN mode TEXT','ALTER TABLE accounts ADD COLUMN ban_reason TEXT','ALTER TABLE accounts ADD COLUMN ban_proof TEXT','ALTER TABLE accounts ADD COLUMN ban_at TEXT','ALTER TABLE accounts ADD COLUMN warning_text TEXT','ALTER TABLE accounts ADD COLUMN warning_at TEXT','ALTER TABLE accounts ADD COLUMN warning_until TEXT','ALTER TABLE tickets ADD COLUMN reply_proof TEXT','ALTER TABLE accounts ADD COLUMN pgaid TEXT','ALTER TABLE accounts ADD COLUMN device_id TEXT','ALTER TABLE accounts ADD COLUMN pfp TEXT','ALTER TABLE accounts ADD COLUMN pfp_at TEXT','ALTER TABLE accounts ADD COLUMN blue_tick INTEGER DEFAULT 0','ALTER TABLE accounts ADD COLUMN badge INTEGER DEFAULT 0','ALTER TABLE accounts ADD COLUMN badge_status TEXT','ALTER TABLE accounts ADD COLUMN banner TEXT','ALTER TABLE accounts ADD COLUMN kills INTEGER DEFAULT 0','ALTER TABLE accounts ADD COLUMN wins INTEGER DEFAULT 0','ALTER TABLE notifications ADD COLUMN account_id INTEGER','ALTER TABLE notifications ADD COLUMN kind TEXT','ALTER TABLE notifications ADD COLUMN title TEXT','ALTER TABLE tickets ADD COLUMN quote_text TEXT','ALTER TABLE tickets ADD COLUMN quote_who TEXT','ALTER TABLE accounts ADD COLUMN warning_count INTEGER DEFAULT 0','ALTER TABLE accounts ADD COLUMN freeze_count INTEGER DEFAULT 0','ALTER TABLE accounts ADD COLUMN temp_ban_count INTEGER DEFAULT 0','ALTER TABLE accounts ADD COLUMN perm_ban_count INTEGER DEFAULT 0','ALTER TABLE accounts ADD COLUMN block_call INTEGER DEFAULT 0','ALTER TABLE accounts ADD COLUMN block_chat INTEGER DEFAULT 0','ALTER TABLE accounts ADD COLUMN block_call_until TEXT','ALTER TABLE accounts ADD COLUMN block_chat_until TEXT','ALTER TABLE sessions ADD COLUMN revoked TEXT','ALTER TABLE bookings ADD COLUMN counted INTEGER DEFAULT 0'])try{db.exec(q)}catch(e){}
try{db.exec('ALTER TABLE bookings ADD COLUMN match_id TEXT')}catch(e){}
// migrate old single-match bookings: slot/captain were globally UNIQUE -> per-match unique
try{const sql=(db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='bookings'").get()||{}).sql||'';
 if(/slot INTEGER UNIQUE/.test(sql)){db.exec(`CREATE TABLE bookings_new(id INTEGER PRIMARY KEY,slot INTEGER,team TEXT,captain_id INTEGER,players TEXT,created TEXT,rank TEXT,mode TEXT,match_id TEXT);
 INSERT INTO bookings_new SELECT id,slot,team,captain_id,players,created,rank,mode,COALESCE(match_id,'m-default') FROM bookings;
 DROP TABLE bookings;ALTER TABLE bookings_new RENAME TO bookings;`)}}catch(e){console.error('booking migration',e)}
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ux_book_slot ON bookings(match_id,slot);CREATE UNIQUE INDEX IF NOT EXISTS ux_book_cap ON bookings(match_id,captain_id);');
try{db.exec('ALTER TABLE bookings ADD COLUMN counted INTEGER DEFAULT 0')}catch(e){} /* v0.65: upar wali migration table dobara banati hai, isliye counted yahan bhi pakka */
/* LOAD FIX: WAL + bade cache + har poll/query ke liye index — 1000 log ek saath
   aaye to SQLite lock/queue kam lage, poll sasta pade. */
try{db.exec('PRAGMA journal_mode=WAL;PRAGMA synchronous=NORMAL;PRAGMA cache_size=-32768;PRAGMA temp_store=MEMORY;PRAGMA busy_timeout=5000;')}catch(e){}
try{db.exec(`CREATE INDEX IF NOT EXISTS ix_sessions_acc ON sessions(account_id);
CREATE INDEX IF NOT EXISTS ix_tickets_acc ON tickets(account_id,id);
CREATE INDEX IF NOT EXISTS ix_tickets_uid ON tickets(uid,id);
CREATE INDEX IF NOT EXISTS ix_notif_acc ON notifications(account_id,id);
CREATE INDEX IF NOT EXISTS ix_notif_kind ON notifications(kind,id);
CREATE INDEX IF NOT EXISTS ix_book_cap ON bookings(captain_id,match_id);
CREATE INDEX IF NOT EXISTS ix_acc_rank ON accounts(status,kills DESC,xp DESC);
CREATE INDEX IF NOT EXISTS ix_acc_device ON accounts(device_id);
CREATE INDEX IF NOT EXISTS ix_acc_pgaid ON accounts(pgaid);`)}catch(e){console.error('index',e)}
let dataVersion=1; /* har write par badhta hai — cache turant fresh, ban/badge instant */
/* ---------- FREE permanent DB: Turso (libSQL) mirror + journal ---------- */
const TABLES=['match_records','call_history','accounts','admins','matches','settings','sessions','admin_sessions','bookings','tickets','records','reset_requests','clips','notifications','proofs','otp_codes'];
const ID_TABLES=new Set(['match_records','call_history','accounts','admins','bookings','tickets','records','reset_requests','clips','notifications','proofs','otp_codes']);
const TURSO_URL=(process.env.TURSO_DATABASE_URL||(/^libsql:/.test(process.env.DATABASE_URL||'')?process.env.DATABASE_URL:'')).replace(/^libsql:\/\//,'https://').replace(/\/$/,'');
const TURSO_TOKEN=process.env.TURSO_AUTH_TOKEN||process.env.DATABASE_AUTH_TOKEN||'';
const TURSO_ON=!!(TURSO_URL&&TURSO_TOKEN);
const TURSO_SCHEMA=[
`CREATE TABLE IF NOT EXISTS accounts(id INTEGER PRIMARY KEY,uid TEXT UNIQUE,gmail TEXT UNIQUE,name TEXT,real_name TEXT,pass TEXT,recovery TEXT,status TEXT DEFAULT 'active',xp INTEGER DEFAULT 0,matches INTEGER DEFAULT 0,created TEXT,edited_at TEXT,ban_type TEXT,ban_until TEXT,last_login TEXT,ban_reason TEXT,ban_proof TEXT,ban_at TEXT,warning_text TEXT,warning_at TEXT,warning_until TEXT)`,
`CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,account_id INTEGER,created TEXT)`,
`CREATE TABLE IF NOT EXISTS admins(id INTEGER PRIMARY KEY,admin_id TEXT UNIQUE,pass TEXT,main INTEGER DEFAULT 0,created TEXT,name TEXT,last_login TEXT)`,
`CREATE TABLE IF NOT EXISTS admin_sessions(token TEXT PRIMARY KEY,admin_id INTEGER,created TEXT)`,
`CREATE TABLE IF NOT EXISTS bookings(id INTEGER PRIMARY KEY,slot INTEGER,team TEXT,captain_id INTEGER,players TEXT,created TEXT,rank TEXT,mode TEXT,match_id TEXT)`,
`CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY,v TEXT)`,
`CREATE TABLE IF NOT EXISTS tickets(id INTEGER PRIMARY KEY,account_id INTEGER,msg TEXT,proof TEXT,status TEXT DEFAULT 'open',created TEXT,uid TEXT,ign TEXT,admin_reply TEXT,replied_at TEXT,reply_by TEXT,reply_proof TEXT)`,
`CREATE TABLE IF NOT EXISTS records(id INTEGER PRIMARY KEY,title TEXT,detail TEXT,created TEXT)`,
`CREATE TABLE IF NOT EXISTS reset_requests(id INTEGER PRIMARY KEY,uid TEXT,gmail TEXT,note TEXT,status TEXT DEFAULT 'pending',created TEXT)`,
`CREATE TABLE IF NOT EXISTS clips(id INTEGER PRIMARY KEY,folder TEXT,title TEXT,url TEXT,note TEXT,created TEXT)`,
`CREATE TABLE IF NOT EXISTS notifications(id INTEGER PRIMARY KEY,text TEXT,slot INTEGER,team TEXT,created TEXT)`,
`CREATE TABLE IF NOT EXISTS proofs(id INTEGER PRIMARY KEY,account_id INTEGER,uid TEXT,ign TEXT,name TEXT,proof_type TEXT,proof_data TEXT,proof_name TEXT,status TEXT DEFAULT 'pending',created TEXT)`,
`CREATE TABLE IF NOT EXISTS otp_codes(id INTEGER PRIMARY KEY,account_id INTEGER,code_hash TEXT,expires TEXT,attempts INTEGER DEFAULT 0,created TEXT)`,
`CREATE TABLE IF NOT EXISTS call_history(id INTEGER PRIMARY KEY,call_id TEXT,direction TEXT,uid TEXT,name TEXT,pgaid TEXT,status TEXT,started_at TEXT,ended_at TEXT,duration_sec INTEGER DEFAULT 0,ended_by TEXT)`,
`CREATE TABLE IF NOT EXISTS match_records(id INTEGER PRIMARY KEY,record_key TEXT UNIQUE,match_id TEXT,folder TEXT,title TEXT,type TEXT,mode TEXT,map TEXT,start_time TEXT,end_time TEXT,room_id TEXT,slots TEXT,entries TEXT,applied TEXT,status TEXT DEFAULT 'pending_kills',created TEXT,updated TEXT)`,
`CREATE TABLE IF NOT EXISTS matches(id TEXT PRIMARY KEY,name TEXT,type TEXT DEFAULT 'free',mode TEXT DEFAULT 'squad',map TEXT DEFAULT 'Bermuda',match_time TEXT,room_id TEXT DEFAULT '',room_pass TEXT DEFAULT '',entry_price INTEGER DEFAULT 0,prize_pool INTEGER DEFAULT 0,opts TEXT DEFAULT '{}',created TEXT,room_qr TEXT)`,
`ALTER TABLE admins ADD COLUMN name TEXT`,`ALTER TABLE admins ADD COLUMN last_login TEXT`,`ALTER TABLE matches ADD COLUMN room_qr TEXT`,`ALTER TABLE tickets ADD COLUMN uid TEXT`,`ALTER TABLE tickets ADD COLUMN ign TEXT`,`ALTER TABLE tickets ADD COLUMN admin_reply TEXT`,`ALTER TABLE tickets ADD COLUMN replied_at TEXT`,`ALTER TABLE tickets ADD COLUMN reply_by TEXT`,`ALTER TABLE accounts ADD COLUMN pgaid TEXT`,`ALTER TABLE accounts ADD COLUMN device_id TEXT`,`ALTER TABLE accounts ADD COLUMN pfp TEXT`,`ALTER TABLE accounts ADD COLUMN pfp_at TEXT`,`ALTER TABLE accounts ADD COLUMN blue_tick INTEGER DEFAULT 0`,`ALTER TABLE accounts ADD COLUMN badge INTEGER DEFAULT 0`,`ALTER TABLE accounts ADD COLUMN badge_status TEXT`,`ALTER TABLE accounts ADD COLUMN banner TEXT`,`ALTER TABLE accounts ADD COLUMN kills INTEGER DEFAULT 0`,`ALTER TABLE accounts ADD COLUMN wins INTEGER DEFAULT 0`,`ALTER TABLE notifications ADD COLUMN account_id INTEGER`,`ALTER TABLE notifications ADD COLUMN kind TEXT`,`ALTER TABLE notifications ADD COLUMN title TEXT`,`ALTER TABLE tickets ADD COLUMN quote_text TEXT`,`ALTER TABLE tickets ADD COLUMN quote_who TEXT`,`ALTER TABLE tickets ADD COLUMN reply_proof TEXT`,`ALTER TABLE accounts ADD COLUMN ban_type TEXT`,`ALTER TABLE accounts ADD COLUMN ban_until TEXT`,`ALTER TABLE accounts ADD COLUMN last_login TEXT`,`ALTER TABLE accounts ADD COLUMN ban_reason TEXT`,`ALTER TABLE accounts ADD COLUMN ban_proof TEXT`,`ALTER TABLE accounts ADD COLUMN ban_at TEXT`,`ALTER TABLE accounts ADD COLUMN warning_text TEXT`,`ALTER TABLE accounts ADD COLUMN warning_at TEXT`,`ALTER TABLE accounts ADD COLUMN warning_until TEXT`,`ALTER TABLE accounts ADD COLUMN edited_at TEXT`,`ALTER TABLE bookings ADD COLUMN rank TEXT`,`ALTER TABLE bookings ADD COLUMN mode TEXT`,`ALTER TABLE bookings ADD COLUMN match_id TEXT`,`ALTER TABLE accounts ADD COLUMN warning_count INTEGER DEFAULT 0`,`ALTER TABLE accounts ADD COLUMN freeze_count INTEGER DEFAULT 0`,`ALTER TABLE accounts ADD COLUMN temp_ban_count INTEGER DEFAULT 0`,`ALTER TABLE accounts ADD COLUMN perm_ban_count INTEGER DEFAULT 0`,`ALTER TABLE sessions ADD COLUMN revoked TEXT`,`ALTER TABLE accounts ADD COLUMN block_call INTEGER DEFAULT 0`,`ALTER TABLE accounts ADD COLUMN block_chat INTEGER DEFAULT 0`,`ALTER TABLE accounts ADD COLUMN block_call_until TEXT`,`ALTER TABLE accounts ADD COLUMN block_chat_until TEXT`,`ALTER TABLE bookings ADD COLUMN counted INTEGER DEFAULT 0`,
`CREATE UNIQUE INDEX IF NOT EXISTS ux_accounts_uid ON accounts(uid)`,`CREATE UNIQUE INDEX IF NOT EXISTS ux_accounts_gmail ON accounts(gmail)`,`CREATE UNIQUE INDEX IF NOT EXISTS ux_book_slot ON bookings(match_id,slot)`,
`CREATE UNIQUE INDEX IF NOT EXISTS ux_book_cap ON bookings(match_id,captain_id)`];
const encVal=v=>v==null?{type:'null'}:typeof v==='number'?(Number.isInteger(v)?{type:'integer',value:String(v)}:{type:'float',value:v}):typeof v==='bigint'?{type:'integer',value:String(v)}:{type:'text',value:String(v)};
const decVal=v=>!v||v.type==='null'?null:v.type==='integer'||v.type==='float'?Number(v.value):v.value;
async function tursoExec(stmts){
 const requests=stmts.map(s=>({type:'execute',stmt:{sql:s.sql,args:(s.args||[]).map(encVal)}}));
 requests.push({type:'close'});
 const r=await fetch(TURSO_URL+'/v2/pipeline',{method:'POST',headers:{'Authorization':'Bearer '+TURSO_TOKEN,'Content-Type':'application/json'},body:JSON.stringify({requests})});
 if(!r.ok)throw new Error('Turso HTTP '+r.status+' '+(await r.text()).slice(0,200));
 const j=await r.json();const out=[];
 for(const res of (j.results||[])){
   if(res.type==='error'){out.push({error:res.error&&res.error.message||'turso error'});continue}
   const result=res.response&&res.response.result;if(!result){out.push({});continue}
   const cols=(result.cols||[]).map(c=>c.name);
   out.push({rows:(result.rows||[]).map(row=>Object.fromEntries(cols.map((c,i)=>[c,decVal(row[i])]))),
     affected:result.affected_row_count,lastId:result.last_insert_rowid});}
 return out;}
let journal=[],journalOn=false,flushing=false,flushTimer=null;
function queueJournal(sql,args,result){
 if(!TURSO_ON||!journalOn)return;
 let s=sql.trim(),a=args.slice();
 const m=s.match(/^INSERT INTO (\w+)\s*\(([^)]*)\)\s*VALUES/i);
 if(m&&ID_TABLES.has(m[1])&&!/(^|,)\s*id\s*(,|$)/.test(m[2])&&result&&Number(result.lastInsertRowid)>0){
   s=s.replace(/^INSERT INTO (\w+)\s*\(/i,'INSERT INTO $1(id,').replace(/VALUES\s*\(/i,'VALUES(?,' );
   a=[Number(result.lastInsertRowid),...a];}
 if(/^INSERT INTO/i.test(s)&&!/ON CONFLICT/i.test(s))s=s.replace(/^INSERT INTO/i,'INSERT OR IGNORE INTO');
 journal.push({sql:s,args:a});
 clearTimeout(flushTimer);flushTimer=setTimeout(()=>flushJournal().catch(()=>{}),250);}
async function flushJournal(){
 if(flushing){for(let i=0;i<50&&flushing;i++)await new Promise(r=>setTimeout(r,100));}
 if(!journal.length)return true;flushing=true;
 const batch=journal;journal=[];
 try{let out=[];for(let i=0;i<batch.length;i+=200)out=out.concat(await tursoExec(batch.slice(i,i+200)));
   out.forEach((o,i)=>{if(o.error)console.error('Turso journal drop:',o.error,batch[i].sql.slice(0,90))});}
 catch(e){console.error('Turso journal retry:',e.message);journal=batch.concat(journal);
   clearTimeout(flushTimer);flushTimer=setTimeout(()=>flushJournal().catch(()=>{}),5000);}
 flushing=false;
 if(journal.length){clearTimeout(flushTimer);flushTimer=setTimeout(()=>flushJournal().catch(()=>{}),250);return false}
 return true}
const rawPrepare=db.prepare.bind(db);
const stmtCache=new Map();
db.prepare=sql=>{let st=stmtCache.get(sql);if(st)return st;st=rawPrepare(sql);
 if(/^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql)){
   const run=st.run.bind(st);
   st.run=(...args)=>{const r=run(...args);dataVersion++;queueJournal(sql,args,r);return r};  }
 if(stmtCache.size<400)stmtCache.set(sql,st);
 return st;};
function localSnapshot(){const tables={};for(const t of TABLES)tables[t]=rawPrepare('SELECT * FROM '+t).all();return tables}
function applySnapshotLocal(tables){
 db.exec('BEGIN');
 try{for(const t of [...TABLES].reverse())db.exec('DELETE FROM '+t);
  for(const t of TABLES){const allowed=new Set(rawPrepare('PRAGMA table_info('+t+')').all().map(c=>c.name));
   for(const row of (tables[t]||[])){
    const cols=Object.keys(row).filter(c=>allowed.has(c));if(!cols.length)continue;
    rawPrepare('INSERT OR IGNORE INTO '+t+'('+cols.join(',')+') VALUES('+cols.map(()=>'?').join(',')+')')
      .run(...cols.map(c=>row[c]));}}
  db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e}}
async function pushSnapshotToTurso(tables){
 const stmts=[];
 for(const t of [...TABLES].reverse())stmts.push({sql:'DELETE FROM '+t});
 for(const t of TABLES)for(const row of (tables[t]||[])){
   const cols=Object.keys(row);if(!cols.length)continue;
   stmts.push({sql:'INSERT OR IGNORE INTO '+t+'('+cols.join(',')+') VALUES('+cols.map(()=>'?').join(',')+')',args:cols.map(c=>row[c])});}
 for(let i=0;i<stmts.length;i+=100)await tursoExec(stmts.slice(i,i+100));}
async function initDb(){
 if(TURSO_ON){
  try{
   await tursoExec(TURSO_SCHEMA.map(sql=>({sql})));
   const counts=await tursoExec(TABLES.map(t=>({sql:'SELECT COUNT(*) c FROM '+t})));
   const remoteTotal=counts.reduce((s,o)=>s+((o.rows&&o.rows[0]&&o.rows[0].c)||0),0);
   const local=localSnapshot();
   const localTotal=TABLES.reduce((s,t)=>s+local[t].length,0);
   if(remoteTotal>0){
     const got=await tursoExec(TABLES.map(t=>({sql:'SELECT * FROM '+t})));
     const tables={};TABLES.forEach((t,i)=>tables[t]=(got[i]&&got[i].rows)||[]);
     applySnapshotLocal(tables);
     console.log('Turso restore done:',TABLES.map(t=>t+'='+tables[t].length).join(' '));
   }else if(localTotal>0){
     await pushSnapshotToTurso(local);
     console.log('Turso first sync: local data permanent DB me chala gaya ('+localTotal+' rows)');
   }else console.log('Turso connected: fresh permanent DB ready');
  }catch(e){console.error('Turso init fail, local DB se chal raha hai:',e.message)}
 }else console.log('TURSO env nahi hai: local SQLite mode (redeploy par data ud sakta hai)');
 journalOn=true;
 dedupeAccounts();
 /* EK ID EK PHONE deploy par bhi: purane duplicate login me sirf sabse
    naya session bachega, baki revoked -> purana phone English message
    ke saath auto logout. */
 try{db.prepare("UPDATE sessions SET revoked=? WHERE revoked IS NULL AND EXISTS(SELECT 1 FROM sessions s2 WHERE s2.account_id=sessions.account_id AND s2.revoked IS NULL AND (s2.created>sessions.created OR (s2.created=sessions.created AND s2.token>sessions.token)))").run('other_device:'+now())}catch(e){console.error('single-session dedupe',e)}
 try{db.prepare("UPDATE accounts SET pgaid='#'||(10000+id) WHERE pgaid IS NULL OR pgaid=''").run()}catch(e){}
 seedOwnerAdmin();
 factoryReset(false);
 seedMatch();
}
const MODES={solo:{slots:48,perSlot:1,label:'SOLO'},duo:{slots:24,perSlot:2,label:'DUO'},squad:{slots:12,perSlot:4,label:'SQUAD'}};
const getMode=()=>MODES[getSet('mode')]||MODES.squad;
const getModeKey=()=>MODES[getSet('mode')]?getSet('mode'):'squad';
const hash=p=>{const s=crypto.randomBytes(16).toString('hex');return s+':'+crypto.scryptSync(p,s,64).toString('hex')};
const verify=(p,h)=>{if(!h||!h.includes(':'))return false;const[s,x]=h.split(':');return crypto.timingSafeEqual(Buffer.from(x,'hex'),crypto.scryptSync(p,s,64))};
const tok=()=>crypto.randomBytes(32).toString('hex');
/* LOAD FIX: password hash/verify async (threadpool) — sync scrypt har login par
   poora server 50-100ms rok deta tha, 1000 login ek saath = sab atke. */
const scryptAsync=(p,salt)=>new Promise((res,rej)=>crypto.scrypt(p,salt,64,(e,k)=>e?rej(e):res(k)));
const hashAsync=async p=>{const s=crypto.randomBytes(16).toString('hex');return s+':'+(await scryptAsync(p,s)).toString('hex')};
const verifyAsync=async(p,h)=>{if(!h||!h.includes(':'))return false;const[s,x]=h.split(':');try{return crypto.timingSafeEqual(Buffer.from(x,'hex'),await scryptAsync(p,s))}catch(e){return false}};
const now=()=>new Date().toISOString();
/* Ek UID + ek Gmail = sirf EK account. UID digits-only, Gmail canonical
   (dots/+tag/case/spaces se duplicate nahi banega). */
const normUid=x=>String(x||'').replace(/\D/g,'');
const normGmail=x=>{let g=String(x||'').trim().toLowerCase();const m=g.match(/^([^@]+)@(gmail\.com|googlemail\.com)$/);
 if(m)g=m[1].split('+')[0].replace(/\./g,'')+'@gmail.com';return g};
function banMessage(a){
 const who=a?(' PGAID '+(a.pgaid||('#'+(10000+a.id)))+' · UID '+a.uid+' · Name '+(a.name||'')+'.'):'';
 const reason=(a&&a.ban_reason)||'You broke the tournament rules.';
 if(a&&a.ban_type==='perm')return 'Your account is banned permanently.'+who+' Reason: '+reason+' You cannot log in or create a new account with this UID or Gmail.';
 if(a&&a.ban_type==='freeze')return 'Your account is banned (frozen by admin).'+who+' Reason: '+reason+' You cannot log in or create a new account with this UID or Gmail until the admin removes the ban.';
 const ms=a&&a.ban_until?Math.max(0,new Date(a.ban_until).getTime()-Date.now()):0;
 const d=Math.floor(ms/86400000),h=Math.floor(ms%86400000/3600000),mn=Math.floor(ms%3600000/60000);
 return 'Your account is banned.'+who+' Reason: '+reason+' Ban timer: '+d+' days '+h+' hours '+mn+' minutes left'+(a&&a.ban_until?' (until '+new Date(a.ban_until).toLocaleString('en-IN')+')':'')+'. You cannot log in or create a new account with this UID or Gmail until the ban ends.'}
/* Purane duplicate accounts merge: banned wala record jeetega, baki delete.
   Fir unique index database level par duplicate rokega. */
function dedupeAccounts(){
 try{
  const rows=db.prepare('SELECT * FROM accounts ORDER BY id').all();
  const parent=new Map(rows.map(r=>[r.id,r.id]));
  const find=x=>{while(parent.get(x)!==x){parent.set(x,parent.get(parent.get(x)));x=parent.get(x)}return x};
  const union=(a,b)=>{a=find(a);b=find(b);if(a!==b)parent.set(b,a)};
  const byUid={},byGmail={};
  for(const r of rows){const u=normUid(r.uid),g=normGmail(r.gmail);
   if(u){if(byUid[u])union(byUid[u],r.id);else byUid[u]=r.id}
   if(g){if(byGmail[g])union(byGmail[g],r.id);else byGmail[g]=r.id}}
  const groups={};for(const r of rows){const k=find(r.id);(groups[k]=groups[k]||[]).push(r)}
  const rank=r=>r.ban_type==='perm'?0:r.status!=='active'?1:r.ban_type?2:3;
  for(const g of Object.values(groups)){
   g.sort((a,b)=>rank(a)-rank(b)||a.id-b.id);const keep=g[0];
   for(const dup of g.slice(1)){
    try{db.prepare('UPDATE OR IGNORE bookings SET captain_id=? WHERE captain_id=?').run(keep.id,dup.id)}catch(e){}
    db.prepare('DELETE FROM bookings WHERE captain_id=?').run(dup.id);
    db.prepare('DELETE FROM sessions WHERE account_id=?').run(dup.id);
    db.prepare('UPDATE tickets SET account_id=? WHERE account_id=?').run(keep.id,dup.id);
    db.prepare('UPDATE proofs SET account_id=? WHERE account_id=?').run(keep.id,dup.id);
    db.prepare('DELETE FROM accounts WHERE id=?').run(dup.id);
    console.log('Duplicate account merged: #'+dup.id+' -> #'+keep.id+' (UID '+keep.uid+')');}
   const u=normUid(keep.uid),gm=normGmail(keep.gmail);
   if(u&&u!==keep.uid)db.prepare('UPDATE accounts SET uid=? WHERE id=?').run(u,keep.id);
   if(gm&&gm!==keep.gmail)db.prepare('UPDATE accounts SET gmail=? WHERE id=?').run(gm,keep.id);}
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ux_accounts_uid ON accounts(uid);CREATE UNIQUE INDEX IF NOT EXISTS ux_accounts_gmail ON accounts(gmail);');
 }catch(e){console.error('dedupeAccounts',e)}}

/* Main owner admin: UID fixed, password sirf scrypt hash me seed hai (plain kahin nahi).
   Env PGA_OWNER_PASSWORD set ho to wahi password hash update ho jata hai. */
const OWNER_ADMIN_ID='PGA-OWNER-01';
const OWNER_PASS_HASH='7a786f776e65722d7635:e193e383b3d922a3363ea82c4c1d846a10beaebdfda0198152587be473ab77799e8094ec9143a840ad56ea20894c61f11086cbba0ca483ae3d670621feac3354';
const OWNER_PASS_VERSION='v5-short-786';
const MAX_ADMINS=4;
function seedOwnerAdmin(){
 const envPass=process.env.PGA_OWNER_PASSWORD||'';
 const ex=db.prepare('SELECT * FROM admins WHERE admin_id=?').get(OWNER_ADMIN_ID);
 if(!ex){
   db.prepare('UPDATE admins SET main=0').run();
   db.prepare('INSERT INTO admins(admin_id,pass,main,created,name) VALUES(?,?,1,?,?)')
     .run(OWNER_ADMIN_ID,envPass?hash(envPass):OWNER_PASS_HASH,now(),'PGA OWNER');
 }else{
   db.prepare('UPDATE admins SET main=CASE WHEN admin_id=? THEN 1 ELSE 0 END').run(OWNER_ADMIN_ID);
   const ver=(db.prepare('SELECT v FROM settings WHERE k=?').get('owner_pass_version')||{}).v;
   if(envPass){if(!verify(envPass,ex.pass))db.prepare('UPDATE admins SET pass=? WHERE admin_id=?').run(hash(envPass),OWNER_ADMIN_ID);}
   else if(ver!==OWNER_PASS_VERSION){
     /* Purana lamba password hash live DB me atka tha: ek baar short password
        hash se override karo, fir marker save — baad me owner khud password
        change kare to update/restart par woh change wapas nahi udega. */
     db.prepare('UPDATE admins SET pass=? WHERE admin_id=?').run(OWNER_PASS_HASH,OWNER_ADMIN_ID);
     console.log('Owner admin password migrated to short password (v5)');
   }
 }
 db.prepare('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run('owner_pass_version',OWNER_PASS_VERSION);
}
const playerNotif=(accId,text,kind)=>{try{db.prepare('INSERT INTO notifications(text,created,account_id,kind,title) VALUES(?,?,?,?,?)').run(String(text).slice(0,500),now(),accId,kind||'admin','PGA ESPORTS')}catch(e){}};
const pubAdmin=a=>a?{id:a.id,adminId:a.admin_id,name:a.name||(a.main?'PGA OWNER':a.admin_id),main:!!a.main,role:a.main?'owner':'admin',createdAt:a.created?new Date(a.created).getTime():null,lastLoginAt:a.last_login?new Date(a.last_login).getTime():null}:null;
const getSet=(k,d='')=>{const r=db.prepare('SELECT v FROM settings WHERE k=?').get(k);return r?r.v:d};
const setSet=(k,v)=>db.prepare('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k,String(v));
const attempts=new Map();
function rate(key){const t=Date.now(),a=(attempts.get(key)||[]).filter(x=>t-x<600000);attempts.set(key,a);return a.length>=10}
function fail(key){const a=attempts.get(key)||[];a.push(Date.now());attempts.set(key,a)}
/* CHAT FIX v0.53: normal chat par 10 msg/10min wala login-rate lag gaya tha —
   11th message se send band, admin ko show hi nahi hota tha. Chat ke liye
   alag bada limit: 60 message/minute, sirf spam rokne ke liye. */
function rateWin(key,limit,ms){const t=Date.now(),a=(attempts.get(key)||[]).filter(x=>t-x<ms);a.push(t);attempts.set(key,a);return a.length>limit}
function send(res,code,obj){let buf=Buffer.from(JSON.stringify(obj));
 const ae=(res.__req&&res.__req.headers['accept-encoding'])||'';
 if(buf.length>1024&&/\bgzip\b/.test(ae)){buf=zlib.gzipSync(buf,{level:6});
  res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store','Content-Encoding':'gzip','Content-Length':buf.length,'Vary':'Accept-Encoding'});}
 else res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store','Content-Length':buf.length});
 res.end(buf)}
function body(req){return new Promise(r=>{const chunks=[];let len=0,big=false;
 req.on('data',c=>{len+=c.length;if(len>16000000){big=true;chunks.length=0;return}chunks.push(c)});
 req.on('end',()=>{if(big)return r({__tooBig:true});
  try{r(JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}'))}catch{r({})}});req.on('error',()=>r({}))})}
function auth(req){const t=(req.headers.authorization||'').replace('Bearer ','');if(!t)return null;const s=db.prepare('SELECT account_id FROM sessions WHERE token=? AND revoked IS NULL').get(t);return s?expireBan(db.prepare('SELECT * FROM accounts WHERE id=?').get(s.account_id)):null}
function adminAuth(req){const t=(req.headers.authorization||'').replace('Bearer ','');if(!t)return null;const s=db.prepare('SELECT admin_id FROM admin_sessions WHERE token=?').get(t);return s?db.prepare('SELECT * FROM admins WHERE id=?').get(s.admin_id):null}
const parseJ=x=>{try{return x?JSON.parse(x):null}catch{return null}};
/* LOAD FIX: 2-3s wale /api/me + notification poll ke liye session/account cache.
   Koi bhi write dataVersion badha deta hai, isliye ban/badge/freeze turant dikhega,
   par bina badlaav ke hazaaro poll DB ko chhue bina jawab payenge. */
const sessCache=new Map(),accCache=new Map();
function authLite(req){const t=(req.headers.authorization||'').replace('Bearer ','');if(!t)return null;
 let sc=sessCache.get(t);
 if(!sc||sc.exp<Date.now()){const row=db.prepare('SELECT account_id FROM sessions WHERE token=? AND revoked IS NULL').get(t);
  if(!row){sessCache.delete(t);return null}
  sc={id:row.account_id,exp:Date.now()+30000};if(sessCache.size>20000)sessCache.clear();sessCache.set(t,sc);}
 let ac=accCache.get(sc.id);
 if(!ac||ac.v!==dataVersion){const a=expireBan(db.prepare('SELECT * FROM accounts WHERE id=?').get(sc.id));
  if(!a){sessCache.delete(t);return null}
  ac={a,v:dataVersion};if(accCache.size>20000)accCache.clear();accCache.set(sc.id,ac);}
 return ac.a}
/* EK ID = EK PHONE: naya login hote hi purane phone ka session revoked.
   Purana phone 1s poll me kicked:true pakad kar English message ke saath
   login page par auto-logout ho jayega. Cache bhi turant saaf. */
function kickOldSessions(accountId){
 try{db.prepare("DELETE FROM sessions WHERE account_id=? AND revoked IS NOT NULL AND created<?").run(accountId,new Date(Date.now()-30*86400000).toISOString())}catch(e){}
 db.prepare("UPDATE sessions SET revoked=? WHERE account_id=? AND revoked IS NULL").run('other_device:'+now(),accountId);
 for(const[k,v]of sessCache)if(v&&v.id===accountId)sessCache.delete(k);
}
const OTHER_DEVICE_MSG='Your account was logged in on another phone. You have been logged out from this phone. Only one phone can stay logged in at a time.';
const pub=a=>{if(!a)return null;let ban=null;
 if(a.status&&a.status!=='active'&&!a.ban_type)ban={type:a.status==='frozen'?'freeze':'perm',until:null,at:a.ban_at?new Date(a.ban_at).getTime():Date.now(),reason:a.ban_reason||''};
 if(a.ban_type){ban={type:a.ban_type,until:a.ban_until?new Date(a.ban_until).getTime():null,at:a.ban_at?new Date(a.ban_at).getTime():Date.now(),reason:a.ban_reason||''};Object.assign(ban,parseJ(a.ban_proof)||{})}
 const warning=(a.warning_text&&a.warning_until&&new Date(a.warning_until)>new Date())?{text:a.warning_text,at:a.warning_at?new Date(a.warning_at).getTime():Date.now(),until:new Date(a.warning_until).getTime()}:null;
 return{id:a.id,uid:a.uid,gmail:a.gmail,name:a.real_name||a.name,ign:a.name,realName:a.real_name,status:a.status,ban,warning,xp:a.xp,matches:a.matches,tag:a.pgaid||('#'+String(10000+a.id)),pgaid:a.pgaid||('#'+String(10000+a.id)),pfp:a.pfp||'',pfpAt:a.pfp_at?new Date(a.pfp_at).getTime():null,banner:a.banner||'',pgaIdClaimed:true,blueTick:!!(a.blue_tick||a.badge),verified:!!(a.blue_tick||a.badge),badge:!!(a.blue_tick||a.badge),pgaBadge:!!(a.blue_tick||a.badge),badgeStatus:a.badge_status||'',pgaSeq:parseInt(String(a.pgaid||'').replace(/\D/g,''),10)||(10000+a.id),kills:a.kills||0,wins:a.wins||0,level:Math.floor(Math.sqrt((a.xp||0)/100))+1,createdAt:a.created?new Date(a.created).getTime():null,lastLoginAt:a.last_login?new Date(a.last_login).getTime():null,editedAt:a.edited_at||null,blockCall:!!a.block_call,blockChat:!!a.block_chat,blockCallUntil:a.block_call_until?new Date(a.block_call_until).getTime():null,blockChatUntil:a.block_chat_until?new Date(a.block_chat_until).getTime():null,blockCallPermanent:!!a.block_call&&!a.block_call_until,blockChatPermanent:!!a.block_chat&&!a.block_chat_until,warningCount:a.warning_count||0,freezeCount:a.freeze_count||0,tempBanCount:a.temp_ban_count||0,permBanCount:a.perm_ban_count||0,discipline:{warningCount:a.warning_count||0,freezeCount:a.freeze_count||0,tempBanCount:a.temp_ban_count||0,permBanCount:a.perm_ban_count||0}}};
const pubLite=a=>{const r=pub(a);if(!r)return r;r.pfpFlag=!!a.pfp;r.pfpLen=a.pfp?a.pfp.length:0;delete r.pfp;delete r.gmail;delete r.realName;
 r.bannerFlag=!!a.banner;delete r.banner;
 if(r.ban){delete r.ban.proofData;delete r.ban.proofClipId}return r};
function blockUntilText(until){if(!until)return 'permanently';const ms=new Date(until).getTime()-Date.now();const d=Math.ceil(ms/86400000);return 'for '+d+' day'+(d===1?'':'s')+' (until '+new Date(until).toLocaleString('en-IN',{day:'numeric',month:'short',year:'numeric',hour:'numeric',minute:'2-digit',timeZone:'Asia/Kolkata'})+')'}
function expireBan(a){if(!a)return a;let changed=false;const t=Date.now();
 if(a.status&&a.status!=='active'&&!a.ban_type){db.prepare("UPDATE accounts SET ban_type=? WHERE id=?").run(a.status==='frozen'?'freeze':'perm',a.id);changed=true}
 if(a.ban_type&&a.status==='active'&&!(a.ban_type==='temp'&&a.ban_until&&new Date(a.ban_until).getTime()<=t)){db.prepare("UPDATE accounts SET status=? WHERE id=?").run(a.ban_type==='freeze'?'frozen':'banned',a.id);changed=true}
 if(!a.pgaid){db.prepare("UPDATE accounts SET pgaid='#'||(10000+id) WHERE id=?").run(a.id);changed=true}
 if(a.ban_type==='temp'&&a.ban_until&&new Date(a.ban_until).getTime()<=t){db.prepare("UPDATE accounts SET status='active',ban_type=NULL,ban_until=NULL,ban_reason=NULL,ban_proof=NULL,ban_at=NULL WHERE id=?").run(a.id);changed=true}
 if(a.block_call&&a.block_call_until&&new Date(a.block_call_until).getTime()<=t){db.prepare('UPDATE accounts SET block_call=0,block_call_until=NULL WHERE id=?').run(a.id);changed=true}
 if(a.block_chat&&a.block_chat_until&&new Date(a.block_chat_until).getTime()<=t){db.prepare('UPDATE accounts SET block_chat=0,block_chat_until=NULL WHERE id=?').run(a.id);changed=true}
 return changed?db.prepare('SELECT * FROM accounts WHERE id=?').get(a.id):a}
const normName=x=>String(x||'').toLowerCase().replace(/[^a-z0-9\u0900-\u097f]/g,'');
const similar=(a,b)=>{a=normName(a);b=normName(b);return !!a&&!!b&&(a===b||(a.length>=4&&b.includes(a))||(b.length>=4&&a.includes(b)))};
function seedMatch(){if(db.prepare('SELECT COUNT(*) c FROM matches').get().c)return;
 const opts={minRank:getSet('min_rank','Diamond'),perspective:getSet('perspective','TPP'),charSkill:getSet('char_skill','On'),gunAttr:getSet('gun_attr','Off'),headshotOnly:getSet('headshot_only','Off'),airdrop:getSet('airdrop','On'),roomType:getSet('room_type','Custom Room'),extraRules:JSON.parse(getSet('extra_rules','[]')||'[]')};
 db.prepare('INSERT INTO matches(id,name,type,mode,map,match_time,room_id,room_pass,entry_price,prize_pool,opts,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
 .run('m-default','FREE MATCH','free',MODES[getSet('mode')]?getSet('mode'):'squad',getSet('map','Bermuda'),getSet('booking_open')==='1'?getSet('match_time')||null:null,getSet('room_id'),getSet('room_password'),parseInt(getSet('entry_price','0'))||0,parseInt(getSet('prize_pool','0'))||0,JSON.stringify(opts),now());
 db.prepare("UPDATE bookings SET match_id='m-default' WHERE match_id IS NULL OR match_id=''").run();}
/* ONE-TIME FACTORY RESET (2026-12-14 order): sab player ID + tournament data
   saaf, sirf admin panel/admins bache. Marker settings me save hota hai
   (Turso par bhi), isliye ye sirf EK baar chalega — naye account/update
   par dobara data nahi udega. */
const RESET_VERSION='reset-2026-12-14-v1';
function factoryReset(force){
 const done=(db.prepare('SELECT v FROM settings WHERE k=?').get('factory_reset_version')||{}).v;
 if(!force&&done===RESET_VERSION)return false;
 for(const t of ['match_records','bookings','tickets','proofs','notifications','records','reset_requests','clips','otp_codes','sessions','matches','accounts'])
   db.prepare('DELETE FROM '+t).run();
 for(const k of ['mode','map','match_time','booking_open','room_id','room_password','entry_price','prize_pool','min_rank','perspective','char_skill','gun_attr','headshot_only','airdrop','room_type','extra_rules'])
   db.prepare('DELETE FROM settings WHERE k=?').run(k);
 db.prepare('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run('factory_reset_version',RESET_VERSION);
 console.log('Factory reset done: player/tournament data cleared, admins kept');
 return true;}
/* seedMatch() initDb() me restore ke baad chalta hai */
const getMatch=id=>id?db.prepare('SELECT * FROM matches WHERE id=?').get(String(id)):db.prepare('SELECT * FROM matches ORDER BY CASE WHEN match_time IS NULL THEN 1 ELSE 0 END,match_time,created').get();
const allMatches=()=>db.prepare('SELECT * FROM matches ORDER BY CASE WHEN match_time IS NULL THEN 1 ELSE 0 END,match_time,created').all();
function isBooked(m,a){if(!m||!a)return null;let bk=db.prepare('SELECT * FROM bookings WHERE match_id=? AND captain_id=?').get(m.id,a.id);
 if(!bk)bk=db.prepare('SELECT * FROM bookings WHERE match_id=?').all(m.id).find(x=>{try{return JSON.parse(x.players).some(pl=>String(pl.uid)===String(a.uid))}catch{return false}});
 return bk||null}
function matchEndMs(m){if(!m||!m.match_time)return null;let o={};try{o=JSON.parse(m.opts||'{}')}catch{}const s=new Date(m.match_time).getTime(),e=o.endTime?new Date(o.endTime).getTime():0;return (e&&e>s)?e:s+90*60000} /* manual Live End, warna auto 1.5 ghanta */
function roomVisible(m){return !!(m&&m.match_time&&(m.room_id||m.room_pass||m.room_qr)&&Date.now()>=new Date(m.match_time).getTime()-10*60*1000&&Date.now()<=Math.max(new Date(m.match_time).getTime()+3*3600000,matchEndMs(m)||0))} /* room match ke 3 ghante baad band, manual Live End lamba ho to tab tak */
function bookingOpen(m){m=m||getMatch();return !!(m&&m.match_time&&new Date(m.match_time).getTime()>Date.now())}
/* XP/TOTAL MATCH v0.65: booking par sirf +50 XP (ek baar). Total Match +1 aur
   played +100 XP sirf LIVE END ke baad, server par ek hi baar (counted flag).
   Purani bookings ka match booking-time par pehle hi jud chuka tha, isliye pehli
   baar unhe counted mark kar do — dobara nahi judega, notification repeat nahi. */

/* AUTO MATCH RECORD v0.67+v0.68 (Abdullah 2026-12-15): match ka Live End
   (manual end ya auto start+1.5h) hote hi record khud Match Records me
   folder ban kar save — FREE MATCHES #1, #2... har match ka alag folder.
   v0.68 ONLY REGISTERED: slot ke player database (accounts) me check honge
   — jis UID ka account registered nahi, uska naam record me aayega hi
   nahi. Naam slot se auto (account wala naam+PGAID), admin ko bas har
   naam ke aage KILLS bharna hai, OK dabate hi kills/XP/leaderboard auto
   update (delta hisaab — dobara OK par double nahi, kills theek karke
   phir OK karo to sirf farak judega). Manual ADD MATCH RECORD waisa hi. */
function regAccByUid(uid){uid=String(uid||'').replace(/\D/g,'');if(!uid)return null;
 return db.prepare('SELECT * FROM accounts WHERE uid=?').get(uid)||null}
function regSlotPlayers(players,seen){const out=[];
 for(const x of (players||[])){const a=regAccByUid(x&&x.uid);if(!a)continue; /* unregistered = record me naam nahi */
  if(seen){if(seen.has(String(a.uid)))continue;seen.add(String(a.uid))}
  out.push({name:a.name||a.ign||'',uid:String(a.uid),pgaid:a.pgaid||'',registered:true})}
 return out}
function autoRecordEndedMatches(){try{
 const t=Date.now();
 for(const m of allMatches()){
  if(!m.match_time)continue;
  const end=matchEndMs(m);if(!end||end>t)continue;
  const key=m.id+'|'+m.match_time;
  if(db.prepare('SELECT id FROM match_records WHERE record_key=?').get(key))continue;
  /* XP double glitch rok (2026-12-17 check): live end ke baad admin match
     time edit kar de to record_key badal jata tha aur dusra folder ban jata
     tha — dono folder me kills OK karne se kills/XP double ho sakta tha.
     Same match ka folder 6 ghante ke andar pehle se hai to dusra mat banao;
     hafte baad wahi match dobara ho to naya folder banega. */
  const dupRec=db.prepare('SELECT start_time FROM match_records WHERE match_id=?').all(m.id)
   .some(r=>Math.abs(new Date(r.start_time).getTime()-new Date(m.match_time).getTime())<6*3600000);
  if(dupRec)continue;
  const bks=db.prepare('SELECT bk.*,a.uid AS cap_uid,a.name AS cap_name,a.pgaid AS cap_pgaid FROM bookings bk LEFT JOIN accounts a ON a.id=bk.captain_id WHERE bk.match_id=? ORDER BY bk.slot').all(m.id);
  const seenUid=new Set();
  const slots=bks.map(bk=>{let pl=[];try{pl=JSON.parse(bk.players||'[]')}catch{}
   return{slot:bk.slot,team:bk.team,rank:bk.rank||'',captainUid:bk.cap_uid||'',captainName:bk.cap_name||'',captainPgaid:bk.cap_pgaid||'',
    players:regSlotPlayers(pl,seenUid)}}).filter(x=>x.players.length); /* sirf registered wale slot record me */
  const type=m.type||'free';
  const seq=(db.prepare('SELECT COUNT(*) c FROM match_records WHERE type=?').get(type).c||0)+1;
  const folder=(type==='free'?'FREE MATCHES':String(m.name||'MATCH').toUpperCase())+' #'+seq;
  db.prepare('INSERT OR IGNORE INTO match_records(record_key,match_id,folder,title,type,mode,map,start_time,end_time,room_id,slots,entries,applied,status,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
   .run(key,m.id,folder,m.name,type,m.mode,m.map||'Bermuda',m.match_time,new Date(end).toISOString(),m.room_id||'',JSON.stringify(slots),'[]','{}','pending_kills',now(),now());
 }
}catch(e){console.error('autoRecord',e.message)}}
function pubMatchRecord(r){let slots=[],entries=[],applied={};
 try{slots=JSON.parse(r.slots||'[]')}catch{} try{entries=JSON.parse(r.entries||'[]')}catch{} try{applied=JSON.parse(r.applied||'{}')}catch{}
 /* v0.68: purane (v0.67) folder me bhi sirf registered naam dikhega —
    database me account nahi to naam record se gayab, count bhi wahi. */
 const seenUid=new Set();
 slots=slots.map(x=>({...x,players:regSlotPlayers(x.players||[],seenUid)})).filter(x=>x.players.length);
 const regUids=new Set();slots.forEach(x=>x.players.forEach(p=>regUids.add(p.uid)));
 entries=entries.filter(e=>e&&regUids.has(String(e.uid||'')));
 const cleanApplied={};for(const k of Object.keys(applied)){const v=applied[k];
  if(v&&v.registered&&regUids.has(String(v.uid||'')))cleanApplied[k]=v}
 return{id:r.id,folder:r.folder,title:r.title,type:r.type,mode:r.mode,map:r.map,startTime:r.start_time,endTime:r.end_time,roomId:r.room_id||'',
  slots,entries,applied:cleanApplied,status:r.status||'pending_kills',created:r.created,updated:r.updated,
  bookedSlots:slots.length,totalPlayers:slots.reduce((n,s)=>n+((s.players||[]).length),0)}}
let __settleAt=0;
function settleEndedBookings(){const t=Date.now();if(t-__settleAt<4000)return;__settleAt=t;
 autoRecordEndedMatches();
 try{
  if(!getSet('xp_settle_v65')){db.prepare('UPDATE bookings SET counted=1 WHERE COALESCE(counted,0)=0').run();setSet('xp_settle_v65','1');return}
  const rows=db.prepare('SELECT bk.id,bk.captain_id,m.name,m.match_time,m.opts FROM bookings bk JOIN matches m ON m.id=bk.match_id WHERE COALESCE(bk.counted,0)=0').all();
  for(const r of rows){const end=matchEndMs(r);if(!end||end>t)continue;
   const up=db.prepare('UPDATE bookings SET counted=1 WHERE id=? AND COALESCE(counted,0)=0').run(r.id);
   if(!up.changes)continue;
   db.prepare('UPDATE accounts SET xp=COALESCE(xp,0)+100,matches=COALESCE(matches,0)+1 WHERE id=?').run(r.captain_id);
   const a=db.prepare('SELECT xp,matches FROM accounts WHERE id=?').get(r.captain_id);
   playerNotif(r.captain_id,'🏆 '+r.name+' played! +100 XP boost — Total Matches '+(a?a.matches:1)+', Level '+(Math.floor(Math.sqrt(((a&&a.xp)||0)/100))+1)+'.','winner');}
 }catch(e){}}
function pubMatch(m,a,admin){const md=MODES[m.mode]||MODES.squad;let o={};try{o=JSON.parse(m.opts||'{}')}catch{}
 const booked=db.prepare('SELECT bk.slot,bk.team,a.pfp AS cap_pfp FROM bookings bk LEFT JOIN accounts a ON a.id=bk.captain_id WHERE bk.match_id=? ORDER BY bk.slot').all(m.id).map(x=>({slot:x.slot,team:x.team,captainPfp:(x.cap_pfp&&String(x.cap_pfp).startsWith('data:image/')&&x.cap_pfp.length<=200000)?x.cap_pfp:''})); /* SLOT PFP (Abdullah 2026-12-17): booked slot par captain ki PFP, na ho to client eagle dikhayega */
 const mine=a?isBooked(m,a):null,vis=roomVisible(m)&&(admin||!!mine);
 return{id:m.id,title:m.name,name:m.name,type:m.type||'free',map:m.map||'Bermuda',note:(m.type==='free'?'No Prize Pool · Only Practice':''),mode:m.mode,slots:md.slots,perSlot:md.perSlot,booked,matchTime:m.match_time,matchEndTime:o.endTime||null,bookingOpen:bookingOpen(m),minRank:o.minRank||'Diamond',perspective:o.perspective||'TPP',charSkill:o.charSkill||'On',gunAttr:o.gunAttr||'Off',headshotOnly:o.headshotOnly||'Off',airdrop:o.airdrop||'On',roomType:o.roomType||'Custom Room',entryPrice:m.entry_price||0,prizePool:m.prize_pool||0,extraRules:o.extraRules||[],createdAt:m.created?new Date(m.created).getTime():null,
 myBooking:mine?{slot:mine.slot,team:mine.team,players:JSON.parse(mine.players),rank:mine.rank||''}:null,
 room:vis?{roomId:m.room_id,password:m.room_pass,qr:m.room_qr||''}:null,roomLocked:!vis,roomNote:'Chaaro bande group me rehkar join karo — bina chaaro ke join nahi hoga, ye esports tournament hai, normal custom nahi.',
 ...(admin?{roomId:m.room_id||'',roomPass:m.room_pass||'',roomQr:m.room_qr||''}:{})}}
function saveMatch(b,existing){const name=String(b.name||b.title||(existing&&existing.name)||'').trim().slice(0,60);
 if(!name)return{error:'Match name is required'};
 const type=['free','custom','paid'].includes(b.type)?b.type:(existing?existing.type:'free');
 const mode=MODES[b.mode]?b.mode:(existing?existing.mode:'squad');
 let mt=b.matchTime!==undefined?(b.matchTime?new Date(b.matchTime):null):(existing&&existing.match_time?new Date(existing.match_time):null);
 if(mt&&isNaN(mt))return{error:'Set a valid match date and time'};
 let o={};try{o=JSON.parse((existing&&existing.opts)||'{}')}catch{}
 for(const[k,src]of[['minRank','minRank'],['perspective','perspective'],['charSkill','charSkill'],['gunAttr','gunAttr'],['headshotOnly','headshotOnly'],['airdrop','airdrop'],['roomType','roomType']])if(b[src]!=null)o[k]=b[src];
 if(Array.isArray(b.extraRules))o.extraRules=b.extraRules.slice(0,20);
 if(b.matchEndTime!==undefined){if(b.matchEndTime){const et=new Date(b.matchEndTime);if(isNaN(et))return{error:'Set a valid Live End date and time'};if(!mt)return{error:'Live End ke liye pehle Live Start date/time set karo'};if(et<=mt)return{error:'Live End, Live Start ke baad ka hona chahiye'};o.endTime=et.toISOString()}else delete o.endTime}
 else if(o.endTime&&(!mt||new Date(o.endTime)<=mt))delete o.endTime; /* start badla to purana galat end auto par wapas */
 let roomQr=b.roomQr!==undefined?String(b.roomQr||''):(existing?existing.room_qr||'':'');
 if(roomQr&&(!roomQr.startsWith('data:image/')||roomQr.length>3000000))return{error:'Room QR photo chhoti image me bhejo (3MB se kam)'};
 const vals=[name,type,mode,b.map||(existing&&existing.map)||'Bermuda',mt?mt.toISOString():null,
  b.roomId!=null?String(b.roomId):(existing?existing.room_id||'':''),b.roomPass!=null?String(b.roomPass):(existing?existing.room_pass||'':''),
  type==='free'?0:Math.max(0,parseInt(b.entryPrice??(existing?existing.entry_price:0))||0),
  Math.max(0,parseInt(b.prizePool??(existing?existing.prize_pool:0))||0),JSON.stringify(o),roomQr];
 if(existing){if(existing.mode!==mode)db.prepare('DELETE FROM bookings WHERE match_id=?').run(existing.id);
  db.prepare('UPDATE matches SET name=?,type=?,mode=?,map=?,match_time=?,room_id=?,room_pass=?,entry_price=?,prize_pool=?,opts=?,room_qr=? WHERE id=?').run(...vals,existing.id);
  return{match:getMatch(existing.id)}}
 const id='m-'+crypto.randomBytes(6).toString('hex');
 db.prepare('INSERT INTO matches(id,name,type,mode,map,match_time,room_id,room_pass,entry_price,prize_pool,opts,room_qr,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,...vals,now());
 return{match:getMatch(id)}}
const MIME={'.html':'text/html','.jpg':'image/jpeg','.webp':'image/webp','.mp3':'audio/mpeg','.js':'text/javascript','.css':'text/css','.png':'image/png','.txt':'text/plain','.xml':'application/xml'};
const server=http.createServer(async(req,res)=>{
 res.__req=req;
 const u=new URL(req.url,'http://x'),p=u.pathname;
 try{
 if(p.startsWith('/api/')){
  const b=req.method==='POST'?await body(req):{};
  if(b.__tooBig)return send(res,413,{error:'Proof file is too large. Send a smaller photo/clip.'});
  if(!['/api/signup','/api/login','/api/logout','/api/me','/api/matches','/api/match','/api/forgot','/api/support','/api/support/mine','/api/support/presence','/api/profile/pfp','/api/profile/banner'].includes(p)||p.startsWith('/api/call/')&&!p.startsWith('/api/admin/')){
    const ba=auth(req);if(ba&&ba.status!=='active')return send(res,403,{error:banMessage(ba),banned:true,account:pub(ba)});}
  if(p==='/api/signup'&&req.method==='POST'){
   const name=b.name,realName=b.realName,password=String(b.password||'').trim(),age16=b.age16;
   const uid=normUid(b.uid),gmail=normGmail(b.gmail);
   if(!uid||!gmail||!name||!password)return send(res,400,{error:'UID, Gmail, name and password are required'});
   if(age16===false)return send(res,400,{error:'Please confirm you are 16+'});
   if(!/^\d{4,20}$/.test(uid))return send(res,400,{error:'Enter a valid numeric Free Fire UID'});
   if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(gmail))return send(res,400,{error:'Enter a valid Gmail address'});
   const deviceId=String(b.deviceId||'').slice(0,80);
   if(deviceId){const dev=expireBan(db.prepare('SELECT * FROM accounts WHERE device_id=?').get(deviceId));if(dev)return send(res,409,{error:dev.status!=='active'?banMessage(dev):'This device already has a PGA ESPORTS account ('+(dev.pgaid||('#'+(10000+dev.id)))+'). One device can create only one account. Please log in with that account.',banned:dev.status!=='active',account:dev.status!=='active'?pub(dev):undefined});}
   const dupUid=expireBan(db.prepare('SELECT * FROM accounts WHERE uid=?').get(uid));
   if(dupUid)return send(res,409,{error:dupUid.status!=='active'?banMessage(dupUid):'This UID is already registered. One UID can have only one account. Please log in instead.',banned:dupUid.status!=='active',account:dupUid.status!=='active'?pub(dupUid):undefined});
   const dupGmail=expireBan(db.prepare('SELECT * FROM accounts WHERE gmail=?').get(gmail));
   if(dupGmail)return send(res,409,{error:dupGmail.status!=='active'?banMessage(dupGmail):'This Gmail is already registered. One Gmail can have only one account. Please log in instead.',banned:dupGmail.status!=='active',account:dupGmail.status!=='active'?pub(dupGmail):undefined});
   /* SIGNUP FAST v0.55 + UNLIMITED v0.56: account create par koi limit nahi —
      kitne bhi account ban sakte hain. Recovery code band ho chuka tha phir
      bhi uska dusra scrypt hash signup ko dugna slow karta tha — ab sirf
      password ka EK hash, ek tap me create. */
   let r;
   try{r=db.prepare('INSERT INTO accounts(uid,gmail,name,real_name,pass,recovery,created,device_id) VALUES(?,?,?,?,?,?,?,?)').run(uid,gmail,name,realName||'',await hashAsync(password),'',now(),deviceId||null);db.prepare("UPDATE accounts SET pgaid='#'||(10000+id) WHERE id=?").run(r.lastInsertRowid);}
   catch(e){if(/UNIQUE/i.test(e.message))return send(res,409,{error:'This UID or Gmail is already registered. One UID and one Gmail can have only one account. Please log in instead.'});throw e}
   const t=tok();db.prepare('INSERT INTO sessions(token,account_id,created) VALUES(?,?,?)').run(t,r.lastInsertRowid,now());db.prepare('INSERT INTO notifications(text,created) SELECT ?,? WHERE NOT EXISTS(SELECT 1 FROM notifications WHERE text=?)').run('New player registered: '+name+' (UID '+uid+')',now(),'New player registered: '+name+' (UID '+uid+')');
   return send(res,200,{token:t,account:pub(db.prepare('SELECT * FROM accounts WHERE id=?').get(r.lastInsertRowid))}); /* recovery code hata — Gmail OTP */
  }
  if(p==='/api/login'&&req.method==='POST'){
   if(rate('login:'+b.uid))return send(res,429,{error:'Too many attempts. Please wait 10 minutes.'});
   const raw=String(b.uid||b.gmail||b.id||'').trim();
   const idf=raw.includes('@')?normGmail(raw):normUid(raw);
   const pga=/^(?:#|pgaid:?\s*#?\s*)?(\d{5,})$/.test(raw.toLowerCase())&&!/^\d{9,}$/.test(raw)?'#'+raw.replace(/\D/g,''):null;
   let a=expireBan(db.prepare('SELECT * FROM accounts WHERE uid=? OR gmail=? OR pgaid=?').get(idf,idf,pga));
   if(a&&a.status!=='active')return send(res,403,{error:banMessage(a),banned:true,account:pub(a)});
   if(!a)return send(res,404,{error:'No account found for this UID/Gmail. Please sign up first with this UID + Gmail, then log in.'});
   if(!await verifyAsync(String(b.password||'').trim(),a.pass)){fail('login:'+b.uid);return send(res,401,{error:'Wrong password for this UID/Gmail. Tap the eye button, check the password and try again. Do not sign up again.'})}
   if(b.deviceId&&!a.device_id)db.prepare('UPDATE accounts SET device_id=? WHERE id=?').run(String(b.deviceId).slice(0,80),a.id);
   db.prepare('UPDATE accounts SET last_login=? WHERE id=?').run(now(),a.id);a.last_login=now();
   kickOldSessions(a.id); /* ek ID ek phone — purana phone auto logout */
   const t=tok();db.prepare('INSERT INTO sessions(token,account_id,created) VALUES(?,?,?)').run(t,a.id,now());
   return send(res,200,{token:t,account:pub(a)});
  }
  if(p==='/api/logout'){const t=(req.headers.authorization||'').replace('Bearer ','');db.prepare('DELETE FROM sessions WHERE token=?').run(t);return send(res,200,{ok:true})}
  if(p==='/api/me'){settleEndedBookings();const lite=u.searchParams.get('lite')==='1';const a=lite?authLite(req):auth(req);
   if(a)return send(res,200,{account:lite?pubLite(a):pub(a)});
   const tk=(req.headers.authorization||'').replace('Bearer ','');
   const rv=tk?db.prepare('SELECT revoked FROM sessions WHERE token=?').get(tk):null;
   if(rv&&rv.revoked)return send(res,401,{error:OTHER_DEVICE_MSG,kicked:true,code:'OTHER_DEVICE'});
   return send(res,401,{error:'Please log in'})}
  if(p==='/api/profile/edit'&&req.method==='POST'){
   const a=auth(req);if(!a)return send(res,401,{error:'Please log in'});
   if(a.edited_at&&Date.now()-new Date(a.edited_at).getTime()<7*86400000)return send(res,403,{error:'Profile can be edited once in 7 days'});
   const name=String(b.name||a.name).trim();if(!name)return send(res,400,{error:'Name is required'});
   db.prepare('UPDATE accounts SET name=?,real_name=?,edited_at=? WHERE id=?').run(name,String(b.realName??a.real_name??''),now(),a.id);
   return send(res,200,{account:pub(db.prepare('SELECT * FROM accounts WHERE id=?').get(a.id))});
  }
  if(p==='/api/matches'){settleEndedBookings();const a=auth(req);return send(res,200,{matches:allMatches().map(m=>pubMatch(m,a))})}
  if(p==='/api/match'){const m=getMatch(u.searchParams.get('id'));if(!m)return send(res,404,{error:'Match not found'});return send(res,200,pubMatch(m,auth(req)))}
  if(p==='/api/book'&&req.method==='POST'){
   const a=auth(req);if(!a)return send(res,401,{error:'Please log in'});
   const m=getMatch(b.matchId);if(!m)return send(res,404,{error:'Match not found'});
   if(!bookingOpen(m))return send(res,403,{error:'Slot booking is not open yet for '+m.name+'. Wait for the match announcement.'});
   const slot=parseInt(b.slot),players=b.players||[],md=MODES[m.mode]||MODES.squad;
   if(!(slot>=1&&slot<=md.slots))return send(res,400,{error:'Choose a slot from 1 to '+md.slots});
   if(!b.team||players.length!==md.perSlot||players.some(x=>!(x.name||x.ign)))return send(res,400,{error:'Team name and all '+md.perSlot+' player UID(s)/name(s) are required'});
   const norm=players.map(x=>({name:x.name||x.ign,uid:String(x.uid).replace(/\D/g,'')}));
   if(norm.some(x=>!/^\d{4,20}$/.test(x.uid)))return send(res,400,{error:'Enter valid numeric UID for every player'});
   if(new Set(norm.map(x=>x.uid)).size!==md.perSlot)return send(res,400,{error:'All player UIDs must be different'});
   if(db.prepare('SELECT id FROM bookings WHERE match_id=? AND slot=?').get(m.id,slot))return send(res,409,{error:'This slot is already booked in '+m.name});
   if(isBooked(m,a))return send(res,409,{error:'Your team is already booked in '+m.name});
    const takenUids=new Set();for(const bk of db.prepare('SELECT players FROM bookings WHERE match_id=?').all(m.id)){try{JSON.parse(bk.players).forEach(pl=>takenUids.add(String(pl.uid)))}catch{}}
    const dupP=norm.find(x=>takenUids.has(x.uid));if(dupP)return send(res,409,{error:'Player UID '+dupP.uid+' is already booked in another squad in '+m.name+'. One UID can play in only one squad.'});
   db.prepare('INSERT INTO bookings(slot,team,captain_id,players,created,rank,mode,match_id) VALUES(?,?,?,?,?,?,?,?)').run(slot,b.team,a.id,JSON.stringify(norm),now(),b.rank||'',m.mode,m.id);
   db.prepare('UPDATE accounts SET xp=COALESCE(xp,0)+50 WHERE id=?').run(a.id); /* +50 XP ek baar; Total Match Live End par settleEndedBookings se */
   db.prepare('INSERT INTO records(title,detail,created) VALUES(?,?,?)').run(m.name+' booking',(MODES[m.mode].label)+' Slot '+slot+' '+b.team,now());
   db.prepare('INSERT INTO notifications(text,slot,team,created) VALUES(?,?,?,?)').run('🎟️ '+m.name+' — Slot '+slot+' booked by '+b.team+' ('+MODES[m.mode].label+', Captain '+a.name+', UID '+a.uid+(b.rank?', Rank '+b.rank:'')+')',slot,b.team,now());
   return send(res,200,{ok:true,matchId:m.id,slot,team:b.team});
  }
  if(p==='/api/my-bookings'||p==='/api/my-booking'){
   const a=auth(req);if(!a)return send(res,401,{error:'Please log in'});
   const list=allMatches().map(m=>{const bk=isBooked(m,a);if(!bk)return null;const vis=roomVisible(m);
     return{matchId:m.id,matchName:m.name,booking:{slot:bk.slot,team:bk.team,players:JSON.parse(bk.players)},matchTime:m.match_time,room:vis?{roomId:m.room_id,password:m.room_pass,qr:m.room_qr||''}:null,roomLocked:!vis}}).filter(Boolean);
   if(p==='/api/my-bookings')return send(res,200,{bookings:list});
   const one=b.matchId||u.searchParams.get('matchId')?list.find(x=>x.matchId===(b.matchId||u.searchParams.get('matchId'))):list[0];
   return send(res,200,one||{booking:null});
  }
  if(p==='/api/cancel-booking'&&req.method==='POST'){const a=auth(req);if(!a)return send(res,401,{error:'Please log in'});
   const m=getMatch(b.matchId);if(!m)return send(res,404,{error:'Match not found'});
   const bk0=db.prepare('SELECT counted FROM bookings WHERE match_id=? AND captain_id=?').get(m.id,a.id);
   const r=db.prepare('DELETE FROM bookings WHERE match_id=? AND captain_id=?').run(m.id,a.id);
    if(r.changes){db.prepare('UPDATE accounts SET xp=MAX(0,xp-?),matches=MAX(0,matches-?) WHERE id=?').run(bk0&&bk0.counted?150:50,bk0&&bk0.counted?1:0,a.id);
      db.prepare('INSERT INTO notifications(text,created) VALUES(?,?)').run('❌ '+m.name+' — booking cancelled by '+a.name+' (UID '+a.uid+')',now());}
   return send(res,200,{ok:true,matchId:m.id,removed:r.changes})}
  if(p==='/api/proof'&&req.method==='POST'){
   const a=auth(req);const type=b.proofType==='video'?'video':'image';
   const data=String(b.proofData||'');
   if((!data.startsWith('data:image/')&&!data.startsWith('data:video/'))||data.startsWith('data:image/svg'))return send(res,400,{error:'Send a photo or video proof file.'});
    if(!a){const ga=(b.uid&&b.gmail)?db.prepare('SELECT * FROM accounts WHERE uid=? AND gmail=?').get(normUid(b.uid),normGmail(b.gmail)):null;
      if(!ga)return send(res,401,{error:'Please log in to upload proof, or give your registered UID + Gmail.'});}
   if(data.length>14000000)return send(res,413,{error:'Proof file is too large. Send a smaller clip.'});
   const r=db.prepare('INSERT INTO proofs(account_id,uid,ign,name,proof_type,proof_data,proof_name,created) VALUES(?,?,?,?,?,?,?,?)')
     .run(a?a.id:null,a?a.uid:String(b.uid||'guest'),a?a.name:String(b.ign||'Guest'),a?(a.real_name||a.name):String(b.name||'Guest'),type,data,String(b.proofName||'proof').slice(0,160),now());
   db.prepare('INSERT INTO notifications(text,created) VALUES(?,?)').run('📎 Proof uploaded by '+(a?a.name:'Guest')+' (UID '+(a?a.uid:'guest')+') — admin review pending',now());
   if(a)db.prepare('INSERT INTO tickets(account_id,msg,proof,created,uid,ign) VALUES(?,?,?,?,?,?)')
     .run(a.id,'📎 Proof '+(type==='video'?'video':'photo')+' bheja: '+String(b.proofName||'proof').slice(0,80),data,now(),String(a.uid),a.name);
   return send(res,200,{ok:true,id:Number(r.lastInsertRowid),status:'pending'});
  }
  if(p==='/api/support'&&req.method==='POST'){
    const a=auth(req);const supKey='support:'+(a?a.uid:(req.headers['x-forwarded-for']||req.socket.remoteAddress||'guest'));if(rateWin(supKey,60,60000))return send(res,429,{error:'Too many messages in one minute. Wait a few seconds and send again.'});let msg=String(b.message||'').trim().slice(0,2000);
   const proofData=String(b.proofData||b.proof||'');
   if(proofData&&!/^(data:(image|video)\/|https?:\/\/)/.test(proofData))return send(res,400,{error:'Send a photo/video proof file or a valid link.'});
   if(proofData.length>14000000)return send(res,413,{error:'Proof file is too large. Send a smaller photo/clip.'});
   if(!msg&&proofData)msg='📎 Proof photo bheja';
   if(!msg)return send(res,400,{error:'Write a message first.'});
   const isLoginSupport=!!b.fromLogin||/LOGIN PAGE SUPPORT/i.test(msg);
   const isDenial=/not using|nahi use|no hack|hack nahi|banned|frozen|unban|login problem/i.test(msg);
   if(!isLoginSupport&&!isDenial&&/hacker|refund|cheat|hack/i.test(msg)&&!proofData)return send(res,400,{error:'No. Proof required — send a video proof link with details.'});
   let uid=a?String(a.uid):String(b.uid||'').replace(/\D/g,'');
   let acc=a||(uid?db.prepare('SELECT * FROM accounts WHERE uid=?').get(uid):null);
   if(!acc&&b.gmail)acc=db.prepare('SELECT * FROM accounts WHERE gmail=?').get(normGmail(b.gmail));
   if(!acc&&b.pgaid){const pg='#'+String(b.pgaid).replace(/\D/g,'');acc=db.prepare('SELECT * FROM accounts WHERE pgaid=?').get(pg)}
   if(acc)uid=String(acc.uid);
   if(!uid)return send(res,400,{error:'Write your PGAID, Free Fire UID or Gmail so admin can reply.'});
   acc=expireBan(acc);if(acc&&acc.block_chat)return send(res,403,{error:'🚫 Your chat is blocked by the admin '+blockUntilText(acc.block_chat_until)+'. You cannot send messages to the admin.',blockChat:true,blockChatUntil:acc.block_chat_until?new Date(acc.block_chat_until).getTime():null});
   if(!acc)return send(res,404,{error:'This UID is not registered. Sign up first with this UID, then message admin.'});
   const r=db.prepare('INSERT INTO tickets(account_id,msg,proof,created,uid,ign,quote_text,quote_who) VALUES(?,?,?,?,?,?,?,?)')
     .run(acc?acc.id:null,msg,proofData,now(),uid,acc?acc.name:String(b.ign||'Guest'),String(b.quote||'').slice(0,300),String(b.quoteWho||'').slice(0,60));
   db.prepare('INSERT INTO notifications(text,created) VALUES(?,?)').run('💬 Support message — UID '+uid+': '+msg.slice(0,120),now());
   return send(res,200,{ok:true,id:Number(r.lastInsertRowid),uid,reply:'Ticket sent to admin ✅ Admin ka jawab isi chat me UID par aayega.'});
  }
  if(p==='/api/support/presence'){
   const a=auth(req);const uid=a?String(a.uid):String(u.searchParams.get('uid')||'').replace(/\D/g,'');
   const exp=uid?(global.__pgaAdminPresence||{})[uid]:0;
   return send(res,200,{connected:!!(exp&&exp>Date.now())});
  }
  if(p==='/api/support/mine'){
   let a=auth(req);
   if(!a){const qu=String(u.searchParams.get('uid')||'').replace(/\D/g,''),qg=normGmail(u.searchParams.get('gmail')||'');
     if(qu&&qg)a=db.prepare('SELECT * FROM accounts WHERE uid=? AND gmail=?').get(qu,qg);
     }
   if(!a)return send(res,401,{error:'Please log in'});
   const rows=db.prepare('SELECT * FROM tickets WHERE account_id=? OR uid=? ORDER BY id DESC LIMIT 100').all(a.id,String(a.uid));
   return send(res,200,{uid:String(a.uid),tickets:rows.map(t=>({id:t.id,uid:t.uid||String(a.uid),ign:t.ign||a.name,message:t.msg,proof:t.proof||'',status:t.status,createdAt:t.created?new Date(t.created).getTime():null,adminReply:t.admin_reply||'',replyProof:t.reply_proof||'',repliedAt:t.replied_at?new Date(t.replied_at).getTime():null,replyBy:t.reply_by||'',quote:t.quote_text||'',quoteWho:t.quote_who||''}))});
  }
  if(p==='/api/forgot'&&req.method==='POST'){
   /* recovery code hata diya — ye sirf admin approval request hai, asal reset Gmail OTP se */
   const a=b.gmail?db.prepare('SELECT * FROM accounts WHERE uid=? AND gmail=?').get(normUid(b.uid),normGmail(b.gmail)):db.prepare('SELECT * FROM accounts WHERE uid=?').get(normUid(b.uid));
   if(!a)return send(res,404,{error:'Account not found. Check UID/Gmail.'});
   if(rate('forgot:'+a.uid))return send(res,429,{error:'Too many attempts. Please wait 10 minutes.'});
   fail('forgot:'+a.uid);db.prepare('INSERT INTO reset_requests(uid,gmail,note,created) VALUES(?,?,?,?)').run(a.uid,a.gmail,String(b.note||'Gmail OTP not working').slice(0,300),now());
   db.prepare('INSERT INTO notifications(text,created,kind) VALUES(?,?,?)').run('🔑 Password reset request — '+(a.pgaid||'')+' UID '+a.uid+' '+a.name,now(),'reset');
   return send(res,200,{ok:true,reply:'Request sent to admin. Send a clear Free Fire profile screenshot in support; it will be approved after UID match.'});
  }
  if(p==='/api/forgot/otp'&&req.method==='POST'){
   const a=db.prepare('SELECT * FROM accounts WHERE uid=? AND gmail=?').get(normUid(b.uid),normGmail(b.gmail));
   if(!a)return send(res,404,{error:'Account not found. Check UID + Gmail.'});
   if(rate('otp:'+a.uid))return send(res,429,{error:'Too many code requests. Please wait 10 minutes.'});
   const key=process.env.PGA_RESEND_API_KEY||process.env.RESEND_API_KEY||'';
    const brevoKey=process.env.PGA_BREVO_API_KEY||process.env.BREVO_API_KEY||'';
    const from=process.env.PGA_OTP_FROM||process.env.OTP_FROM||'';
    if((!key&&!brevoKey)||!from)return send(res,503,{error:'Gmail code sending is not switched on yet on the server. Request Admin Approval below.',emailNotConfigured:true});
    fail('otp:'+a.uid); /* cooldown/rate: fail send par bhi count */
    const code=String(crypto.randomInt(100000,1000000));
    db.prepare('DELETE FROM otp_codes WHERE account_id=?').run(a.id);
    db.prepare('INSERT INTO otp_codes(account_id,code_hash,expires,attempts,created) VALUES(?,?,?,?,?)')
      .run(a.id,await hashAsync(code),new Date(Date.now()+600000).toISOString(),0,now());
    const mail=key?await fetch('https://api.resend.com/emails',{method:'POST',signal:AbortSignal.timeout(10000),
      headers:{'Authorization':'Bearer '+key,'Content-Type':'application/json'},
      body:JSON.stringify({from,to:[a.gmail],subject:'PGA ESPORTS password reset code',
        text:'Your PGA ESPORTS password reset code is '+code+'. It works for 10 minutes. Never share this code with anyone.'})})
      :await fetch('https://api.brevo.com/v3/smtp/email',{method:'POST',signal:AbortSignal.timeout(10000),
      headers:{'api-key':brevoKey,'Content-Type':'application/json'},
      body:JSON.stringify({sender:{email:from,name:'PGA ESPORTS'},to:[{email:a.gmail}],subject:'PGA ESPORTS password reset code',
        textContent:'Your PGA ESPORTS password reset code is '+code+'. It works for 10 minutes. Never share this code with anyone.'})});
    if(!mail.ok){console.error('OTP mail fail',mail.status);db.prepare('DELETE FROM otp_codes WHERE account_id=?').run(a.id);return send(res,502,{error:'Gmail code could not be sent. Try again, or request Admin Approval.'})}
   return send(res,200,{ok:true,reply:'Code sent to your Gmail. Copy it from Gmail and paste it here — it works for 10 minutes.'});
  }
  if(p==='/api/forgot/otp/check'&&req.method==='POST'){
   /* code sirf check hota hai, khatam nahi — new password popup ke baad verify+update */
   const a=db.prepare('SELECT * FROM accounts WHERE uid=? AND gmail=?').get(normUid(b.uid),normGmail(b.gmail));
   if(!a)return send(res,404,{error:'Account not found. Check UID + Gmail.'});
   const row=db.prepare('SELECT * FROM otp_codes WHERE account_id=? ORDER BY id DESC').get(a.id);
   if(!row||new Date(row.expires)<new Date())return send(res,400,{error:'Code expired. Send a new code to Gmail.'});
   const att=db.prepare('UPDATE otp_codes SET attempts=attempts+1 WHERE id=? AND attempts<5').run(row.id);
   if(!att.changes)return send(res,429,{error:'Too many wrong codes. Send a new code to Gmail.'});
   if(!await verifyAsync(String(b.code||'').trim(),row.code_hash))
     return send(res,400,{error:'Wrong Gmail code. Copy the 6-digit code from Gmail exactly.'});
   return send(res,200,{ok:true,reply:'Code verified. Now set your new password.'});
  }
  if(p==='/api/forgot/otp/verify'&&req.method==='POST'){
   const a=db.prepare('SELECT * FROM accounts WHERE uid=? AND gmail=?').get(normUid(b.uid),normGmail(b.gmail));
   if(!a)return send(res,404,{error:'Account not found. Check UID + Gmail.'});
   if(!b.newPassword)return send(res,400,{error:'Enter a new password.'});
   const row=db.prepare('SELECT * FROM otp_codes WHERE account_id=? ORDER BY id DESC').get(a.id);
   if(!row||new Date(row.expires)<new Date())return send(res,400,{error:'Code expired. Send a new code to Gmail.'});
   const att=db.prepare('UPDATE otp_codes SET attempts=attempts+1 WHERE id=? AND attempts<5').run(row.id);
    if(!att.changes)return send(res,429,{error:'Too many wrong codes. Send a new code to Gmail.'});
    if(!await verifyAsync(String(b.code||'').trim(),row.code_hash)){
      return send(res,400,{error:'Wrong Gmail code. Copy the 6-digit code from Gmail exactly.'});}
    db.prepare('DELETE FROM otp_codes WHERE account_id=?').run(a.id);
    db.prepare('UPDATE accounts SET pass=? WHERE id=?').run(await hashAsync(String(b.newPassword).trim()),a.id);
   db.prepare('DELETE FROM sessions WHERE account_id=?').run(a.id);
   return send(res,200,{ok:true,reply:'Congratulations! Your password has been updated. Please login again with your new password.'});
  }

  if(p==='/api/public-state'){settleEndedBookings();
   /* LOAD FIX: rankings/winner 8s cache — har phone ka poll DB nahi marega */
   if(global.__pubState&&global.__pubState.v===dataVersion&&Date.now()-global.__pubState.at<8000)
     return send(res,200,global.__pubState.obj);
   const winner=parseJ(getSet('winner','null'));
   const rankings=db.prepare('SELECT * FROM accounts WHERE status=? ORDER BY kills DESC,xp DESC LIMIT 50').all('active').map(a=>{const r=pub(a);delete r.gmail;delete r.realName;delete r.ban;delete r.warning;delete r.badgeStatus;delete r.status;delete r.createdAt;delete r.lastLoginAt;delete r.editedAt;delete r.banner;delete r.warningCount;delete r.freezeCount;delete r.tempBanCount;delete r.permBanCount;delete r.discipline;delete r.blockCall;delete r.blockChat;if(r.pfp&&r.pfp.length>250000)r.pfp='';return r});
   const obj={winner,rankings};global.__pubState={v:dataVersion,at:Date.now(),obj};
   return send(res,200,obj)}
  if(p==='/api/notifications'){const a=authLite(req);if(!a)return send(res,401,{error:'Please log in'});
   /* LOAD FIX: purana DELETE har poll par write+journal karta tha — ab ghante me ek baar (neeche timer) */
   const cutoff=new Date(Date.now()-7*86400000).toISOString();
   const rows=db.prepare('SELECT id,text,slot,team,created,account_id,kind,title FROM notifications WHERE created>=? AND (account_id=? OR (account_id IS NULL AND kind IN (?,?,?,?,?) AND created>=?)) ORDER BY id DESC LIMIT 50').all(cutoff,a.id,'admin','winner','client','broadcast','bot',a.created||cutoff);
   return send(res,200,{notifications:rows})}

  /* ===== UID VOICE CALL (WebRTC, free, number nahi) v0.34 =====
     Signaling sirf memory me (call khatam = data khatam). Player -> admin
     (koi bhi admin receive kare), admin -> player UID par callback.
     Missed call = ticket + notification, taaki callback ho sake. */
  if(p.startsWith('/api/call/')){
   global.__pgaCalls=global.__pgaCalls||new Map();
   global.__pgaAdminPresence=global.__pgaAdminPresence||new Map();
   const calls=global.__pgaCalls, nowMs=Date.now();
   const adminActiveNow=()=>{for(const v of global.__pgaAdminPresence.values()){const ts=typeof v==='number'?v:v.ts;if(nowMs-ts<12000)return true}return false}; /* v0.44 window 12s: dusre phone heartbeat late ho to bhi ring */
   const presKey=()=>adm?(adm.id+':'+crypto.createHash('sha256').update(String(req.headers.authorization||'')).digest('hex').slice(0,16)):''; /* har phone/session alag presence: ek phone band kare to dusra admin offline nahi hoga */
   for(const[id,c]of calls){/* v0.59 connected call 3 minute par signaling se delete NAHI hogi (pehle hoti thi) — sirf ringing 3min / connected 2ghante par safai */
    if((c.state==='ringing'&&nowMs-c.at>180000)||(c.state==='connected'&&nowMs-c.at>7200000)||(c.state==='ended'&&nowMs-c.at>180000)){if(c.state==='ringing'&&!c.missedDone){c.missedDone=true;try{
     if(c.fromAdmin){const a=db.prepare('SELECT * FROM accounts WHERE uid=?').get(c.toUid);if(a)playerNotif(a.id,'📞 Admin ne tumhe UID par call kiya tha — PGA Chats khol kar 📞 Call Admin se callback karo.','admin')}
     else db.prepare('INSERT INTO tickets(uid,message,created) VALUES(?,?,?)').run(c.fromUid,(c.fromBadge?'🦅 PGA BADGE SUPPORT CALL — MISSED CALL — ':'📞 MISSED CALL — ')+c.fromName+' (UID '+c.fromUid+') ne admin ko call kiya, koi receive nahi hua. PGA Chats me uski ID khol kar 📞 callback karo.',now());
    }catch(e){}try{db.prepare("UPDATE call_history SET status='missed',ended_at=? WHERE call_id=? AND status='ringing'").run(now(),id)}catch(e){}}calls.delete(id)}}
   const adm=adminAuth(req), acc=adm?null:auth(req);
   if(!adm&&!acc)return send(res,401,{error:'Please log in first'});
   const meKey=adm?('admin:'+adm.id):('uid:'+acc.uid);
   if(p==='/api/call/presence'&&req.method==='POST'){
    if(!adm)return send(res,401,{error:'Admin login required'});
    if(b.active)global.__pgaAdminPresence.set(presKey(),{admId:adm.id,ts:nowMs});else global.__pgaAdminPresence.delete(presKey());
    return send(res,200,{ok:true,adminActive:adminActiveNow()});}
   if(p==='/api/call/ice-servers'){/* v0.61 CALL CONNECT FIX: purana static openrelayproject/openrelayproject
      credential band ho chuka tha — TURN relay kabhi judta hi nahi tha, mobile CGNAT par
      call "Connect ho raha hai" par atka rehta tha. Official Open Relay static-auth
      (staticauth.openrelay.metered.ca, secret openrelayprojectsecret — metered.ca/tools/openrelay
      par public documented) coturn time-limited credential: username=expiry:pga,
      credential=base64(HMAC-SHA1(secret,username)). Server har call par fresh 6-ghante
      credential banata hai. Apna Metered/Cloudflare TURN ho to Render env
      PGA_TURN_URLS (comma list) + PGA_TURN_USERNAME + PGA_TURN_CREDENTIAL dal do,
      code badle bina wahi chalega. */
    const stun=[{urls:'stun:stun.l.google.com:19302'},{urls:'stun:stun1.l.google.com:19302'},{urls:'stun:stun.cloudflare.com:3478'}];
    if(process.env.PGA_TURN_URLS&&process.env.PGA_TURN_USERNAME&&process.env.PGA_TURN_CREDENTIAL){
     return send(res,200,{iceServers:stun.concat([{urls:process.env.PGA_TURN_URLS.split(',').map(s=>s.trim()).filter(Boolean),username:process.env.PGA_TURN_USERNAME,credential:process.env.PGA_TURN_CREDENTIAL}])});}
    const exp=Math.floor(Date.now()/1000)+6*3600,uname=exp+':pga';
    const cred=crypto.createHmac('sha1','openrelayprojectsecret').update(uname).digest('base64');
    const turnUrls=['turn:staticauth.openrelay.metered.ca:80','turn:staticauth.openrelay.metered.ca:443','turn:staticauth.openrelay.metered.ca:80?transport=tcp','turn:staticauth.openrelay.metered.ca:443?transport=tcp','turns:staticauth.openrelay.metered.ca:443?transport=tcp'];
    return send(res,200,{iceServers:stun.concat([{urls:turnUrls,username:uname,credential:cred}])});}
   const hist=(c,status)=>{try{db.prepare('UPDATE call_history SET status=?,ended_at=?,duration_sec=?,ended_by=? WHERE call_id=?').run(status,now(),c.answeredAt?Math.max(0,Math.round((Date.now()-c.answeredAt)/1000)):0,c.endedBy||'',c.id)}catch(e){}};
   const pubCall=c=>({id:c.id,state:c.state,endedBy:c.endedBy||'',endAction:c.endAction||'',fromAdmin:c.fromAdmin,fromBadge:!!c.fromBadge,fromUid:c.fromUid,fromName:c.fromName,fromPgaid:c.fromPgaid||'',toUid:c.toUid,toName:c.toName||'',toPgaid:c.toPgaid||'',at:c.at,offer:c.offer,answer:c.answer,restartOffer:c.restartOffer||'',restartAnswer:c.restartAnswer||''});
   if(p==='/api/call/offer'&&req.method==='POST'){
    const sdp=String(b.sdp||'');if(!sdp||sdp.length>30000)return send(res,400,{error:'Call start nahi hua — dobara try karo'});
    for(const c of calls.values())if(c.callerKey===meKey&&c.state==='connected')return send(res,409,{error:'Ek call pehle se chal raha hai'});
    for(const c of calls.values())if(c.callerKey===meKey&&c.state==='ringing'){c.state='ended';c.endedBy=adm?'admin':'player';c.endAction='hangup';hist(c,'cancelled');setTimeout(()=>calls.delete(c.id),8000)} /* purani atki ringing nayi call ko block nahi karegi */
    if(acc&&acc.block_call)return send(res,403,{error:'🚫 Your calls to the admin are blocked '+blockUntilText(acc.block_call_until)+'. You can only chat with the admin.',blockCall:true,blockCallUntil:acc.block_call_until?new Date(acc.block_call_until).getTime():null});
    /* v0.50 PGA BADGE CALL GATE: bina badge client call nahi kar sakta, sirf chat.
       Admin callback (adm) par ye gate nahi — admin kisi ko bhi call kar sakta hai. */
    if(acc&&!(acc.badge||acc.blue_tick))return send(res,403,{error:'📞 Call support is only for PGA Badge warriors. Without the PGA Badge you can only chat with the admin. Complete the PGA Badge criteria and get admin approval to unlock calling.',badgeRequired:true});
    /* v0.43: admin portal ACTIVE (khula+visible, heartbeat <5s) ho tabhi player call ring hogi.
       Admin active nahi = ringing show hi nahi, client ko English me saaf jawab + callback ticket. */
    /* v0.45: admin-active gate HATA — call hamesha ring hogi + history me aayegi.
       Admin home/modal/dusre phone kahin bhi ho, poll se incoming pakka milega;
       admin page band ho to bhi history + missed ticket rahega, callback hoga. */
    let toUid='',toName='Admin',toPgaid='';
    if(adm){toUid=normUid(b.toUid);const a=db.prepare('SELECT * FROM accounts WHERE uid=?').get(toUid);
     if(!a)return send(res,404,{error:'Ye UID registered nahi hai'});
     toName=a.name;toPgaid=a.pgaid||'';playerNotif(a.id,'📞 Admin tumhe UID par call kar raha hai — website kholo aur Receive dabao.','admin');}
    const id='call-'+crypto.randomBytes(6).toString('hex');
    const histUid=adm?toUid:acc.uid,histName=adm?toName:(acc.name||'Player'),histPgaid=adm?toPgaid:(acc.pgaid||'');
    try{db.prepare('INSERT INTO call_history(call_id,direction,uid,name,pgaid,status,started_at) VALUES(?,?,?,?,?,?,?)').run(id,adm?'admin_to_player':'player_to_admin',histUid,histName,histPgaid,'ringing',now())}catch(e){}
    calls.set(id,{id,state:'ringing',fromAdmin:!!adm,fromBadge:adm?false:!!(acc.badge||acc.blue_tick),callerKey:meKey,calleeKey:adm?('uid:'+toUid):'admin:any',
     fromUid:adm?'ADMIN':acc.uid,fromName:adm?'👑 Admin':(acc.name||'Player'),fromPgaid:adm?'':(acc.pgaid||''),toUid:adm?toUid:'ADMIN',toName,toPgaid,
     offer:sdp,answer:'',restartOffer:'',restartAnswer:'',iceCaller:[],iceCallee:[],at:nowMs});
    return send(res,200,{ok:true,callId:id,toName});}
   if(p==='/api/call/poll'){
    if(adm)global.__pgaAdminPresence.set(presKey(),{admId:adm.id,ts:nowMs}); /* v0.44 admin poll = heartbeat: dusre phone par admin login+page khula hai to incoming pakka show */
    const mine=[],incoming=[];
    for(const c of calls.values()){
     /* v0.59 ICE splice NAHI, slice copy — splice se dusre token/phone ki poll ICE chura leti thi
        aur asli bande ko candidate milta hi nahi tha (Connecting atka). Client dedupe karta hai. */
     if(c.callerKey===meKey)mine.push({...pubCall(c),ice:c.iceCallee.slice()});
     else if(c.state==='ringing'&&(adm?!c.fromAdmin:(c.fromAdmin&&c.toUid===acc.uid)))incoming.push({...pubCall(c),ice:c.iceCaller.slice()}); /* caller ICE pehle se mile, pickup turant connect */ /* v0.44 presence gate hata: admin poll kar raha hai matlab active hai, ring show karo */
     else if((c.state==='connected'||c.state==='ended')&&c.calleeKey===meKey)mine.push({...pubCall(c),ice:c.iceCaller.slice()});
     else if(c.state==='ended'&&c.calleeKey==='admin:any'&&adm)incoming.push(pubCall(c));
     else if(c.state==='ended'&&c.fromAdmin&&acc&&c.toUid===acc.uid)incoming.push(pubCall(c));}
    return send(res,200,{mine,incoming});}
   const c=calls.get(String(b.callId||''));
   if(!c)return send(res,404,{error:'Call khatam ho gaya'});
   const isCaller=c.callerKey===meKey;
   const isCallee=adm?!c.fromAdmin:(c.fromAdmin&&c.toUid===acc.uid);
   if(!isCaller&&!isCallee)return send(res,403,{error:'Ye call tumhara nahi hai'});
   if(p==='/api/call/answer'&&req.method==='POST'){
    if(!isCallee||c.state!=='ringing')return send(res,409,{error:'Call already receive/end ho gaya'});
    const sdp=String(b.sdp||'');if(!sdp||sdp.length>30000)return send(res,400,{error:'Call connect nahi hua'});
    c.answer=sdp;c.state='connected';c.calleeKey=meKey;c.answeredAt=Date.now();try{db.prepare("UPDATE call_history SET status='connected' WHERE call_id=?").run(c.id)}catch(e){}return send(res,200,{ok:true});}
   if(p==='/api/call/ice'&&req.method==='POST'){
    const cand=b.candidate;
    if(cand&&cand.candidate&&JSON.stringify(cand).length<2000){const arr=isCaller?c.iceCaller:c.iceCallee;
     if(!arr.some(x=>x.candidate===cand.candidate&&x.sdpMid===cand.sdpMid))arr.push(cand)} /* v0.59 dedupe */
    return send(res,200,{ok:true});}
   if(p==='/api/call/restart'&&req.method==='POST'){/* v0.59 ICE restart: caller naya offer, callee naya answer — Connecting atke to relay se dobara judna */
    if(c.state!=='connected')return send(res,409,{error:'Call connect state me nahi hai'});
    const sdp=String(b.sdp||'');if(!sdp||sdp.length>30000)return send(res,400,{error:'Call connect nahi hua'});
    if(isCaller){c.restartOffer=sdp;c.restartAnswer=''}else if(isCallee){c.restartAnswer=sdp}
    else return send(res,403,{error:'Ye call tumhara nahi hai'});
    return send(res,200,{ok:true});}
   if(p==='/api/call/end'&&req.method==='POST'){
    const act=String(b.action||'hangup');
    if(act==='missed'&&c.state==='ringing'&&!c.missedDone){c.missedDone=true;try{
     if(c.fromAdmin){const a=db.prepare('SELECT * FROM accounts WHERE uid=?').get(c.toUid);if(a)playerNotif(a.id,'📞 Admin ne tumhe UID par call kiya tha — PGA Chats khol kar 📞 Call Admin se callback karo.','admin')}
     else db.prepare('INSERT INTO tickets(uid,message,created) VALUES(?,?,?)').run(c.fromUid,(c.fromBadge?'🦅 PGA BADGE SUPPORT CALL — MISSED CALL — ':'📞 MISSED CALL — ')+c.fromName+' (UID '+c.fromUid+') ne admin ko call kiya, koi receive nahi hua. PGA Chats me uski ID khol kar 📞 callback karo.',now());
    }catch(e){}}
    const wasConnected=c.state==='connected';
    c.state='ended';c.endedBy=adm?'admin':'player';c.endAction=act;
    hist(c,wasConnected?'ended':(act==='missed'?'missed':(act==='reject'?'declined':'cancelled')));
    setTimeout(()=>calls.delete(c.id),8000);
    return send(res,200,{ok:true});}
   return send(res,404,{error:'Not found'});}
  if(p==='/api/profile/pfp'&&req.method==='POST'){const a=auth(req);if(!a)return send(res,401,{error:'Please log in'});if(a.pfp&&a.pfp_at&&a.pfp===String(b.pfp||''))return send(res,200,{ok:true,already:true,account:pub(a)});if(a.pfp&&a.pfp_at&&Date.now()-new Date(a.pfp_at).getTime()<7*86400000)return send(res,403,{error:'Profile photo can be changed once in 7 days'});const d=String(b.pfp||'');if(!d.startsWith('data:image/')||d.length>3000000)return send(res,400,{error:'Send a smaller profile photo'});db.prepare('UPDATE accounts SET pfp=?,pfp_at=? WHERE id=?').run(d,now(),a.id);const saved=await flushJournal().catch(()=>false);const row=db.prepare('SELECT * FROM accounts WHERE id=?').get(a.id);if(!row||row.pfp!==d)return send(res,500,{error:'PFP server par save nahi hua — dobara Save dabao'});return send(res,200,{ok:true,savedPermanent:!!saved||!TURSO_ON,account:pub(row)})}
  if(p==='/api/profile/banner'&&req.method==='POST'){const a=auth(req);if(!a)return send(res,401,{error:'Please log in'});const d=String(b.banner||'');if(d&&(!d.startsWith('data:image/')||d.length>4000000))return send(res,400,{error:'Send a smaller 16:9 banner image'});db.prepare('UPDATE accounts SET banner=? WHERE id=?').run(d||null,a.id);const saved=await flushJournal().catch(()=>false);return send(res,200,{ok:true,savedPermanent:!!saved||!TURSO_ON,account:pub(db.prepare('SELECT * FROM accounts WHERE id=?').get(a.id))})}
  if(p==='/api/badge/apply'&&req.method==='POST'){const a=auth(req);if(!a)return send(res,401,{error:'Please log in'});const lvl=Math.floor(Math.sqrt((a.xp||0)/100))+1;const clean=!a.ban_type&&!(a.warning_text&&a.warning_until&&new Date(a.warning_until)>new Date());const eligible=lvl>=7&&(a.matches||0)>=25&&(a.kills||0)>=100&&(a.wins||0)>=3&&clean;if(!eligible)return send(res,403,{error:'Complete the PGA Badge criteria first: Level 7+, 25 matches, 100 kills, 3 BOOYAH wins and a clean record. No request was sent to the admin.'});if(a.badge_status==='pending')return send(res,200,{ok:true,already:true});db.prepare("UPDATE accounts SET badge_status='pending' WHERE id=?").run(a.id);db.prepare('INSERT INTO notifications(text,created,kind) VALUES(?,?,?)').run('🦅 PGA Badge application — '+(a.pgaid||'')+' UID '+a.uid+' '+a.name,now(),'badge');return send(res,200,{ok:true})}
  if(p==='/api/admin/block'&&req.method==='POST'){const adm2=adminAuth(req);if(!adm2)return send(res,401,{error:'Admin login required'});
   const uid2=normUid(b.uid);const a2=db.prepare('SELECT * FROM accounts WHERE uid=?').get(uid2);
   if(!a2)return send(res,404,{error:'Ye UID registered nahi hai'});
   const kind=String(b.kind||'call'),on=b.on?1:0;
   const days=on?Math.max(0,Math.min(3650,Number(b.days)||0)):0; /* days=0 -> permanent */
   const until=on&&days>0?new Date(Date.now()+days*86400000).toISOString():null;
   if(kind==='call')db.prepare('UPDATE accounts SET block_call=?,block_call_until=? WHERE id=?').run(on,until,a2.id);
   else if(kind==='chat')db.prepare('UPDATE accounts SET block_chat=?,block_chat_until=? WHERE id=?').run(on,until,a2.id);
   else if(kind==='account'){if(on&&days>0)db.prepare("UPDATE accounts SET status='frozen',ban_type='temp',ban_until=?,ban_reason=?,ban_at=? WHERE id=?").run(until,'Blocked by admin '+blockUntilText(until),now(),a2.id);
    else if(on)db.prepare("UPDATE accounts SET status='frozen',ban_type='freeze',ban_reason='Blocked by admin permanently',ban_until=NULL,ban_at=? WHERE id=?").run(now(),a2.id);
    else db.prepare("UPDATE accounts SET status='active',ban_type=NULL,ban_until=NULL,ban_reason=NULL,ban_at=NULL WHERE id=?").run(a2.id);}
   else return send(res,400,{error:'Galat block type'});
   const dur=blockUntilText(until);
   const msg=kind==='call'?(on?'🚫 Your calls to the admin are blocked '+dur+'. You can only chat with the admin.':'✅ Your call block has been removed by the admin. If you have the PGA Badge, the 📞 call symbol will show in PGA Chats; without the badge, support is chat only.')
    :kind==='chat'?(on?'🚫 Your chat is blocked by the admin '+dur+'. You cannot send messages to the admin.':'✅ Admin ne tumhari chat block hata di hai. Ab tum admin ko message bhej sakte ho.')
    :(on?'🚫 Your account has been blocked by the admin '+dur+'.':'✅ Your account has been unblocked by the admin.');
   try{playerNotif(a2.id,msg,'admin')}catch(e){}
   const a3=db.prepare('SELECT * FROM accounts WHERE id=?').get(a2.id);
   return send(res,200,{ok:true,uid:uid2,name:a3.name,days:days||null,permanent:on&&!days,until:until?new Date(until).getTime():null,blockCall:!!a3.block_call,blockChat:!!a3.block_chat,blockCallUntil:a3.block_call_until?new Date(a3.block_call_until).getTime():null,blockChatUntil:a3.block_chat_until?new Date(a3.block_chat_until).getTime():null,blockedAccount:a3.ban_type==='freeze'||(a3.ban_type==='temp'&&/^Blocked by admin/.test(a3.ban_reason||'')),accountUntil:a3.ban_until?new Date(a3.ban_until).getTime():null});}
  if(p==='/api/admin/call-history'){const adm2=adminAuth(req);if(!adm2)return send(res,401,{error:'Admin login required'});
   const rows=db.prepare('SELECT ch.*,a.badge AS acc_badge,a.blue_tick AS acc_blue_tick FROM call_history ch LEFT JOIN accounts a ON a.uid=ch.uid ORDER BY ch.id DESC LIMIT 100').all();
   const live=new Set();try{for(const c of (global.__pgaCalls||new Map()).values())if(c.state==='ringing')live.add(c.id)}catch(e){}
   return send(res,200,{calls:rows.map(r=>({id:r.id,callId:r.call_id,direction:r.direction,uid:r.uid,name:r.name,pgaid:r.pgaid||'',badge:!!(r.acc_badge||r.acc_blue_tick),status:live.has(r.call_id)?'ringing':r.status,startedAt:r.started_at,endedAt:r.ended_at,durationSec:r.duration_sec||0,endedBy:r.ended_by||''}))});}
  if(p==='/api/admin/blocked-list'){const adm2=adminAuth(req);if(!adm2)return send(res,401,{error:'Admin login required'});
   db.prepare('SELECT * FROM accounts WHERE block_call=1 OR block_chat=1').all().forEach(r=>expireBan(r));
   const rows=db.prepare("SELECT uid,name,pgaid,block_call,block_chat,block_call_until,block_chat_until,ban_type,ban_until,ban_reason FROM accounts WHERE block_call=1 OR block_chat=1 OR ban_type='freeze' OR (ban_type='temp' AND ban_reason LIKE 'Blocked by admin%') ORDER BY id DESC LIMIT 200").all();
   return send(res,200,{blocked:rows.map(r=>({uid:r.uid,name:r.name,pgaid:r.pgaid,blockCall:!!r.block_call,blockChat:!!r.block_chat,blockCallUntil:r.block_call_until?new Date(r.block_call_until).getTime():null,blockChatUntil:r.block_chat_until?new Date(r.block_chat_until).getTime():null,blockedAccount:r.ban_type==='freeze'||(r.ban_type==='temp'&&/^Blocked by admin/.test(r.ban_reason||'')),accountUntil:r.ban_until?new Date(r.ban_until).getTime():null}))});}
  // ADMIN
  if(p==='/api/admin/status'){const c=db.prepare('SELECT COUNT(*) c FROM admins').get().c;return send(res,200,{configured:true,count:c,max:MAX_ADMINS,ownerId:OWNER_ADMIN_ID})}
  if(p==='/api/admin/setup'&&req.method==='POST'){
   return send(res,403,{error:'Owner admin pehle se set hai. Apni Admin ID + password se login karo.'});
  }
  if(p==='/api/admin/login'&&req.method==='POST'){
   const adminId=String(b.adminId||'').trim();
   if(rate('admin:'+adminId))return send(res,429,{error:'Too many attempts. Please wait 10 minutes.'});
   const a=db.prepare('SELECT * FROM admins WHERE admin_id=?').get(adminId);
   if(!a||!await verifyAsync(b.password||'',a.pass)){fail('admin:'+adminId);return send(res,401,{error:'Wrong Admin ID or password'})}
   db.prepare('UPDATE admins SET last_login=? WHERE id=?').run(now(),a.id);a.last_login=now();
   const t=tok();db.prepare('INSERT INTO admin_sessions VALUES(?,?,?)').run(t,a.id,now());
   return send(res,200,{token:t,main:!!a.main,admin:pubAdmin(a)});
  }
  if(p==='/api/admin/logout'&&req.method==='POST'){
   const t=(req.headers.authorization||'').replace('Bearer ','');
   db.prepare('DELETE FROM admin_sessions WHERE token=?').run(t);
   return send(res,200,{ok:true});
  }
  if(p.startsWith('/api/admin/')){
   const adm=adminAuth(req);if(!adm)return send(res,401,{error:'Please log in as admin'});
   if(p==='/api/admin/me'){const c=db.prepare('SELECT COUNT(*) c FROM admins').get().c;
     return send(res,200,{admin:pubAdmin(adm),main:!!adm.main,count:c,max:MAX_ADMINS})}
   if(p==='/api/admin/list'){
     const rows=db.prepare('SELECT * FROM admins ORDER BY main DESC,id').all();
     return send(res,200,{admins:rows.map(pubAdmin),count:rows.length,max:MAX_ADMINS,me:pubAdmin(adm)})}
   if(p==='/api/admin/change-password'&&req.method==='POST'){
     if(!await verifyAsync(b.currentPassword||'',adm.pass))return send(res,401,{error:'Current password galat hai'});
     const np=String(b.newPassword||'');if(np.length<6)return send(res,400,{error:'Naya password kam se kam 6 character ka rakho'});
     db.prepare('UPDATE admins SET pass=? WHERE id=?').run(await hashAsync(np),adm.id);
     return send(res,200,{ok:true})}
   if(p==='/api/admin/delete'&&req.method==='POST'){
     if(!adm.main)return send(res,403,{error:'Only the owner admin can remove an admin'});
     const target=db.prepare('SELECT * FROM admins WHERE id=? OR admin_id=?').get(b.id||0,String(b.adminId||''));
     if(!target)return send(res,404,{error:'Admin not found'});
     if(target.main||target.id===adm.id)return send(res,403,{error:'Owner admin remove nahi hoga'});
     db.prepare('DELETE FROM admin_sessions WHERE admin_id=?').run(target.id);
     db.prepare('DELETE FROM admins WHERE id=?').run(target.id);
     return send(res,200,{ok:true,removed:pubAdmin(target),count:db.prepare('SELECT COUNT(*) c FROM admins').get().c,max:MAX_ADMINS})}
   if(p==='/api/admin/accounts'){
     const rawQ=String(u.searchParams.get('q')||'').trim();
     const q='%'+rawQ+'%',qd='%'+normUid(rawQ)+'%',qg='%'+normGmail(rawQ)+'%';
     const rows=db.prepare('SELECT * FROM accounts WHERE name LIKE ? OR real_name LIKE ? OR uid LIKE ? OR uid LIKE ? OR gmail LIKE ? OR gmail LIKE ? OR pgaid LIKE ? OR pgaid LIKE ? ORDER BY id DESC LIMIT 500').all(q,q,q,qd,q,qg,q,'%#'+normUid(rawQ)+'%');
     const total=db.prepare('SELECT COUNT(*) c FROM accounts').get().c;
     return send(res,200,{accounts:rows.map(r=>{const x=pub(expireBan(r));delete x.banner;return x}),total});
   }
   if(p==='/api/admin/action'&&req.method==='POST'){
     /* Galat chipki PFP/banner saaf (dusre account ki photo auto lag gayi thi,
        Abdullah glitch 2026-12-17) — admin hi saaf kare, koi notification nahi */
     if(b.action==='clearPfp'||b.action==='clearBanner'){
       const tAcc=b.accountId?db.prepare('SELECT * FROM accounts WHERE id=?').get(b.accountId):(b.uid?db.prepare('SELECT * FROM accounts WHERE uid=?').get(String(b.uid).replace(/\D/g,'')):null);
       if(!tAcc)return send(res,404,{error:'Account not found on server.'});
       if(b.action==='clearPfp')db.prepare('UPDATE accounts SET pfp=NULL,pfp_at=NULL WHERE id=?').run(tAcc.id);
       else db.prepare('UPDATE accounts SET banner=NULL,banner_at=NULL WHERE id=?').run(tAcc.id);
       await flushJournal().catch(()=>false);
       return send(res,200,{ok:true,account:pub(db.prepare('SELECT * FROM accounts WHERE id=?').get(tAcc.id))});
     }
     const map={perm:'banned',banned:'banned',ban:'banned',freeze:'frozen',frozen:'frozen',temp:'banned',active:'active',unban:'active',unfreeze:'active'};
     if(!b.status&&b.action)b.status=b.action;
     if(!map[b.status])return send(res,400,{error:'Invalid ban type'});
     let type=b.status==='active'?null:(b.status==='banned'?'perm':b.status==='frozen'?'freeze':b.status);
     let until=type==='temp'?new Date(Date.now()+(parseInt(b.days)||7)*86400000).toISOString():null;
     let proof=null;
     if(b.proof&&typeof b.proof==='object'){proof={};for(const k of['proofType','proofData','proofName','proofClipId'])if(b.proof[k]!=null)proof[k]=b.proof[k];
       if(proof.proofData&&String(proof.proofData).length>14000000)return send(res,413,{error:'Ban proof file is too large.'});}
     const targetAcc=b.accountId?db.prepare('SELECT * FROM accounts WHERE id=?').get(b.accountId):(b.uid?db.prepare('SELECT * FROM accounts WHERE uid=?').get(String(b.uid).replace(/\D/g,'')):null);
   if(targetAcc)b.accountId=targetAcc.id;
   if(!targetAcc)return send(res,404,{error:'Account not found on server. Refresh the admin panel and try again.'});
   /* DISCIPLINE LADDER (Abdullah): freeze 3 baar -> temp ban, temp 3 baar -> permanent.
      Counts hamesha badhte hain, unban par reset nahi — AI status me dikhta hai. */
   let escNote='';
   if(type==='freeze'&&targetAcc.ban_type!=='freeze'){
     const fc=(targetAcc.freeze_count||0)+1;
     db.prepare('UPDATE accounts SET freeze_count=? WHERE id=?').run(fc,b.accountId);
     if(fc>=3&&targetAcc.ban_type!=='perm'){b.status='temp';type='temp';until=new Date(Date.now()+(parseInt(b.days)||7)*86400000).toISOString();escNote='Freeze count '+fc+'/3 complete — auto Temporary Ban lag gaya.';
       const tc=(targetAcc.temp_ban_count||0)+1;db.prepare('UPDATE accounts SET temp_ban_count=? WHERE id=?').run(tc,b.accountId);
       if(tc>=3){b.status='perm';type='perm';until=null;escNote='Temporary Ban count '+tc+'/3 complete — auto Permanent Ban lag gaya.';
         db.prepare('UPDATE accounts SET perm_ban_count=COALESCE(perm_ban_count,0)+1 WHERE id=?').run(b.accountId);}}
   }else if(type==='temp'&&targetAcc.ban_type!=='temp'){
     const tc=(targetAcc.temp_ban_count||0)+1;
     db.prepare('UPDATE accounts SET temp_ban_count=? WHERE id=?').run(tc,b.accountId);
     if(tc>=3){b.status='perm';type='perm';until=null;escNote='Temporary Ban count '+tc+'/3 complete — auto Permanent Ban lag gaya.';
       db.prepare('UPDATE accounts SET perm_ban_count=COALESCE(perm_ban_count,0)+1 WHERE id=?').run(b.accountId);}
   }else if(type==='perm'&&targetAcc.ban_type!=='perm'){
     db.prepare('UPDATE accounts SET perm_ban_count=COALESCE(perm_ban_count,0)+1 WHERE id=?').run(b.accountId);
   }
   if(map[b.status]==='active')db.prepare('UPDATE accounts SET status=?,ban_type=NULL,ban_until=NULL,ban_reason=NULL,ban_proof=NULL,ban_at=NULL WHERE id=?').run(map[b.status],b.accountId);
     else db.prepare('UPDATE accounts SET status=?,ban_type=?,ban_until=?,ban_reason=?,ban_proof=?,ban_at=? WHERE id=?')
       .run(map[b.status],type,until,String(b.reason||'You broke the tournament rules.').slice(0,160)+(escNote?' '+escNote:''),proof?JSON.stringify(proof):null,now(),b.accountId);
     /* session rakho: client 3s poll me turant ban screen+logout dekhega; server guard banned actions block karta hai */
     db.prepare('INSERT INTO notifications(text,created) VALUES(?,?)').run('Admin action: '+targetAcc.name+' (UID '+targetAcc.uid+') -> '+(type==='temp'?'banned '+(parseInt(b.days)||7)+' days':type||'unbanned')+(b.reason?' · '+String(b.reason).slice(0,80):''),now());
     playerNotif(targetAcc.id,map[b.status]==='active'
       ?'✅ Your account is active again — welcome back, '+(targetAcc.name||'Warrior')+'! Play clean and Booyah is yours.'
       :(type==='freeze'?'🧊 Your account is FROZEN by the admin. ':'🚫 Your account is BANNED by the admin'+(type==='temp'?' for '+(parseInt(b.days)||7)+' days':'')+'. ')
         +'Reason: '+String(b.reason||'You broke the tournament rules.').slice(0,160)
         +' Talk to Admin from AI Support / PGA Chats with your PGAID + UID.','admin');
     return send(res,200,{ok:true,status:map[b.status],banType:type,until,account:pub(expireBan(db.prepare('SELECT * FROM accounts WHERE id=?').get(b.accountId)))});
   }
   if(p==='/api/admin/warning'&&req.method==='POST'){
     const acc=b.accountId?db.prepare('SELECT * FROM accounts WHERE id=?').get(b.accountId):(b.uid?db.prepare('SELECT * FROM accounts WHERE uid=?').get(String(b.uid).replace(/\D/g,'')):null);if(!acc)return send(res,404,{error:'Account not found'});
     if(b.remove){db.prepare('UPDATE accounts SET warning_text=NULL,warning_at=NULL,warning_until=NULL WHERE id=?').run(acc.id);
       return send(res,200,{ok:true,removed:true,account:pub(db.prepare('SELECT * FROM accounts WHERE id=?').get(acc.id))})}
     const text=String(b.text||'').trim().slice(0,400);if(text.length<3)return send(res,400,{error:'Warning note is required'});
     const at=now(),until=new Date(Date.now()+86400000).toISOString();
     const wc=(acc.warning_count||0)+1;
     db.prepare('UPDATE accounts SET warning_text=?,warning_at=?,warning_until=?,warning_count=? WHERE id=?').run(text,at,until,wc,acc.id);
     db.prepare('INSERT INTO notifications(text,created) VALUES(?,?)').run('⚠️ Warning '+wc+'/5 sent to '+acc.name+' (UID '+acc.uid+')',now());
     /* 5 warning = seedha FREEZE (Abdullah rule) */
     if(wc>=5&&acc.ban_type!=='freeze'&&acc.ban_type!=='perm'){
       const fc=(acc.freeze_count||0)+1;
       db.prepare("UPDATE accounts SET status='frozen',ban_type='freeze',ban_until=NULL,ban_reason=?,ban_at=?,freeze_count=? WHERE id=?")
         .run('5 warnings complete — account auto-frozen. Warning: '+text.slice(0,100),at,fc,acc.id);
       playerNotif(acc.id,'🧊 5 WARNINGS COMPLETE — your account is now FROZEN. Last warning: '+text+' Talk to Admin from AI Support / PGA Chats with your PGAID + UID.','admin');
       return send(res,200,{ok:true,warningCount:wc,autoFrozen:true,freezeCount:fc,warning:{text,at:new Date(at).getTime(),until:new Date(until).getTime()},account:pub(db.prepare('SELECT * FROM accounts WHERE id=?').get(acc.id))});
     }
     playerNotif(acc.id,'⚠️ ADMIN WARNING '+wc+'/5 (1 day): '+text+(wc===4?'\n⚠️ Next warning = account FREEZE!':''),'admin');
     return send(res,200,{ok:true,warningCount:wc,warning:{text,at:new Date(at).getTime(),until:new Date(until).getTime()}});
   }
   if(p==='/api/admin/stats-adjust'&&req.method==='POST'){
     /* ADMIN AI: kill/XP ghata-badha — database me pakka, 0 se neeche nahi */
     const acc=b.accountId?db.prepare('SELECT * FROM accounts WHERE id=?').get(b.accountId):(b.uid?db.prepare('SELECT * FROM accounts WHERE uid=?').get(String(b.uid).replace(/\D/g,'')):null);
     if(!acc)return send(res,404,{error:'Account not found'});
     const kd=Math.max(-10000,Math.min(10000,parseInt(b.killsDelta)||0));
     const xd=Math.max(-100000,Math.min(100000,parseInt(b.xpDelta)||0));
     if(!kd&&!xd)return send(res,400,{error:'killsDelta ya xpDelta do'});
     db.prepare('UPDATE accounts SET kills=MAX(0,COALESCE(kills,0)+?),xp=MAX(0,COALESCE(xp,0)+?) WHERE id=?').run(kd,xd,acc.id);
     const after=db.prepare('SELECT * FROM accounts WHERE id=?').get(acc.id);
     db.prepare('INSERT INTO notifications(text,created) VALUES(?,?)').run('Admin AI stats adjust: '+acc.name+' (UID '+acc.uid+') kills '+(kd>=0?'+':'')+kd+' xp '+(xd>=0?'+':'')+xd+' -> kills '+(after.kills||0)+' xp '+(after.xp||0),now());
     playerNotif(acc.id,'📊 Ranking update by admin: 🎯 '+(after.kills||0)+' kills · ⚡ '+(after.xp||0)+' XP · Level '+(Math.floor(Math.sqrt((after.xp||0)/100))+1)+'. Leaderboard live hai!','bot');
     return send(res,200,{ok:true,account:pub(after)});
   }
   if(p==='/api/admin/proofs'&&req.method==='GET'){
     const rows=db.prepare('SELECT * FROM proofs ORDER BY id DESC LIMIT 60').all();
     return send(res,200,{proofs:rows.map(r=>({id:r.id,uid:r.uid,ign:r.ign,name:r.name,proofType:r.proof_type,proofData:r.proof_data,proofName:r.proof_name,status:r.status,at:r.created?new Date(r.created).getTime():Date.now()}))});
   }
   if(p==='/api/admin/proofs/action'&&req.method==='POST'){
     if(b.action==='remove')db.prepare('DELETE FROM proofs WHERE id=?').run(b.id);
     else db.prepare("UPDATE proofs SET status='reviewed' WHERE id=?").run(b.id);
     return send(res,200,{ok:true});
   }
   if(p==='/api/admin/ai-check'&&req.method==='POST'){
     const names=(Array.isArray(b.names)?b.names:[]).map(x=>String(x).trim()).filter(Boolean).slice(0,80);
     if(!names.length)return send(res,400,{error:'Player naam / UID paste karo'});
     const accounts=db.prepare('SELECT * FROM accounts').all();
     const results=names.map(q=>{
       const digits=q.replace(/\D/g,'');const hits=[];
       for(const m of allMatches()){
         for(const bk of db.prepare('SELECT b.*,a.name captain_name,a.uid captain_uid FROM bookings b JOIN accounts a ON a.id=b.captain_id WHERE b.match_id=?').all(m.id)){
           const players=parseJ(bk.players)||[];
           players.forEach((pl,idx)=>{
             if(similar(q,pl.name||pl.ign)||(digits.length>=4&&String(pl.uid)===digits)||similar(q,bk.team))
               hits.push({matchId:m.id,matchName:m.name,mode:m.mode,map:m.map,matchTime:m.match_time,slot:bk.slot,team:bk.team,rank:bk.rank||'',captain:players[0]?(players[0].name||players[0].ign):bk.captain_name,captainUid:players[0]?players[0].uid:bk.captain_uid,player:{ign:pl.name||pl.ign,uid:String(pl.uid)},playerIndex:idx,
                 players:players.map(x=>({ign:x.name||x.ign,uid:String(x.uid),registered:accounts.some(a=>String(a.uid)===String(x.uid))}))});
           });
           if(digits.length>=4&&String(bk.captain_uid)===digits&&!hits.some(h=>h.matchId===m.id&&h.slot===bk.slot))
             hits.push({matchId:m.id,matchName:m.name,mode:m.mode,map:m.map,matchTime:m.match_time,slot:bk.slot,team:bk.team,rank:bk.rank||'',captain:players[0]?(players[0].name||players[0].ign):bk.captain_name,captainUid:bk.captain_uid,player:players[0]?{ign:players[0].name||players[0].ign,uid:String(players[0].uid)}:null,playerIndex:0,
               players:players.map(x=>({ign:x.name||x.ign,uid:String(x.uid),registered:accounts.some(a=>String(a.uid)===String(x.uid))}))});
         }
       }
       if(hits.length)return{query:q,status:'booked',hits};
       const found=accounts.find(a=>similar(q,a.name)||similar(q,a.real_name)||(digits.length>=4&&String(a.uid)===digits)||('#'+(10000+a.id))===q);
       if(found)return{query:q,status:'registered',account:pub(expireBan(found))};
       return{query:q,status:'unregistered',kick:true};
     });
     return send(res,200,{results,counts:{booked:results.filter(r=>r.status==='booked').length,registered:results.filter(r=>r.status==='registered').length,unregistered:results.filter(r=>r.status==='unregistered').length}});
   }
   if(p==='/api/admin/squads'){const mid=u.searchParams.get('matchId');
     const rows=(mid?db.prepare('SELECT b.*,a.name captain,a.uid captain_uid,a.pfp cap_pfp,m.name match_name FROM bookings b JOIN accounts a ON a.id=b.captain_id LEFT JOIN matches m ON m.id=b.match_id WHERE b.match_id=? ORDER BY b.slot').all(mid)
       :db.prepare('SELECT b.*,a.name captain,a.uid captain_uid,a.pfp cap_pfp,m.name match_name FROM bookings b JOIN accounts a ON a.id=b.captain_id LEFT JOIN matches m ON m.id=b.match_id ORDER BY m.match_time,b.slot').all());
     return send(res,200,{squads:rows.map(r=>({matchId:r.match_id,matchName:r.match_name,slot:r.slot,team:r.team,captain:r.captain,captainUid:r.captain_uid,captainPfp:(r.cap_pfp&&String(r.cap_pfp).startsWith('data:image/')&&r.cap_pfp.length<=200000)?r.cap_pfp:'',players:JSON.parse(r.players),rank:r.rank||'Diamond',mode:r.mode,at:r.created?new Date(r.created).getTime():Date.now()}))})}
   if(p==='/api/admin/matches'&&req.method==='GET')return send(res,200,{matches:allMatches().map(m=>pubMatch(m,null,true))});
   if(p==='/api/admin/matches'&&req.method==='POST'){const r=saveMatch(b,null);if(r.error)return send(res,400,{error:r.error});
     db.prepare('INSERT INTO records(title,detail,created) VALUES(?,?,?)').run('Match created',r.match.name+' at '+(r.match.match_time||'time not set'),now());
     db.prepare('INSERT INTO notifications(text,created) VALUES(?,?)').run('🏆 New match created: '+r.match.name,now());
     db.prepare('INSERT INTO notifications(text,created,account_id,kind,title) VALUES(?,?,?,?,?)')
       .run('🏆 New match: '+r.match.name+' — match box Home/Matches me aa gaya hai, slot book karo Warrior!',now(),null,'broadcast','PGA ESPORTS');
     return send(res,200,{ok:true,match:pubMatch(r.match,null,true)})}
   if((p==='/api/admin/matches/update'||p==='/api/admin/match')&&req.method==='POST'){
     const ex=getMatch(b.matchId||b.id);if(!ex)return send(res,404,{error:'Match not found'});
     if(b.fresh){db.prepare('DELETE FROM bookings WHERE match_id=?').run(ex.id);b.roomId='';b.roomPass='';b.roomQr='';b.matchTime=null;b.matchEndTime=null}
     const r=saveMatch(b,ex);if(r.error)return send(res,400,{error:r.error});
     db.prepare('INSERT INTO records(title,detail,created) VALUES(?,?,?)').run('Match updated',r.match.name+' at '+(r.match.match_time||'time not set')+', booking '+(bookingOpen(r.match)?'open':'closed'),now());
     const pm=pubMatch(r.match,null,true);
     return send(res,200,{ok:true,match:pm,matchTime:pm.matchTime,bookingOpen:pm.bookingOpen,mode:pm.mode,slots:pm.slots,perSlot:pm.perSlot})}
   if(p==='/api/admin/matches/delete'&&req.method==='POST'){
     const ex=getMatch(b.matchId||b.id);if(!ex)return send(res,404,{error:'Match not found'});
     if(db.prepare('SELECT COUNT(*) c FROM matches').get().c<=1)return send(res,403,{error:'At least one match must remain'});
     db.prepare('DELETE FROM bookings WHERE match_id=?').run(ex.id);db.prepare('DELETE FROM matches WHERE id=?').run(ex.id);
     db.prepare('INSERT INTO records(title,detail,created) VALUES(?,?,?)').run('Match deleted',ex.name,now());
     return send(res,200,{ok:true,deleted:ex.id})}
   if(p==='/api/admin/reset-match'&&req.method==='POST'){const ex=getMatch(b.matchId||b.id);if(!ex)return send(res,404,{error:'Match not found'});
     db.prepare('DELETE FROM bookings WHERE match_id=?').run(ex.id);
     {let _o={};try{_o=JSON.parse(ex.opts||'{}')}catch{}delete _o.endTime;db.prepare("UPDATE matches SET match_time=NULL,room_id='',room_pass='',room_qr='',opts=? WHERE id=?").run(JSON.stringify(_o),ex.id)}
     db.prepare('INSERT INTO records(title,detail,created) VALUES(?,?,?)').run('Match reset',ex.name+' cleared',now());
     return send(res,200,{ok:true,matchId:ex.id,bookingOpen:false})}
   if(p==='/api/admin/room'&&req.method==='POST'){const ex=getMatch(b.matchId||b.id);if(!ex)return send(res,404,{error:'Match not found'});
     const r=saveMatch({roomId:b.roomId||'',roomPass:b.password||'',roomQr:b.roomQr||'',...(b.matchTime?{matchTime:b.matchTime}:{})},ex);
      if(r.error)return send(res,400,{error:r.error});
      return send(res,200,{ok:true,matchId:ex.id,matchTime:r.match.match_time})}
   if(p==='/api/admin/create'&&req.method==='POST'){
     if(!adm.main)return send(res,403,{error:'Only the owner admin can create a new admin'});
     const c=db.prepare('SELECT COUNT(*) c FROM admins').get().c;
     if(c>=MAX_ADMINS)return send(res,403,{error:'Maximum 4 admins reached — 5th admin nahi banega'});
     const newId=String(b.adminId||'').trim(),newPass=String(b.password||'');
     if(!/^[A-Za-z0-9_-]{3,32}$/.test(newId))return send(res,400,{error:'Admin ID 3-32 letter/number/_/- me rakho'});
     if(newPass.length<6)return send(res,400,{error:'Admin password kam se kam 6 character ka rakho'});
     if(db.prepare('SELECT id FROM admins WHERE admin_id=?').get(newId))return send(res,409,{error:'This Admin ID already exists'});
     let passUsed=false;for(const a of db.prepare('SELECT pass FROM admins').all())if(await verifyAsync(newPass,a.pass)){passUsed=true;break}
     if(passUsed)return send(res,400,{error:'Ye password pehle se kisi admin ka hai - alag password rakho'});
     const r=db.prepare('INSERT INTO admins(admin_id,pass,main,created,name) VALUES(?,?,0,?,?)')
       .run(newId,await hashAsync(newPass),now(),String(b.name||newId).trim().slice(0,40));
     const created=db.prepare('SELECT * FROM admins WHERE id=?').get(r.lastInsertRowid);
     return send(res,200,{ok:true,admin:pubAdmin(created),count:c+1,max:MAX_ADMINS});
   }
   if(p==='/api/admin/presence'&&req.method==='POST'){
     const uid=normUid(b.uid);if(!uid)return send(res,400,{error:'Enter the player UID.'});
     global.__pgaAdminPresence=global.__pgaAdminPresence||{};
     if(b.open)global.__pgaAdminPresence[uid]=Date.now()+6000;else delete global.__pgaAdminPresence[uid];
     return send(res,200,{ok:true,uid,connected:!!b.open});
   }
   if(p==='/api/admin/message'&&req.method==='POST'){
     /* CHAT FIX v0.53: admin ID box me PGAID (#10001 / 10001 / PGAID #10001),
        Gmail ya FF UID — teeno chalega. Pehle sirf FF UID chalta tha,
        PGAID dalte hi 'not registered' aa jata tha, message jata hi nahi tha. */
     const rawId=String(b.uid||b.pgaid||b.gmail||'').trim();
     const uid=normUid(rawId);let message=String(b.message||'').trim().slice(0,2000);
     const replyProof=String(b.proofData||b.replyProof||'');
     if(replyProof&&!/^data:(image|video)\//.test(replyProof))return send(res,400,{error:'Send a photo/video file.'});
     if(replyProof.length>14000000)return send(res,413,{error:'Photo is too large. Send a smaller photo.'});
     if(!rawId)return send(res,400,{error:'Enter the player PGAID, UID or Gmail.'});
     if(!message&&replyProof)message='📎 Admin ne photo/video bheja';
     if(!message)return send(res,400,{error:'Write a message first.'});
     let acc=null;
     if(rawId.includes('@'))acc=db.prepare('SELECT * FROM accounts WHERE gmail=?').get(normGmail(rawId));
     if(!acc&&uid)acc=db.prepare('SELECT * FROM accounts WHERE uid=?').get(uid);
     if(!acc&&uid)acc=db.prepare('SELECT * FROM accounts WHERE pgaid=?').get('#'+uid);
     if(!acc)return send(res,404,{error:'This PGAID/UID is not registered on the server. Check the ID and try again.'});
     const r=db.prepare("INSERT INTO tickets(account_id,msg,proof,created,uid,ign,admin_reply,replied_at,reply_by,status,reply_proof,quote_text,quote_who) VALUES(?,?,?,?,?,?,?,?,?,'replied',?,?,?)")
       .run(acc.id,'', '',now(),String(acc.uid),acc.name,message,now(),adm.admin_id,replyProof,String(b.quote||'').slice(0,300),String(b.quoteWho||'').slice(0,60));
     db.prepare('INSERT INTO notifications(text,created,account_id,kind,title) VALUES(?,?,?,?,?)').run(message,now(),acc.id,'admin','PGA ESPORTS');db.prepare('INSERT INTO notifications(text,created) VALUES(?,?)').run('👑 Admin message sent to '+acc.name+' (UID '+acc.uid+'): '+message.slice(0,100),now());
     return send(res,200,{ok:true,id:Number(r.lastInsertRowid),uid:String(acc.uid),ign:acc.name,adminReply:message,replyProof});}
   if(p==='/api/admin/tickets'){
     try{const cut7=new Date(Date.now()-7*86400000).toISOString();
       db.prepare('DELETE FROM tickets WHERE COALESCE(replied_at,created)<?').run(cut7);}catch(e){}
     /* CHAT FAST: ?lite=1 list ke liye proof bina, ?uid= sirf usi bande ka thread — poll <1s */
     const lite=u.searchParams.get('lite')==='1',onlyUid=String(u.searchParams.get('uid')||'').replace(/\D/g,'');
     const rows=onlyUid
       ?db.prepare('SELECT t.*,a.uid acc_uid,a.name acc_name FROM tickets t LEFT JOIN accounts a ON a.id=t.account_id WHERE t.uid=? ORDER BY t.id DESC LIMIT 100').all(onlyUid)
       :db.prepare('SELECT t.*,a.uid acc_uid,a.name acc_name FROM tickets t LEFT JOIN accounts a ON a.id=t.account_id ORDER BY t.id DESC LIMIT 300').all();
     return send(res,200,{tickets:rows.map(t=>({id:t.id,accountId:t.account_id,uid:t.uid||t.acc_uid||'',ign:t.ign||t.acc_name||'',message:t.msg,msg:t.msg,proof:lite?'':(t.proof||''),hasProof:!!t.proof,status:t.status,created:t.created,createdAt:t.created?new Date(t.created).getTime():null,adminReply:t.admin_reply||'',replyProof:lite?'':(t.reply_proof||''),repliedAt:t.replied_at?new Date(t.replied_at).getTime():null,replyBy:t.reply_by||'',quote:t.quote_text||'',quoteWho:t.quote_who||''})),
       resets:lite?[]:db.prepare('SELECT * FROM reset_requests ORDER BY id DESC').all()});}
   if(p==='/api/admin/tickets/reply'&&req.method==='POST'){
     const t=db.prepare('SELECT * FROM tickets WHERE id=?').get(b.id);
     if(!t)return send(res,404,{error:'Support ticket not found'});
     let reply=String(b.reply||'').trim().slice(0,2000);
     const replyProof=String(b.proofData||b.replyProof||'');
     if(replyProof&&!/^data:(image|video)\//.test(replyProof))return send(res,400,{error:'Send a photo/video file.'});
     if(replyProof.length>14000000)return send(res,413,{error:'Photo is too large. Send a smaller photo.'});
     if(!reply&&replyProof)reply='📎 Admin ne photo/video bheja';
     if(!reply)return send(res,400,{error:'Reply likho'});
     db.prepare("UPDATE tickets SET admin_reply=?,replied_at=?,reply_by=?,status='replied',reply_proof=? WHERE id=?")
       .run(reply,now(),adm.admin_id,replyProof,t.id);
     const racc=t.account_id?db.prepare('SELECT * FROM accounts WHERE id=?').get(t.account_id)
       :db.prepare('SELECT * FROM accounts WHERE uid=?').get(String(t.uid||''));
     if(racc)playerNotif(racc.id,reply,'admin');
     return send(res,200,{ok:true,id:t.id,uid:t.uid||'',adminReply:reply,replyProof})}
   if(p==='/api/admin/records'){const q='%'+(u.searchParams.get('q')||'')+'%';return send(res,200,{records:db.prepare('SELECT * FROM records WHERE title LIKE ? OR detail LIKE ? OR created LIKE ? ORDER BY id DESC').all(q,q,q)})}

   if(p==='/api/admin/match-records'&&req.method==='GET'){autoRecordEndedMatches();
     return send(res,200,{records:db.prepare('SELECT * FROM match_records ORDER BY id DESC').all().map(pubMatchRecord)})}
   if(p==='/api/admin/match-records/delete'&&req.method==='POST'){
     const r=db.prepare('DELETE FROM match_records WHERE id=?').run(parseInt(b.id)||0);
     return send(res,200,{ok:true,removed:r.changes})}
   if(p==='/api/admin/match-records/kills'&&req.method==='POST'){
     const rec=db.prepare('SELECT * FROM match_records WHERE id=?').get(parseInt(b.id)||0);
     if(!rec)return send(res,404,{error:'Match record folder nahi mila — page refresh karo'});
     /* v0.68: naam slot se auto aata hai, admin bas kills bharta hai.
        Sirf is record ke slot wale REGISTERED player ka kills chalega —
        unregistered / slot ke bahar wala naam record me save hi nahi hoga. */
     const pub=pubMatchRecord(rec);
     const slotUids=new Set();pub.slots.forEach(x=>x.players.forEach(p=>slotUids.add(p.uid)));
     const entriesIn=(Array.isArray(b.entries)?b.entries:[]).slice(0,60)
       .map(x=>({uid:String(x.uid||'').replace(/\D/g,''),
         kills:Math.max(0,Math.min(60,parseInt(x.kills)||0))}))
       .filter(x=>x.uid);
     if(!entriesIn.length)return send(res,400,{error:'Slot wale naam ke aage kills bharo, phir OK dabao'});
     const captainUids=new Set(pub.slots.map(x=>String(x.captainUid||'')).filter(Boolean));
     let applied={};try{applied=JSON.parse(rec.applied||'{}')}catch{}
     const updated=[],ignored=[],savedEntries=[],seen=new Set();
     db.exec('BEGIN');
     try{
      for(const en of entriesIn){
       if(seen.has(en.uid))continue;seen.add(en.uid);
       const a=slotUids.has(en.uid)?regAccByUid(en.uid):null;
       if(!a){ignored.push('1 player registered/slot me nahi tha — record me naam nahi dala');continue}
       const key='uid:'+a.uid;
       const prev=applied[key]||null;
       const delta=en.kills-(prev?prev.kills||0:0);
       const first=!prev;
       const matchBonus=(first&&!captainUids.has(String(a.uid)))?1:0; /* captain ko match+100XP settle se mil chuka */
       db.prepare('UPDATE accounts SET kills=MAX(0,COALESCE(kills,0)+?),xp=MAX(0,COALESCE(xp,0)+?),matches=COALESCE(matches,0)+? WHERE id=?')
         .run(delta,delta*10+matchBonus*100,matchBonus,a.id);
       const after=db.prepare('SELECT * FROM accounts WHERE id=?').get(a.id);
       applied[key]={name:a.name||a.ign||'',uid:a.uid,pgaid:a.pgaid||'',kills:en.kills,registered:true};
       savedEntries.push({name:a.name||a.ign||'',uid:String(a.uid),pgaid:a.pgaid||'',kills:en.kills});
       if(delta!==0||first)playerNotif(a.id,'🏆 '+rec.folder+' ('+rec.title+') — 🎯 '+en.kills+' kills! Leaderboard update ho gaya, total kills '+(after.kills||0)+', Level '+(Math.floor(Math.sqrt((after.xp||0)/100))+1)+'.','winner');
       updated.push({name:a.name,pgaid:a.pgaid||'',uid:a.uid,kills:en.kills,delta,totalKills:after.kills||0,
         xpGain:delta*10+matchBonus*100,level:Math.floor(Math.sqrt((after.xp||0)/100))+1});
      }
      if(!updated.length){db.exec('ROLLBACK');
       return send(res,400,{error:'Sirf registered slot player ka kills chalega — ye ID database me registered nahi hai, record me naam nahi dala gaya.'})}
      /* purana unregistered applied bhi saaf — record me sirf registered */
      for(const k of Object.keys(applied)){const v=applied[k];
       if(!v||!v.registered||!slotUids.has(String(v.uid||'')))delete applied[k]}
      db.prepare("UPDATE match_records SET entries=?,applied=?,status='kills_done',updated=? WHERE id=?")
        .run(JSON.stringify(savedEntries),JSON.stringify(applied),now(),rec.id);
      db.exec('COMMIT');
     }catch(e){try{db.exec('ROLLBACK')}catch(_){}throw e}
     return send(res,200,{ok:true,folder:rec.folder,updated,ignored,
       record:pubMatchRecord(db.prepare('SELECT * FROM match_records WHERE id=?').get(rec.id))})}
   if(p==='/api/admin/clips'&&req.method==='GET')return send(res,200,{clips:db.prepare('SELECT * FROM clips ORDER BY id DESC').all()});
   if(p==='/api/admin/clips'&&req.method==='POST'){if(!['edit','drop'].includes(b.folder)||!b.title)return send(res,400,{error:'Choose folder and title'});db.prepare('INSERT INTO clips(folder,title,url,note,created) VALUES(?,?,?,?,?)').run(b.folder,b.title,b.url||'',b.note||'',now());return send(res,200,{ok:true})}
   if(p==='/api/admin/clips/delete'&&req.method==='POST'){db.prepare('DELETE FROM clips WHERE id=?').run(b.id);return send(res,200,{ok:true})}
   if(p==='/api/admin/notifications'){const since=parseInt(u.searchParams.get('since')||'0')||0;return send(res,200,{notifications:db.prepare('SELECT * FROM notifications WHERE id>? ORDER BY id DESC LIMIT 50').all(since).reverse()})}

   if(p==='/api/admin/broadcast'&&req.method==='POST'){const text=String(b.text||b.message||'').trim().slice(0,500);if(!text)return send(res,400,{error:'Write a notification first'});
     const kind=b.kind==='bot'?'bot':'broadcast';
     /* LOAD FIX: bina {name} wala sab-ko broadcast = EK shared row (1 lakh row nahi) */
     if(!b.uids&&!b.accountId&&!b.pgaid&&!b.uid&&b.target!=='booked'&&!/\{(name|ign|pgaid)\}/i.test(text)){
       db.prepare('INSERT INTO notifications(text,created,account_id,kind,title) VALUES(?,?,?,?,?)').run(text,now(),null,kind,'PGA ESPORTS');
       return send(res,200,{ok:true,sent:db.prepare('SELECT COUNT(*) c FROM accounts').get().c,shared:true});}
     let targets=[];if(Array.isArray(b.uids)&&b.uids.length){const seenU=new Set();for(const u of b.uids){const key=String(u);if(seenU.has(key))continue;seenU.add(key);const t=db.prepare('SELECT * FROM accounts WHERE uid=? OR pgaid=?').get(key,key);if(t)targets.push(t)}}else if(b.target==='booked')targets=db.prepare('SELECT DISTINCT a.* FROM accounts a JOIN bookings bk ON bk.captain_id=a.id').all();else if(b.accountId||b.pgaid||b.uid){const t=db.prepare('SELECT * FROM accounts WHERE id=? OR pgaid=? OR uid=?').get(b.accountId||0,b.pgaid||'',String(b.uid||''));if(t)targets=[t]}else targets=db.prepare('SELECT * FROM accounts').all();
     db.exec('BEGIN');try{for(const t of targets){const msg=text.replace(/\{name\}/gi,t.ign||t.name||'Warrior').replace(/\{ign\}/gi,t.ign||t.name||'Warrior').replace(/\{pgaid\}/gi,t.pgaid||'');db.prepare('INSERT INTO notifications(text,created,account_id,kind,title) VALUES(?,?,?,?,?)').run(msg,now(),t.id,kind,'PGA ESPORTS')}db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}
     return send(res,200,{ok:true,sent:targets.length})}
   if(p==='/api/admin/winner'&&req.method==='POST'){const w=b.winner||b;const withRanking=b.withRanking!==false;const prevId=getSet('winnerId','');if(!w.id)w.id='w-'+crypto.createHash('sha256').update(JSON.stringify(w.players||[])+(w.team||'')).digest('hex').slice(0,16);const dup=withRanking&&String(w.id)===String(prevId);setSet('winner',JSON.stringify(w));if(withRanking&&!dup){setSet('winnerId',String(w.id));const seenPl=new Set();const players=(w.players||[]).filter(pl=>{const k=String(pl.uid||pl.pgaid||pl.name||'');if(seenPl.has(k))return false;seenPl.add(k);return true});db.prepare('INSERT INTO notifications(text,created,account_id,kind,title) VALUES(?,?,?,?,?)').run('🏆 BOOYAH! '+(w.team||'Winner squad')+' won the match — winner slide Home par live hai!',now(),null,'winner','PGA ESPORTS');for(const pl of players){if(pl.registered===false)continue;const a=db.prepare('SELECT * FROM accounts WHERE uid=? OR pgaid=?').get(String(pl.uid||''),String(pl.pgaid||''));if(a){const k=Math.max(0,Math.min(60,parseInt(pl.kills)||0));db.prepare('UPDATE accounts SET kills=kills+?,wins=wins+1,xp=xp+? WHERE id=?').run(k,100+k*10,a.id)}}}return send(res,200,{ok:true,winner:w,duplicate:!!dup})}
if(p==='/api/admin/ranking-official'&&req.method==='POST'){
     /* OFFICIAL RANKING (Abdullah 2026-12-15): screenshot se 48 naam+kills.
        Sirf registered (game IGN match) player ka kills/XP/matches/level badhega,
        unregistered bilkul ignore. Ek batch dobara OK = double nahi. */
     const playersIn=Array.isArray(b.players)?b.players.slice(0,48):[];
     if(!playersIn.length)return send(res,400,{error:'Screenshot se naam detect karke bhejo — list khali hai'});
     const matchName=String(b.matchName||'Official PGA Match').trim().slice(0,60)||'Official PGA Match';
     const batchId=String(b.batchId||'').slice(0,80)||('rk-'+crypto.createHash('sha256').update(JSON.stringify(playersIn)+matchName).digest('hex').slice(0,16));
     if(batchId===getSet('rankingBatchId',''))return send(res,200,{ok:true,duplicate:true,updated:[],ignored:playersIn.map(x=>String(x.name||'')),note:'Yehi screenshot pehle OK ho chuka hai — ranking dobara nahi badhi'});
     const norm=s=>String(s||'').toLowerCase().replace(/[^a-z0-9]/g,'');
     const core=s=>norm(s).replace(/\d+$/,'');
     const accs=db.prepare("SELECT * FROM accounts WHERE status='active'").all();
     const updated=[],ignored=[],seenAcc=new Set(),seenName=new Set();
     db.exec('BEGIN');
     try{
       for(const pl of playersIn){
         const name=String(pl.name||'').trim().slice(0,40); if(!name)continue;
         const nk=norm(name); if(!nk||seenName.has(nk))continue; seenName.add(nk);
         const kills=Math.max(0,Math.min(60,parseInt(pl.kills)||0));
         let cand=accs.filter(a=>norm(a.name)===nk);
         if(!cand.length&&core(name).length>=3)cand=accs.filter(a=>core(a.name)===core(name));
         if(cand.length!==1){ignored.push(name+(cand.length>1?' (same naam ke 2 account — PGAID se check karo)':''));continue}
         const a=cand[0]; if(seenAcc.has(a.id))continue; seenAcc.add(a.id);
         const xpGain=100+kills*10; /* official match +100 XP, 1 kill +10 XP */
         db.prepare('UPDATE accounts SET kills=COALESCE(kills,0)+?,xp=COALESCE(xp,0)+?,matches=COALESCE(matches,0)+1 WHERE id=?').run(kills,xpGain,a.id);
         const after=db.prepare('SELECT * FROM accounts WHERE id=?').get(a.id);
         playerNotif(a.id,'🏆 Official match ranking update! '+matchName+' — 🎯 '+kills+' kills, +'+xpGain+' XP. Total kills '+(after.kills||0)+', Level '+(Math.floor(Math.sqrt((after.xp||0)/100))+1)+'. Leaderboard par live hai!','winner');
         updated.push({name:a.name,pgaid:a.pgaid||'',uid:a.uid,kills,points:kills*2,xpGain,totalKills:after.kills||0,totalXp:after.xp||0,matches:after.matches||0,level:Math.floor(Math.sqrt((after.xp||0)/100))+1});
       }
       setSet('rankingBatchId',batchId);
       setSet('rankingLast',JSON.stringify({matchName,at:now(),updated:updated.length,ignored:ignored.length}));
       db.exec('COMMIT');
     }catch(e){db.exec('ROLLBACK');throw e}
     return send(res,200,{ok:true,duplicate:false,matchName,updated,ignored})}
   if(p==='/api/admin/badge'&&req.method==='POST'){const a=db.prepare('SELECT * FROM accounts WHERE id=? OR pgaid=? OR uid=?').get(b.accountId||0,b.pgaid||'',String(b.uid||''));if(!a)return send(res,404,{error:'Account not found'});const on=(b.approve!==undefined?!!b.approve:(b.give!==undefined?!!b.give:!!b.on));db.prepare('UPDATE accounts SET badge=?,blue_tick=?,badge_status=? WHERE id=?').run(on?1:0,on?1:0,on?'approved':(b.reject?'rejected':'removed'),a.id);playerNotif(a.id,on?('Congratulations '+(a.name||'Warrior')+'! The admin watched your gameplay and gave you the PGA BADGE — the eagle badge now shows on your profile corner, Home and Rankings, and 📞 call support is unlocked: the call symbol now shows in your PGA Chats. '+(a.pgaid||'')):('Warrior, the admin has removed your PGA Badge. Call support is now locked — support is chat only. '+(a.pgaid||'')),'bot');return send(res,200,{ok:true,account:pub(db.prepare('SELECT * FROM accounts WHERE id=?').get(a.id))})}
   if(p==='/api/admin/booking/delete'&&req.method==='POST'){const bk=db.prepare('SELECT * FROM bookings WHERE match_id=? AND slot=?').get(b.matchId,parseInt(b.slot));const r=db.prepare('DELETE FROM bookings WHERE match_id=? AND slot=?').run(b.matchId,parseInt(b.slot));if(r.changes&&bk)db.prepare('UPDATE accounts SET xp=MAX(0,xp-?),matches=MAX(0,matches-?) WHERE id=?').run(bk.counted?150:50,bk.counted?1:0,bk.captain_id);return send(res,200,{ok:true,removed:r.changes})}
   if(p==='/api/admin/tickets/delete'&&req.method==='POST'){db.prepare('DELETE FROM tickets WHERE id=?').run(b.id);return send(res,200,{ok:true})}
   if(p==='/api/admin/tickets/delete-thread'&&req.method==='POST'){const uid=String(b.uid||'').replace(/\D/g,'');if(!uid)return send(res,400,{error:'UID chahiye'});const r=db.prepare('DELETE FROM tickets WHERE uid=?').run(uid);return send(res,200,{ok:true,uid,removed:r.changes})}
   if(p==='/api/admin/factory-reset'&&req.method==='POST'){
     if(!adm.main)return send(res,403,{error:'Only the owner admin can factory reset'});
     if(b.confirm!=='RESET')return send(res,400,{error:'Type RESET to confirm'});
     factoryReset(true);seedMatch();
     return send(res,200,{ok:true,accounts:0,matches:db.prepare('SELECT COUNT(*) c FROM matches').get().c,admins:db.prepare('SELECT COUNT(*) c FROM admins').get().c});}
   if(p==='/api/admin/stats')return send(res,200,{accounts:db.prepare('SELECT COUNT(*) c FROM accounts').get().c,bookings:db.prepare('SELECT COUNT(*) c FROM bookings').get().c,admins:db.prepare('SELECT COUNT(*) c FROM admins').get().c,matches:db.prepare('SELECT COUNT(*) c FROM matches').get().c,maxAdmins:MAX_ADMINS,db:{persistent:TURSO_ON,mode:TURSO_ON?'turso-permanent':'local-temporary'},emailOtp:!!(((process.env.PGA_RESEND_API_KEY||process.env.RESEND_API_KEY)||(process.env.PGA_BREVO_API_KEY||process.env.BREVO_API_KEY))&&(process.env.PGA_OTP_FROM||process.env.OTP_FROM))});
   if(p==='/api/admin/backup'&&req.method==='GET'){if(!adm.main)return send(res,403,{error:'Only the owner admin can download backup'});
     const snap=localSnapshot();snap.sessions=[];snap.admin_sessions=[];snap.otp_codes=[];return send(res,200,{app:'pga-esports',version:1,exportedAt:now(),persistent:TURSO_ON,tables:snap});}
   if(p==='/api/admin/restore'&&req.method==='POST'){if(!adm.main)return send(res,403,{error:'Only the owner admin can restore backup'});
     const tables=b.tables||b;
     if(!tables||typeof tables!=='object'||!Array.isArray(tables.accounts))return send(res,400,{error:'Ye sahi PGA backup file nahi hai'});
     const clean={};for(const t of TABLES)clean[t]=Array.isArray(tables[t])?tables[t]:[];
     journalOn=false;
     try{applySnapshotLocal(clean);
       if(TURSO_ON)await pushSnapshotToTurso(clean);
     }finally{journalOn=true}
     seedOwnerAdmin();seedMatch();
     const counts={};for(const t of TABLES)counts[t]=clean[t].length;
     return send(res,200,{ok:true,restored:counts,persistent:TURSO_ON});}
  }
  return send(res,404,{error:'Not found'});
 }
 // static: public/ first, root fallback (GitHub upload may place files at root)
 const rel=p==='/'?'index.html':p.replace(/^\//,'');
 const pubDir=path.join(__dirname,'public');
 let fp=path.join(pubDir,rel);
 if(!fp.startsWith(pubDir)||!fs.existsSync(fp)||fs.statSync(fp).isDirectory()){
   const rootFp=path.join(__dirname,rel);
   const allowed=['index.html','eagle.jpg','arena.webp','bermuda.mp3','welcome.mp3','welcome-voice.mp3','robots.txt','sitemap.xml'].includes(rel);
   if(allowed&&fs.existsSync(rootFp)&&!fs.statSync(rootFp).isDirectory())fp=rootFp;
   else fp=fs.existsSync(path.join(pubDir,'index.html'))?path.join(pubDir,'index.html'):path.join(__dirname,'index.html');
 }
 const st=fs.statSync(fp),type=MIME[path.extname(fp)]||'text/html';
 /* LOAD FIX: index.html (1.1MB) har load par disk se padh+gzip hota tha — ab
    memory cache (mtime badle to refresh), assets browser cache 1 din, audio range. */
 const isIndex=path.basename(fp)==='index.html';
 const gzip=['text/html','text/plain','application/xml'].includes(type)&&/\bgzip\b/.test(req.headers['accept-encoding']||'');
 const etag='"'+st.size+'-'+Math.floor(st.mtimeMs)+(gzip?'-gzip':'')+'"';
 const cacheCtl=isIndex?'no-cache':'public, max-age=86400, stale-while-revalidate=604800';
 const inm=req.headers['if-none-match'];
 if(inm&&inm.split(',').map(x=>x.trim().replace(/^W\//,'')).some(x=>x==='*'||x===etag)){
   res.writeHead(304,{'ETag':etag,'Cache-Control':cacheCtl,'Vary':'Accept-Encoding'});return res.end();
 }
 global.__staticCache=global.__staticCache||new Map();
 const ck=fp+'|'+st.size+'|'+Math.floor(st.mtimeMs);
 let ent=global.__staticCache.get(ck);
 if(!ent){const raw=fs.readFileSync(fp);
   ent={raw,gz:['text/html','text/plain','application/xml'].includes(type)?zlib.gzipSync(raw,{level:6}):null};
   if(global.__staticCache.size>24)global.__staticCache.clear();
   global.__staticCache.set(ck,ent);}
 const range=req.headers.range&&!gzip&&/^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
 if(range&&(type==='audio/mpeg'||type==='image/jpeg'||type==='image/webp')){
   let a=range[1]?parseInt(range[1]):0,b=range[2]?parseInt(range[2]):ent.raw.length-1;
   if(a>ent.raw.length-1){res.writeHead(416,{'Content-Range':'bytes */'+ent.raw.length});return res.end()}
   b=Math.min(b,ent.raw.length-1);
   res.writeHead(206,{'Content-Type':type,'Cache-Control':cacheCtl,'ETag':etag,'Accept-Ranges':'bytes',
     'Content-Range':'bytes '+a+'-'+b+'/'+ent.raw.length,'Content-Length':b-a+1});
   return res.end(req.method==='HEAD'?undefined:ent.raw.subarray(a,b+1));}
 const buf=gzip&&ent.gz?ent.gz:ent.raw;
 const headers={'Content-Type':type,'Cache-Control':cacheCtl,'ETag':etag,'Vary':'Accept-Encoding','Accept-Ranges':'bytes','Content-Length':buf.length};
 if(gzip&&ent.gz)headers['Content-Encoding']='gzip';
 res.writeHead(200,headers);
 if(req.method==='HEAD')return res.end();
 res.end(buf);
 }catch(e){console.error(e);send(res,500,{error:'Server error'})}
});

/* v0.62 SERVER AWAAZ RELAY (WebSocket): free TURN relay phone network par jud
   nahi raha tha, call Connecting/relay try par atka, awaaz nahi. Answer ke
   baad dono phone yahan judte hain, mic PCM binary frame dusri taraf forward
   hota hai. Sirf usi call ke caller/callee, token check ke saath. */
server.on('upgrade',(req,socket)=>{
 try{
  const u=new URL(req.url,'http://x');
  if(u.pathname!=='/api/call/audio'){socket.destroy();return}
  const token=u.searchParams.get('token')||'',callId=u.searchParams.get('callId')||'';
  const fake={headers:{authorization:'Bearer '+token}};
  const adm=adminAuth(fake),acc=adm?null:auth(fake);
  const calls=global.__pgaCalls||new Map(),c=calls.get(callId);
  if((!adm&&!acc)||!c||(c.state!=='connected'&&c.state!=='ringing')){socket.destroy();return} /* v0.69 ringing me hi relay jud jaye */
  const meKey=adm?('admin:'+adm.id):('uid:'+acc.uid);
  const side=c.callerKey===meKey?'caller':((c.calleeKey===meKey||(adm&&!c.fromAdmin)||(acc&&c.fromAdmin&&c.toUid===acc.uid))?'callee':null);
  if(!side){socket.destroy();return}
  const key=req.headers['sec-websocket-key'];
  if(!key){socket.destroy();return}
  const accept=crypto.createHash('sha1').update(key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+accept+'\r\n\r\n');
  socket.setNoDelay(true);
  global.__pgaCallAudio=global.__pgaCallAudio||new Map();
  let room=global.__pgaCallAudio.get(callId);
  if(!room){room={};global.__pgaCallAudio.set(callId,room)}
  if(room[side]&&room[side]!==socket)try{room[side].destroy()}catch(e){}
  room[side]=socket;
  const sendFrame=(sock,opcode,payload)=>{
   if(!sock||sock.destroyed)return;
   const len=payload.length;let head;
   if(len<126){head=Buffer.alloc(2);head[1]=len}
   else if(len<65536){head=Buffer.alloc(4);head[1]=126;head.writeUInt16BE(len,2)}
   else{head=Buffer.alloc(10);head[1]=127;head.writeBigUInt64BE(BigInt(len),2)}
   head[0]=0x80|opcode;
   try{sock.write(Buffer.concat([head,payload]))}catch(e){}};
  const other=()=>room[side==='caller'?'callee':'caller'];
  if(room.caller&&room.callee){sendFrame(room.caller,1,Buffer.from('{"type":"peer"}'));sendFrame(room.callee,1,Buffer.from('{"type":"peer"}'))}
  let buf=Buffer.alloc(0),frag=[];
  socket.on('data',chunk=>{
   buf=Buffer.concat([buf,chunk]);
   while(buf.length>=2){
    const fin=!!(buf[0]&0x80),op=buf[0]&0x0f,masked=!!(buf[1]&0x80);
    let len=buf[1]&0x7f,off=2;
    if(len===126){if(buf.length<4)return;len=buf.readUInt16BE(2);off=4}
    else if(len===127){if(buf.length<10)return;len=Number(buf.readBigUInt64BE(2));off=10}
    if(len>65536){socket.destroy();return}
    const maskOff=off;if(masked)off+=4;
    if(buf.length<off+len)return;
    let payload=Buffer.from(buf.subarray(off,off+len));
    if(masked)for(let i=0;i<payload.length;i++)payload[i]^=buf[maskOff+(i%4)];
    buf=buf.subarray(off+len);
    if(op===8){try{socket.end()}catch(e){}return}
    if(op===9){sendFrame(socket,10,payload);continue}
    if(op===2||op===0){frag.push(payload);
     if(fin){const full=Buffer.concat(frag);frag=[];
      if(full.length&&full.length<=65536)sendFrame(other(),2,full)}}
   }});
  const pingInt=setInterval(()=>sendFrame(socket,9,Buffer.alloc(0)),15000); /* v0.69 proxy idle-close band */
  const bye=()=>{clearInterval(pingInt);if(room[side]===socket){delete room[side];
    sendFrame(other(),1,Buffer.from('{"type":"peer-left"}'));
    if(!room.caller&&!room.callee)global.__pgaCallAudio.delete(callId)}};
  socket.on('close',bye);socket.on('error',bye);
 }catch(e){try{socket.destroy()}catch(_){}}
});
server.keepAliveTimeout=65000;server.headersTimeout=66000;server.requestTimeout=120000;
/* ghante me ek baar: 7 din purani notification + rate-limit map saaf (poll par nahi) */
setInterval(()=>{try{const cut7=new Date(Date.now()-7*86400000).toISOString();
  db.prepare("DELETE FROM notifications WHERE created<?").run(cut7);
  db.prepare("DELETE FROM tickets WHERE COALESCE(replied_at,created)<?").run(cut7);
  db.prepare("DELETE FROM reset_requests WHERE created<?").run(cut7);}catch(e){}
 const t=Date.now();for(const[k,v]of attempts)if(!v.some(x=>t-x<600000))attempts.delete(k);
},3600000).unref();
initDb().catch(e=>console.error('initDb',e)).finally(()=>{
 server.listen(PORT,()=>console.log('PGA ESPORTS running on port '+PORT+(TURSO_ON?' (permanent Turso DB ON)':' (local DB)')));});
for(const sig of['SIGTERM','SIGINT'])process.on(sig,async()=>{
 try{await flushJournal()}catch(e){}
 process.exit(0);});
