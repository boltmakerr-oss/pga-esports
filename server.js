// PGA ESPORTS — zero-dependency Node server (Node 22+)
// DB: node:sqlite file (DB_PATH env). See README for Postgres shift.
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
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
CREATE TABLE IF NOT EXISTS reset_requests(id INTEGER PRIMARY KEY,uid TEXT,gmail TEXT,note TEXT,status TEXT DEFAULT 'pending',created TEXT);`);
const hash=p=>{const s=crypto.randomBytes(16).toString('hex');return s+':'+crypto.scryptSync(p,s,64).toString('hex')};
const verify=(p,h)=>{if(!h||!h.includes(':'))return false;const[s,x]=h.split(':');return crypto.timingSafeEqual(Buffer.from(x,'hex'),crypto.scryptSync(p,s,64))};
const tok=()=>crypto.randomBytes(32).toString('hex');
const now=()=>new Date().toISOString();
const getSet=(k,d='')=>{const r=db.prepare('SELECT v FROM settings WHERE k=?').get(k);return r?r.v:d};
const setSet=(k,v)=>db.prepare('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k,String(v));
const attempts=new Map();
function rate(key){const t=Date.now(),a=(attempts.get(key)||[]).filter(x=>t-x<600000);attempts.set(key,a);return a.length>=10}
function fail(key){const a=attempts.get(key)||[];a.push(Date.now());attempts.set(key,a)}
function send(res,code,obj){res.writeHead(code,{'Content-Type':'application/json'});res.end(JSON.stringify(obj))}
function body(req){return new Promise(r=>{let d='';req.on('data',c=>d+=c);req.on('end',()=>{try{r(JSON.parse(d||'{}'))}catch{r({})}})})}
function auth(req){const t=(req.headers.authorization||'').replace('Bearer ','');if(!t)return null;const s=db.prepare('SELECT account_id FROM sessions WHERE token=?').get(t);return s?db.prepare('SELECT * FROM accounts WHERE id=?').get(s.account_id):null}
function adminAuth(req){const t=(req.headers.authorization||'').replace('Bearer ','');if(!t)return null;const s=db.prepare('SELECT admin_id FROM admin_sessions WHERE token=?').get(t);return s?db.prepare('SELECT * FROM admins WHERE id=?').get(s.admin_id):null}
const pub=a=>a?{id:a.id,uid:a.uid,gmail:a.gmail,name:a.name,realName:a.real_name,status:a.status,xp:a.xp,matches:a.matches,tag:'#'+String(100000+a.id)}:null;
function roomVisible(){const mt=getSet('match_time');if(!mt||!getSet('room_id'))return false;const t=new Date(mt).getTime();return Date.now()>=t-10*60*1000}
function bookingOpen(){return getSet('booking_open')==='1'&&!!getSet('match_time')}
const MIME={'.html':'text/html','.jpg':'image/jpeg','.mp3':'audio/mpeg','.js':'text/javascript','.css':'text/css','.png':'image/png'};
const server=http.createServer(async(req,res)=>{
 const u=new URL(req.url,'http://x'),p=u.pathname;
 try{
 if(p.startsWith('/api/')){
  const b=req.method==='POST'?await body(req):{};
  if(p==='/api/signup'&&req.method==='POST'){
   const{uid,gmail,name,realName,password,age16}=b;
   if(!uid||!gmail||!name||!password)return send(res,400,{error:'UID, Gmail, name and password are required'});
   if(!age16)return send(res,400,{error:'Please confirm you are 16+'});
   if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(gmail)))return send(res,400,{error:'Enter a valid Gmail address'});
   if(db.prepare('SELECT id FROM accounts WHERE uid=?').get(String(uid)))return send(res,409,{error:'This UID is already registered. Please log in.'});
   if(db.prepare('SELECT id FROM accounts WHERE gmail=?').get(String(gmail).toLowerCase()))return send(res,409,{error:'This Gmail is already registered. Please log in.'});
   const recovery='PGA-'+crypto.randomBytes(4).toString('hex').toUpperCase();
   const r=db.prepare('INSERT INTO accounts(uid,gmail,name,real_name,pass,recovery,created) VALUES(?,?,?,?,?,?,?)').run(String(uid),String(gmail).toLowerCase(),name,realName||'',hash(password),hash(recovery),now());
   const t=tok();db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(t,r.lastInsertRowid,now());
   return send(res,200,{token:t,account:pub(db.prepare('SELECT * FROM accounts WHERE id=?').get(r.lastInsertRowid)),recoveryCode:recovery});
  }
  if(p==='/api/login'&&req.method==='POST'){
   if(rate('login:'+b.uid))return send(res,429,{error:'Too many attempts. Please wait 10 minutes.'});
   const a=db.prepare('SELECT * FROM accounts WHERE uid=?').get(String(b.uid||''));
   if(!a||!verify(b.password||'',a.pass)){fail('login:'+b.uid);return send(res,401,{error:'Wrong UID or password'})}
   if(a.status!=='active')return send(res,403,{error:'Account is '+a.status+'. Please contact support.'});
   const t=tok();db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(t,a.id,now());
   return send(res,200,{token:t,account:pub(a)});
  }
  if(p==='/api/logout'){const t=(req.headers.authorization||'').replace('Bearer ','');db.prepare('DELETE FROM sessions WHERE token=?').run(t);return send(res,200,{ok:true})}
  if(p==='/api/me'){const a=auth(req);return a?send(res,200,{account:pub(a)}):send(res,401,{error:'Please log in'})}
  if(p==='/api/match'){
   const booked=db.prepare('SELECT slot,team FROM bookings ORDER BY slot').all();
   return send(res,200,{title:'FREE MATCH',map:'BR Bermuda',note:'No Prize Pool · Only Practice',slots:12,perSlot:4,booked,matchTime:getSet('match_time'),bookingOpen:bookingOpen()});
  }
  if(p==='/api/book'&&req.method==='POST'){
   const a=auth(req);if(!a)return send(res,401,{error:'Please log in'});
   if(!bookingOpen())return send(res,403,{error:'Slot booking is not open yet. Wait for the match announcement.'});
   const slot=parseInt(b.slot),players=b.players||[];
   if(!(slot>=1&&slot<=12))return send(res,400,{error:'Choose a slot from 1 to 12'});
   if(!b.team||players.length!==4||players.some(x=>!x.uid||!x.name))return send(res,400,{error:'Team name and all 4 player UIDs/names are required'});
   if(new Set(players.map(x=>String(x.uid))).size!==4)return send(res,400,{error:'All 4 player UIDs must be different'});
   if(db.prepare('SELECT id FROM bookings WHERE slot=?').get(slot))return send(res,409,{error:'This slot is already booked'});
   if(db.prepare('SELECT id FROM bookings WHERE captain_id=?').get(a.id))return send(res,409,{error:'Your team is already booked'});
   db.prepare('INSERT INTO bookings(slot,team,captain_id,players,created) VALUES(?,?,?,?,?)').run(slot,b.team,a.id,JSON.stringify(players),now());
   db.prepare('UPDATE accounts SET xp=xp+50,matches=matches+1 WHERE id=?').run(a.id);
   db.prepare('INSERT INTO records(title,detail,created) VALUES(?,?,?)').run('FREE MATCH booking','Slot '+slot+' '+b.team,now());
   return send(res,200,{ok:true,slot,team:b.team});
  }
  if(p==='/api/my-booking'){
   const a=auth(req);if(!a)return send(res,401,{error:'Please log in'});
   let bk=db.prepare('SELECT * FROM bookings WHERE captain_id=?').get(a.id);if(!bk){bk=db.prepare('SELECT * FROM bookings').all().find(x=>{try{return JSON.parse(x.players).some(pl=>String(pl.uid)===String(a.uid))}catch{return false}})}
   if(!bk)return send(res,200,{booking:null});
   const vis=roomVisible();
   return send(res,200,{booking:{slot:bk.slot,team:bk.team,players:JSON.parse(bk.players)},matchTime:getSet('match_time'),room:vis?{roomId:getSet('room_id'),password:getSet('room_password')}:null,roomLocked:!vis});
  }
  if(p==='/api/support'&&req.method==='POST'){
   const a=auth(req);const msg=String(b.message||'');
   if(/hacker|refund|cheat|hack/i.test(msg)&&!b.proof)return send(res,400,{error:'No. Proof required — send a video proof link with details.'});
   db.prepare('INSERT INTO tickets(account_id,msg,proof,created) VALUES(?,?,?,?)').run(a?a.id:null,msg,b.proof||'',now());
   return send(res,200,{ok:true,reply:'Ticket sent to admin ✅'});
  }
  if(p==='/api/forgot'&&req.method==='POST'){
   const a=db.prepare('SELECT * FROM accounts WHERE uid=? AND gmail=?').get(String(b.uid||''),String(b.gmail||'').toLowerCase());
   if(!a)return send(res,404,{error:'UID and Gmail do not match'});
   if(b.recoveryCode&&verify(b.recoveryCode,a.recovery)&&b.newPassword){
     db.prepare('UPDATE accounts SET pass=? WHERE id=?').run(hash(b.newPassword),a.id);
     db.prepare('DELETE FROM sessions WHERE account_id=?').run(a.id);
     return send(res,200,{ok:true,reply:'Password reset done. Please log in.'});
   }
   if(b.recoveryCode)return send(res,400,{error:'Wrong recovery code'});
   db.prepare('INSERT INTO reset_requests(uid,gmail,note,created) VALUES(?,?,?,?)').run(a.uid,a.gmail,b.note||'No recovery code',now());
   return send(res,200,{ok:true,reply:'Request sent to admin. Send a clear Free Fire profile screenshot in support; it will be approved after UID match.'});
  }
  // ADMIN
  if(p==='/api/admin/status'){const c=db.prepare('SELECT COUNT(*) c FROM admins').get().c;return send(res,200,{configured:c>0,count:c})}
  if(p==='/api/admin/setup'&&req.method==='POST'){
   const c=db.prepare('SELECT COUNT(*) c FROM admins').get().c;
   if(c>0)return send(res,403,{error:'Admin already exists. Please log in.'});
   if(!b.adminId||!b.password)return send(res,400,{error:'Enter Admin ID and password'});
   const r=db.prepare('INSERT INTO admins(admin_id,pass,main,created) VALUES(?,?,1,?)').run(b.adminId,hash(b.password),now());
   const t=tok();db.prepare('INSERT INTO admin_sessions VALUES(?,?,?)').run(t,r.lastInsertRowid,now());
   return send(res,200,{token:t,main:true});
  }
  if(p==='/api/admin/login'&&req.method==='POST'){
   if(rate('admin:'+b.adminId))return send(res,429,{error:'Too many attempts. Please wait 10 minutes.'});
   const a=db.prepare('SELECT * FROM admins WHERE admin_id=?').get(String(b.adminId||''));
   if(!a||!verify(b.password||'',a.pass)){fail('admin:'+b.adminId);return send(res,401,{error:'Wrong Admin ID or password'})}
   const t=tok();db.prepare('INSERT INTO admin_sessions VALUES(?,?,?)').run(t,a.id,now());
   return send(res,200,{token:t,main:!!a.main});
  }
  if(p.startsWith('/api/admin/')){
   const adm=adminAuth(req);if(!adm)return send(res,401,{error:'Please log in as admin'});
   if(p==='/api/admin/accounts'){
     const q='%'+(u.searchParams.get('q')||'')+'%';
     const rows=db.prepare('SELECT * FROM accounts WHERE name LIKE ? OR uid LIKE ? OR gmail LIKE ? ORDER BY id DESC').all(q,q,q);
     return send(res,200,{accounts:rows.map(pub),total:rows.length});
   }
   if(p==='/api/admin/action'&&req.method==='POST'){
     if(!['banned','frozen','active'].includes(b.status))return send(res,400,{error:'Invalid status'});
     db.prepare('UPDATE accounts SET status=? WHERE id=?').run(b.status,b.accountId);
     if(b.status!=='active')db.prepare('DELETE FROM sessions WHERE account_id=?').run(b.accountId);
     return send(res,200,{ok:true});
   }
   if(p==='/api/admin/squads'){const rows=db.prepare('SELECT b.*,a.name captain,a.uid captain_uid FROM bookings b JOIN accounts a ON a.id=b.captain_id ORDER BY slot').all();return send(res,200,{squads:rows.map(r=>({slot:r.slot,team:r.team,captain:r.captain,captainUid:r.captain_uid,players:JSON.parse(r.players)}))})}
   if(p==='/api/admin/match'&&req.method==='POST'){
     if(!b.matchTime||isNaN(new Date(b.matchTime)))return send(res,400,{error:'Set a valid match date and time'});
     if(b.fresh){db.prepare('DELETE FROM bookings').run();setSet('room_id','');setSet('room_password','')}
     setSet('match_time',new Date(b.matchTime).toISOString());setSet('booking_open','1');
     db.prepare('INSERT INTO records(title,detail,created) VALUES(?,?,?)').run('Match announced','FREE MATCH at '+getSet('match_time')+', booking open',now());
     return send(res,200,{ok:true,matchTime:getSet('match_time'),bookingOpen:true})}
   if(p==='/api/admin/reset-match'&&req.method==='POST'){
     db.prepare('DELETE FROM bookings').run();setSet('match_time','');setSet('room_id','');setSet('room_password','');setSet('booking_open','0');
     db.prepare('INSERT INTO records(title,detail,created) VALUES(?,?,?)').run('Match reset','All match data cleared',now());
     return send(res,200,{ok:true,bookingOpen:false})}
   if(p==='/api/admin/room'&&req.method==='POST'){setSet('room_id',b.roomId||'');setSet('room_password',b.password||'');if(b.matchTime)setSet('match_time',b.matchTime);db.prepare('INSERT INTO records(title,detail,created) VALUES(?,?,?)').run('Room set','Match '+getSet('match_time'),now());return send(res,200,{ok:true,matchTime:getSet('match_time')})}
   if(p==='/api/admin/create'&&req.method==='POST'){
     if(!adm.main)return send(res,403,{error:'Only the main admin can create a new admin'});
     const c=db.prepare('SELECT COUNT(*) c FROM admins').get().c;
     if(c>=3)return send(res,403,{error:'Maximum 3 admins reached'});
     if(!b.adminId||!b.password)return send(res,400,{error:'Enter Admin ID and password'});
     if(db.prepare('SELECT id FROM admins WHERE admin_id=?').get(b.adminId))return send(res,409,{error:'This Admin ID already exists'});
     db.prepare('INSERT INTO admins(admin_id,pass,main,created) VALUES(?,?,0,?)').run(b.adminId,hash(b.password),now());
     return send(res,200,{ok:true,count:c+1});
   }
   if(p==='/api/admin/tickets')return send(res,200,{tickets:db.prepare('SELECT * FROM tickets ORDER BY id DESC').all(),resets:db.prepare('SELECT * FROM reset_requests ORDER BY id DESC').all()});
   if(p==='/api/admin/records')return send(res,200,{records:db.prepare('SELECT * FROM records ORDER BY id DESC').all()});
   if(p==='/api/admin/stats')return send(res,200,{accounts:db.prepare('SELECT COUNT(*) c FROM accounts').get().c,bookings:db.prepare('SELECT COUNT(*) c FROM bookings').get().c,admins:db.prepare('SELECT COUNT(*) c FROM admins').get().c,matchTime:getSet('match_time'),bookingOpen:bookingOpen()});
  }
  return send(res,404,{error:'Not found'});
 }
 // static: public/ first, root fallback (GitHub upload may place files at root)
 const rel=p==='/'?'index.html':p.replace(/^\//,'');
 const pubDir=path.join(__dirname,'public');
 let fp=path.join(pubDir,rel);
 if(!fp.startsWith(pubDir)||!fs.existsSync(fp)||fs.statSync(fp).isDirectory()){
   const rootFp=path.join(__dirname,rel);
   const allowed=['index.html','eagle.jpg','bermuda.mp3'].includes(rel);
   if(allowed&&fs.existsSync(rootFp)&&!fs.statSync(rootFp).isDirectory())fp=rootFp;
   else fp=fs.existsSync(path.join(pubDir,'index.html'))?path.join(pubDir,'index.html'):path.join(__dirname,'index.html');
 }
 res.writeHead(200,{'Content-Type':MIME[path.extname(fp)]||'text/html','Cache-Control':'no-cache'});
 fs.createReadStream(fp).pipe(res);
 }catch(e){console.error(e);send(res,500,{error:'Server error'})}
});
server.listen(PORT,()=>console.log('PGA ESPORTS running on port '+PORT));
