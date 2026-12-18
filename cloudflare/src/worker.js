// PGA ESPORTS — Cloudflare Workers Free + ek Durable Object (SQLite-backed).
// Original v0.69 server.js ka pura logic server-core.js me waisa hi chalta hai;
// yahan sirf Node shims + WebSocket push/audio relay + static assets routing hai.
import { createPgaServer } from './server-core.js';
import initSqlJs from './sql-wasm.cjs';
import sqlWasmModule from './sql-wasm.wasm';
import nodeCrypto from 'node:crypto';
import nodeZlib from 'node:zlib';
import { Buffer } from 'node:buffer';

globalThis.Buffer = globalThis.Buffer || Buffer;

// ---------- Durable Object SQLite ko node:sqlite jaisa dikhao ----------
function makeDatabaseSync(sql) {
  const bind = (args) => args.map((a) =>
    a === undefined ? null : typeof a === 'boolean' ? (a ? 1 : 0)
    : typeof a === 'bigint' ? Number(a) : a);
  function execOne(q, args) { return sql.exec(q, ...bind(args)); }
  class DatabaseSync {
    constructor() {}
    exec(q) {
      const t = String(q).trim();
      // DO me explicit transaction statements nahi chalte; DO single-threaded hai,
      // isliye BEGIN/COMMIT/ROLLBACK no-op (atomicity request-level par rehti hai).
      if (/^(BEGIN|COMMIT|ROLLBACK|END)\b/i.test(t)) return;
      if (/^PRAGMA\s+(journal_mode|synchronous|cache_size|temp_store|busy_timeout)/i.test(t)) return;
      // multi-statement schema: semicolon par todo (string literal me ; nahi hai schema me)
      const parts = t.split(/;\s*(?=(?:CREATE|ALTER|INSERT|UPDATE|DELETE|PRAGMA|DROP)\b)/i)
        .map((x) => x.trim()).filter(Boolean);
      for (const p of parts) { try { execOne(p, []); } catch (e) { if (parts.length === 1) throw e; } }
    }
    prepare(q) {
      return {
        get: (...args) => { const rows = execOne(q, args).toArray(); return rows[0]; },
        all: (...args) => execOne(q, args).toArray(),
        run: (...args) => {
          const cur = execOne(q, args);
          let lastId = 0;
          try { const r = sql.exec('SELECT last_insert_rowid() AS id').one(); lastId = r ? r.id : 0; } catch (e) {}
          return { changes: cur.rowsWritten || 0, lastInsertRowid: lastId };
        },
      };
    }
  }
  return DatabaseSync;
}

// ---------- baaki Node shims ----------
const fsShim = {
  mkdirSync() {}, existsSync: () => false,
  statSync: () => ({ isDirectory: () => false, size: 0, mtimeMs: 0 }),
  readFileSync: () => Buffer.alloc(0),
};
const pathShim = {
  join: (...a) => a.join('/').replace(/\/+/g, '/'),
  dirname: (p) => String(p).replace(/\/[^/]*$/, '') || '/',
  basename: (p) => String(p).split('/').pop(),
  extname: (p) => { const m = String(p).match(/\.[^.]*$/); return m ? m[0] : ''; },
};
function makeHttpShim() {
  return {
    createServer(handler) {
      return { on() {}, listen(port, cb) { if (cb) cb(); } };
    },
  };
}

// Node req/res jaisa adapter: original handler (req,res) leta hai.
function adaptRequest(request, bodyBuf) {
  const headers = {};
  request.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
  // Cloudflare khud gzip karta hai; server ka apna gzip double-encode kar deta hai
  delete headers['accept-encoding'];
  const u = new URL(request.url);
  const req = {
    url: u.pathname + u.search, method: request.method, headers,
    socket: { remoteAddress: headers['cf-connecting-ip'] || '' },
    _handlers: {},
    on(ev, fn) { this._handlers[ev] = fn; return this; },
  };
  req._emit = () => {
    if (bodyBuf && bodyBuf.length && req._handlers.data) req._handlers.data(bodyBuf);
    if (req._handlers.end) req._handlers.end();
  };
  return req;
}
function adaptResponse() {
  let resolve; const done = new Promise((r) => { resolve = r; });
  const res = {
    statusCode: 200, _headers: {},
    writeHead(code, headers) { this.statusCode = code; Object.assign(this._headers, headers || {}); return this; },
    setHeader(k, v) { this._headers[k] = v; },
    end(buf) { resolve({ status: this.statusCode, headers: this._headers, body: buf || null }); },
  };
  return { res, done };
}


// ---------- FCM PUSH (Abdullah 2026-12-17) ----------
// App band ho tab bhi phone notification + 3 sec music. Service account
// sirf Worker secret PGA_FCM_SERVICE_ACCOUNT me rehta hai (JSON string),
// code/chat/file me kabhi nahi. Secret na ho to push chup-chaap band,
// bell notification pehle jaisa chalta rahega.
let fcmAccess = null; // {token, exp}
let fcmLast = null;   // {at, sent, failed, error} — admin status ke liye
function fcmServiceAccount(env) {
  try {
    const raw = env && env.PGA_FCM_SERVICE_ACCOUNT;
    if (!raw) return null;
    const j = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!j.client_email || !j.private_key || !j.project_id) return null;
    return j;
  } catch (e) { return null; }
}
function b64url(buf) {
  let bin = '';
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function fcmToken(env) {
  if (fcmAccess && fcmAccess.exp > Date.now() + 60000) return fcmAccess.token;
  const sa = fcmServiceAccount(env);
  if (!sa) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  const enc = new TextEncoder();
  const head = b64url(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const claim = b64url(enc.encode(JSON.stringify({
    iss: sa.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token', iat: nowSec, exp: nowSec + 3600,
  })));
  const pem = String(sa.private_key).replace(/-----BEGIN PRIVATE KEY-----/, '')
    .replace(/-----END PRIVATE KEY-----/, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der.buffer,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key,
    enc.encode(head + '.' + claim));
  const jwt = head + '.' + claim + '.' + b64url(sig);
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=' + encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')
      + '&assertion=' + encodeURIComponent(jwt),
  });
  if (!r.ok) throw new Error('FCM auth HTTP ' + r.status);
  const j = await r.json();
  fcmAccess = { token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return fcmAccess.token;
}
async function sendFcm(env, db, targets, title, body, extra) {
  const sa = fcmServiceAccount(env);
  if (!sa) { fcmLast = { at: Date.now(), sent: 0, failed: 0, error: 'secret-not-set' }; return fcmLast; }
  let rows = [];
  try {
    if (targets && targets.all) rows = db.prepare(
      'SELECT token,app_code FROM push_tokens WHERE account_id IS NOT NULL').all();
    else if (targets && targets.admins) rows = db.prepare(
      'SELECT token,app_code FROM push_tokens WHERE admin_id IS NOT NULL').all();
    else if (targets && Array.isArray(targets.accountIds) && targets.accountIds.length) {
      const ids = [...new Set(targets.accountIds.map(Number).filter(Boolean))];
      if (!ids.length) return { sent: 0, failed: 0 };
      rows = db.prepare('SELECT token,app_code FROM push_tokens WHERE account_id IN ('
        + ids.map(() => '?').join(',') + ')').all(...ids);
    }
  } catch (e) { rows = []; }
  /* 24 GHANTE RULE (Abdullah 2026-12-17): naya version aane ke baad timer
     ke andar purana app pura chale — message, notification, match sab
     usi server se aata hai, isliye push bhi purane token par jayega.
     Deadline guzar jaye to jaane-pehchane purane version ke token par
     push band; jiska version abhi save nahi hua (app khula hi nahi)
     use rok nahi rahe, warna update karke bhi notification ruk sakta tha. */
  try {
    const getS = (k) => { const r = db.prepare('SELECT v FROM settings WHERE k=?').get(k); return r ? r.v : ''; };
    const latest = parseInt(getS('app_latest_code')) || 0;
    const deadline = parseInt(getS('app_update_deadline')) || 0;
    if (latest && deadline && Date.now() > deadline)
      rows = rows.filter((r) => !(r.app_code > 0 && r.app_code < latest));
  } catch (e) {}
  const tokens = [...new Set(rows.map((r) => r.token).filter(Boolean))].slice(0, 500);
  if (!tokens.length) { fcmLast = { at: Date.now(), sent: 0, failed: 0, error: 'no-tokens' }; return fcmLast; }
  let access;
  try { access = await fcmToken(env); } catch (e) {
    fcmLast = { at: Date.now(), sent: 0, failed: tokens.length, error: String(e.message || e).slice(0, 120) };
    return fcmLast;
  }
  let sent = 0, failed = 0;
  await Promise.all(tokens.map(async (token) => {
    try {
      const r = await fetch('https://fcm.googleapis.com/v1/projects/' + sa.project_id + '/messages:send', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + access, 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: {
          token,
          /* Data-only (Abdullah 2026-12-17): notification payload hone par
             app band/background me system khud notification dikhata tha
             aur music nahi bajta tha. Data-only se app ki service har
             state me notification banati hai aur music bajati hai. */
          data: { title: String(title || 'PGA ESPORTS'), body: String(body || ''), ...(extra&&extra.countdownTo?{countdownTo:String(extra.countdownTo)}:{}), ...(extra&&extra.tag?{tag:String(extra.tag)}:{}) },
          android: { priority: 'high', ttl: '86400s' },
        } }),
      });
      if (r.ok) sent++;
      else {
        failed++;
        // purana/mara token saaf karo, warna har baar fail hoga
        if (r.status === 404 || r.status === 400) {
          try { db.prepare('DELETE FROM push_tokens WHERE token=?').run(token); } catch (e) {}
        }
      }
    } catch (e) { failed++; }
  }));
  fcmLast = { at: Date.now(), sent, failed, error: failed ? 'some-failed' : '' };
  return fcmLast;
}

export class PgaServer {
  constructor(ctx, env) {
    this.ctx = ctx; this.env = env;
    this.core = null; this.ready = null;
    globalThis.__pgaOnWrite = () => this.broadcastChange();
    globalThis.__pgaPush = (targets, title, body) => {
      try {
        this.ctx.waitUntil((async () => {
          await this.init();
          await sendFcm(this.env, this.core.db, targets, title, body);
        })().catch(() => {}));
      } catch (e) {}
    };
    globalThis.__pgaPushStatus = () => ({
      configured: !!fcmServiceAccount(this.env),
      last: fcmLast,
    });
    this.ctx.blockConcurrencyWhile(async () => { try { await this.init(); } catch (e) { this.initError = String((e && e.stack) || e).slice(0,500); this.core = null; } });
  }
  async init() {
    if (this.core) return;
    const env = {};
    for (const k of ['TURSO_DATABASE_URL','TURSO_AUTH_TOKEN','DATABASE_URL','DATABASE_AUTH_TOKEN',
      'PGA_BREVO_API_KEY','BREVO_API_KEY','PGA_RESEND_API_KEY','RESEND_API_KEY',
      'PGA_OTP_FROM','OTP_FROM','PGA_TURN_URLS','PGA_TURN_USERNAME','PGA_TURN_CREDENTIAL',
      'PGA_OWNER_PASSWORD']) if (this.env[k]) env[k] = this.env[k];
    /* QUOTA FIX (2026-12-17): DO SQLite free tier rows-written limit
       (100k/day) har deploy ke Turso restore (delete+insert pura data)
       se khatam ho gayi, pura server band ho gaya. Ab DB memory wale
       node:sqlite me chalta hai — cold start par Turso se restore,
       har write Turso journal se permanent. DO storage quota lagega
       hi nahi. node:sqlite na mile to purana DO SQLite fallback. */
    let DatabaseSync = null;
    try {
      const sqlite = await import('node:sqlite');
      const RealDB = sqlite.DatabaseSync;
      DatabaseSync = class extends RealDB { constructor() { super(':memory:'); } };
      const probe = new DatabaseSync();
      probe.exec('CREATE TABLE _probe(x)'); probe.exec('DROP TABLE _probe');
      this.dbMode = 'memory-sqlite';
    } catch (e) {
      globalThis.__pgaDbErr1 = String((e && e.message) || e).slice(0, 200);
      /* node:sqlite Workers me sirf stub hai — sql.js WASM memory me
         chalega, quota bilkul nahi lagega. Turso permanent.
         asm.js build Workers me fail hota hai (eval band hai) aur bytes
         se WASM compile bhi band hai, isliye .wasm file module ki tarah
         import karke instantiateWasm hook se dete hain. */
      try {
        const SQL = await initSqlJs({
          instantiateWasm: (imports, cb) => {
            WebAssembly.instantiate(sqlWasmModule, imports)
              .then((instance) => cb(instance))
              .catch((err) => { globalThis.__pgaDbErr2 = String((err && err.message) || err).slice(0, 200); });
            return {};
          },
        });
        const raw = new SQL.Database();
        const bind = (a) => a.map((v) => v === undefined ? null
          : typeof v === 'boolean' ? (v ? 1 : 0)
          : typeof v === 'bigint' ? Number(v) : v);
        DatabaseSync = class {
          constructor() {}
          exec(q) { raw.exec(String(q)); }
          prepare(q) {
            return {
              get: (...args) => { const st = raw.prepare(q);
                try { st.bind(bind(args)); return st.step() ? st.getAsObject() : undefined; }
                finally { st.free(); } },
              all: (...args) => { const st = raw.prepare(q); const rows = [];
                try { st.bind(bind(args)); while (st.step()) rows.push(st.getAsObject()); }
                finally { st.free(); } return rows; },
              run: (...args) => { const st = raw.prepare(q);
                try { st.bind(bind(args)); st.step(); } finally { st.free(); }
                let lastId = 0;
                try { const r = raw.exec('SELECT last_insert_rowid() AS id');
                  lastId = r[0].values[0][0]; } catch (e2) {}
                return { changes: raw.getRowsModified(), lastInsertRowid: lastId }; },
            };
          }
        };
        this.dbMode = 'memory-sqljs';
      } catch (e2) {
        globalThis.__pgaDbErr2 = String((e2 && e2.message) || e2).slice(0, 200);
        DatabaseSync = makeDatabaseSync(this.ctx.storage.sql);
        this.dbMode = 'do-sqlite-fallback';
      }
    }
    globalThis.__pgaDbMode = this.dbMode;
    this.core = createPgaServer({
      http: makeHttpShim(), fs: fsShim, path: pathShim,
      crypto: nodeCrypto, zlib: nodeZlib,
      DatabaseSync, env,
    });
    // Turso restore pura hone tak ruko — aadha data par request nahi chalega
    await this.core.initPromise;
    try { await this.ctx.storage.setAlarm(Date.now() + this.alarmDelay()); } catch (e) {}
  }
  alarmDelay() {
    // agle timer event par theek usi second alarm — slot khulna, password,
    // live start/end ki notification der se na jaye
    try {
      const nowMs = Date.now(); let next = 0;
      for (const m of this.core.db.prepare('SELECT match_time,opts FROM matches').all()) {
        let o = {}; try { o = JSON.parse(m.opts || '{}'); } catch (e) {}
        const start = m.match_time ? new Date(m.match_time).getTime() : 0;
        const evs = [o.bookingOpenAt, o.bookingCloseAt, o.passwordAt, o.endTime]
          .map((x) => x ? new Date(x).getTime() : 0)
          .concat(start ? [start, start - 10 * 60000] : []);
        for (const t of evs) if (t > nowMs && (!next || t < next)) next = t;
      }
      if (next) return Math.max(2000, Math.min(next - nowMs + 300, 10 * 60000));
    } catch (e) {}
    return 10 * 60000;
  }
  stampNow() {
    try {
      if (globalThis.__pgaDataStamp) return globalThis.__pgaDataStamp;
      const r = this.core && this.core.db.prepare("SELECT v FROM settings WHERE k='data_stamp'").get();
      return (r && r.v) || '';
    } catch (e) { return globalThis.__pgaDataStamp || ''; }
  }
  wakeWaiters() {
    // LONG-POLL TURANT (Abdullah 2026-12-18): socket band ho to khula page
    // /api/changes par yahin DO me ruka rehta hai; stamp badalte hi usi
    // pal jawab — Turso stamp baar-baar padhne wala purana rasta 1-2.8s
    // leta tha. Stamp na badla ho (presence/mic) to jagao hi mat.
    const st = this.stampNow();
    if (!st || st === this._lastWokenStamp) return;
    this._lastWokenStamp = st;
    const w = this._waiters || []; this._waiters = [];
    for (const x of w) { clearTimeout(x.t); x.res(st); }
  }
  async changesWait(url) {
    const since = url.searchParams.get('since') || '';
    let st = this.stampNow();
    if (since && st === since) {
      st = await new Promise((res) => {
        const w = { res, t: setTimeout(() => {
          this._waiters = (this._waiters || []).filter((y) => y !== w);
          res(this.stampNow());
        }, 45000) };
        (this._waiters = this._waiters || []).push(w);
      });
    }
    return new Response(JSON.stringify({ stamp: st, changed: !!since && st !== since }),
      { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-PGA-Mode': 'main' } });
  }
  broadcastChange() {
    this.wakeWaiters();
    // SPEED: ek request ke kai writes ek hi push me jayein (40ms coalesce) —
    // phone par push ki baadh nahi, phir bhi 1 second se bahut pehle pahunche
    if (this._bcTimer) return;
    this._bcTimer = setTimeout(() => {
      this._bcTimer = null;
      const msg = JSON.stringify({ type: 'change', at: Date.now() });
      for (const ws of this.ctx.getWebSockets('push')) {
        try { ws.send(msg); } catch (e) {}
      }
    }, 40);
  }
  async fetch(request) {
    try { return await this.fetchInner(request); }
    catch (e) {
      const msg = String((e && e.stack) || e).slice(0, 600);
      this.core = null;
      return new Response(JSON.stringify({ error: 'Server error', detail: msg, initError: this.initError || '', dbMode: this.dbMode || '' }),
        { status: 500, headers: { 'Content-Type': 'application/json' } });
    }
  }
  async fetchInner(request) {
    await this.init();
    // long-poll yahin ruke, Turso refresh ke peeche nahi
    if (new URL(request.url).pathname === '/api/changes')
      return this.changesWait(new URL(request.url));
    /* BACKUP->ASAL FIX: DO quota khatam hone par isolate ne Turso me jo
       likha, DO wapas aane par uski purani memory copy wo nahi dikhati
       thi (leaderboard/chat purana). Har kuch second me Turso se taaza
       copy lo — call par aur jaldi. */
    try {
      const pth = new URL(request.url).pathname;
      const call = pth.startsWith('/api/call/') || pth.startsWith('/api/live-mic/'); /* mic signaling bhi taaza */
      const need = call ? 1000 : 8000;
      const clock = call ? '_lastRefreshCall' : '_lastRefresh';
      if (this.core.refreshFromTurso && Date.now() - (this[clock] || 0) > need) {
        this[clock] = Date.now();
        // STAMP GATE: backup isolate ne kuch likha hi nahi to bhaari
        // pura-refresh request ko 1 second se upar dhakel deta tha.
        // Sirf ek stamp row dekho; badla ho tabhi taaza copy lao.
        let skip = false;
        try {
          if (this.core.stampFromTurso) {
            const remote = await this.core.stampFromTurso();
            if (remote && remote === this.stampNow()) skip = true;
          }
        } catch (e) {}
        if (!skip) await this.core.refreshFromTurso(call
          ? ['settings','accounts','sessions','admins','admin_sessions','call_history']
          : null).catch(() => {});
      }
    } catch (e) {}
    const url = new URL(request.url);
    if (url.pathname === '/api/push') return this.pushSocket(request, url);
    if (url.pathname === '/api/call/audio') return this.audioSocket(request, url);
    const bodyBuf = request.method === 'POST'
      ? Buffer.from(await request.arrayBuffer()) : null;
    const req = adaptRequest(request, bodyBuf);
    const { res, done } = adaptResponse();
    const p = this.core.handler(req, res);
    req._emit();
    await p;
    const out = await done;
    // POST ke baad sab push clients ko fresh data ka signal (call signaling bhi)
    if (request.method === 'POST') {
      /* mic signaling poll (700ms) par push nahi — sirf start/stop par */
      if (!url.pathname.startsWith('/api/live-mic/') || url.pathname === '/api/live-mic/start' || url.pathname === '/api/live-mic/stop')
        this.broadcastChange();
      if (url.pathname === '/api/admin/live-broadcast' && out.body) {
        try { const j = JSON.parse(out.body);
          if ('broadcast' in j) this.pushLbState(j.broadcast); } catch (e) {}
      }
      // Turso journal pakka flush ho, DO so jaye tab bhi (waitUntil)
      this.ctx.waitUntil(this.core.flushJournal().catch(() => {}));
    }
    const headers = new Headers(out.headers);
    // public-state ETag/304: bandwidth bache, data wahi
    if (url.pathname === '/api/public-state' && out.body) {
      const hash = nodeCrypto.createHash('sha1').update(out.body).digest('hex').slice(0, 16);
      const etag = '"' + hash + '"';
      if ((request.headers.get('if-none-match') || '') === etag)
        return new Response(null, { status: 304, headers: { ETag: etag, 'Cache-Control': 'no-cache' } });
      headers.set('ETag', etag); headers.set('Cache-Control', 'no-cache');
    }
    return new Response(out.body, { status: out.status, headers });
  }
  lbViewerCount(exclude) {
    // ek phone/device = ek viewer (do tab khule hon to bhi ek hi gina jayega)
    const keys = new Set();
    for (const ws of this.ctx.getWebSockets('push')) {
      if (ws === exclude) continue;
      const att = ws.deserializeAttachment() || {};
      if (att.viewing && att.viewerKey) keys.add(att.viewerKey);
    }
    return keys.size;
  }
  broadcastViewers(exclude) {
    const n = this.lbViewerCount(exclude);
    globalThis.__pgaLbViewers = n;
    const msg = JSON.stringify({ type: 'lb-viewers', viewers: n });
    for (const ws of this.ctx.getWebSockets('push')) {
      if (ws === exclude) continue;
      const att = ws.deserializeAttachment() || {};
      // count sirf admin / login client / dekhne wale ko — login bina live ka data nahi
      if (att.admin || att.deadly || att.viewing) {
        try { ws.send(msg); } catch (e) {}
      }
    }
  }
  pushLbState(broadcast) {
    // SPEED (Abdullah 2026-12-18): admin OK dabate hi pura live state
    // socket se client tak — client ko alag GET nahi karna padta, wahi
    // dusri request 1 second se upar le jaati thi. Client ko public
    // copy hi (UID/connect code/room kabhi nahi), test/silent match ka
    // broadcast asal players ko nahi, sirf admin + test account ko.
    let silent = false;
    try {
      if (broadcast && broadcast.matchId && this.core) {
        const m = this.core.db.prepare('SELECT name,opts FROM matches WHERE id=?').get(broadcast.matchId);
        if (m) { let o = {}; try { o = JSON.parse(m.opts || '{}'); } catch (e) {}
          silent = !!(o.silent || o.test) || /\bTEST\b/i.test(String(m.name || '')); }
      }
    } catch (e) {}
    const pub = broadcast ? JSON.parse(JSON.stringify(broadcast)) : null;
    if (pub) { delete pub.undo;
      (pub.slots || []).forEach((sl) => { delete sl.captainUid;
        (sl.players || []).forEach((pl) => delete pl.uid); }); }
    const msgAdmin = JSON.stringify({ type: 'lb-state', broadcast: broadcast || null });
    const msgClient = JSON.stringify({ type: 'lb-state', broadcast: pub });
    const msgNone = JSON.stringify({ type: 'lb-state', broadcast: null });
    for (const ws of this.ctx.getWebSockets('push')) {
      const att = ws.deserializeAttachment() || {};
      try {
        if (att.admin) ws.send(msgAdmin);
        else if (att.deadly) ws.send(silent && !att.test ? msgNone : msgClient);
      } catch (e) {}
    }
  }
  lbAuth(att, j) {
    // login ke baad purana socket bhi sahi pehchana jaye, isliye signal ke
    // saath aaya token yahin check hota hai (token kahin save nahi hota)
    let adm = !!att.admin, deadly = !!att.deadly, test = !!att.test;
    try {
      if (j.a) adm = !!this.core.adminAuth({ headers: { authorization: 'Bearer ' + j.a } });
    } catch (e) {}
    try {
      if (j.t && !adm) {
        const acc = this.core.auth({ headers: { authorization: 'Bearer ' + j.t } });
        // 2026-12-18: live broadcast public — har login client dekh sakta hai
        // (attachment wala naam 'deadly' purana hai, matlab ab login client)
        deadly = !!acc;
        test = !!(acc && (String(acc.uid) === '9900123456' || acc.pgaid === '#10003'));
      }
    } catch (e) {}
    return { adm, deadly, test };
  }
  pushSocket(request, url) {
    if (request.headers.get('Upgrade') !== 'websocket')
      return new Response('websocket required', { status: 426 });
    const pair = new WebSocketPair();
    const { adm, deadly, test } = this.lbAuth({}, {
      t: url.searchParams.get('t') || '', a: url.searchParams.get('a') || '',
    });
    this.ctx.acceptWebSocket(pair[1], ['push']);
    pair[1].serializeAttachment({ kind: 'push', admin: adm, deadly, test, viewing: false, viewerKey: '' });
    if (adm || deadly) {
      try { pair[1].send(JSON.stringify({ type: 'lb-viewers', viewers: this.lbViewerCount() })); } catch (e) {}
    }
    return new Response(null, { status: 101, webSocket: pair[0] });
  }
  audioSocket(request, url) {
    if (request.headers.get('Upgrade') !== 'websocket')
      return new Response('websocket required', { status: 426 });
    // Original v0.69 relay wala hi auth/side check
    const token = url.searchParams.get('token') || '';
    const callId = url.searchParams.get('callId') || '';
    const fake = { headers: { authorization: 'Bearer ' + token } };
    const adm = this.core.adminAuth(fake);
    const acc = adm ? null : this.core.auth(fake);
    const calls = globalThis.__pgaCalls || new Map();
    let c = calls.get(callId);
    if (!c) { try { const r = this.core.db.prepare('SELECT v FROM settings WHERE k=?').get('call:' + callId);
      if (r) { c = JSON.parse(r.v); calls.set(callId, c); } } catch (e) {} }
    if ((!adm && !acc) || !c || (c.state !== 'connected' && c.state !== 'ringing'))
      return new Response('call not found', { status: 403 });
    const meKey = adm ? ('admin:' + adm.id) : ('uid:' + acc.uid);
    const side = c.callerKey === meKey ? 'caller'
      : ((c.calleeKey === meKey || (adm && !c.fromAdmin) || (acc && c.fromAdmin && c.toUid === acc.uid)) ? 'callee' : null);
    if (!side) return new Response('no side', { status: 403 });
    // purana socket usi side ka band karo (reconnect case)
    for (const ws of this.ctx.getWebSockets('audio:' + callId)) {
      const att = ws.deserializeAttachment() || {};
      if (att.side === side) { try { ws.close(4000, 'replaced'); } catch (e) {} }
    }
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], ['audio:' + callId]);
    pair[1].serializeAttachment({ kind: 'audio', callId, side });
    const peers = this.ctx.getWebSockets('audio:' + callId);
    const sides = new Set(peers.map((w) => (w.deserializeAttachment() || {}).side));
    if (sides.has('caller') && sides.has('callee'))
      for (const ws of peers) { try { ws.send(JSON.stringify({ type: 'peer' })); } catch (e) {} }
    return new Response(null, { status: 101, webSocket: pair[0] });
  }
  webSocketMessage(ws, message) {
    const att = ws.deserializeAttachment() || {};
    if (att.kind === 'push') {
      let j = null;
      try { j = JSON.parse(message); } catch (e) {}
      if (j && (j.type === 'lb-view' || j.type === 'lb-sub')) {
        const { adm, deadly, test } = this.lbAuth(att, j);
        if (!adm && !deadly) {
          if (att.viewing) {
            att.viewing = false;
            try { ws.serializeAttachment(att); } catch (e) {}
            this.broadcastViewers();
          }
          return;
        }
        att.admin = adm; att.deadly = deadly; att.test = test;
        if (j.type === 'lb-view') {
          att.viewing = !!j.on;
          att.viewerKey = String(j.key || '').slice(0, 80) || att.viewerKey || '';
        }
        try { ws.serializeAttachment(att); } catch (e) {}
        if (j.type === 'lb-sub') {
          try { ws.send(JSON.stringify({ type: 'lb-viewers', viewers: this.lbViewerCount() })); } catch (e) {}
        } else this.broadcastViewers();
        return;
      }
      if (typeof message === 'string' && message.includes('ping'))
        try { ws.send(JSON.stringify({ type: 'pong' })); } catch (e) {}
      return;
    }
    if (att.kind !== 'audio') return;
    if (typeof message === 'string') return; // client ping text, jawab nahi chahiye
    if (message.byteLength > 65536) return;
    for (const peer of this.ctx.getWebSockets('audio:' + att.callId)) {
      const pa = peer.deserializeAttachment() || {};
      if (pa.side && pa.side !== att.side) { try { peer.send(message); } catch (e) {} }
    }
  }
  webSocketClose(ws) {
    const att = ws.deserializeAttachment() || {};
    if (att.kind === 'push') {
      // dekhne wala gaya — count turant ghate, admin ko push se naya number
      if (att.viewing) {
        att.viewing = false;
        try { ws.serializeAttachment(att); } catch (e) {}
        this.broadcastViewers(ws);
      }
      return;
    }
    if (att.kind !== 'audio') return;
    for (const peer of this.ctx.getWebSockets('audio:' + att.callId)) {
      const pa = peer.deserializeAttachment() || {};
      if (pa.side && pa.side !== att.side)
        try { peer.send(JSON.stringify({ type: 'peer-left' })); } catch (e) {}
    }
  }
  webSocketError(ws) { this.webSocketClose(ws); }
  async matchPushEvents() {
    // Match schedule/start/end + Room unlock: server har minute check karta
    // hai, app band ho tab bhi push jata hai. Test/silent match par kabhi
    // nahi. Ek event ek hi baar (settings me state yaad rehta hai).
    const db = this.core.db;
    const getSet = (k, d) => { const r = db.prepare('SELECT v FROM settings WHERE k=?').get(k); return r ? r.v : d; };
    const setSet = (k, v) => db.prepare(
      'INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, String(v));
    let state = {};
    try { state = JSON.parse(getSet('push_match_ev', '{}')) || {}; } catch (e) {}
    const first = !Object.keys(state).length;
    const nowMs = Date.now();
    const fmtCd = (ms) => {
      if (ms < 0) ms = 0;
      const s = Math.floor(ms / 1000), h = Math.floor(s / 3600),
        m = Math.floor((s % 3600) / 60), x = s % 60;
      const p = (n) => (n < 10 ? '0' : '') + n;
      return p(h) + ':' + p(m) + ':' + p(x);
    };
    let changed = false;
    const matches = db.prepare('SELECT * FROM matches').all();
    for (const m of matches) {
      let o = {}; try { o = JSON.parse(m.opts || '{}'); } catch (e) {}
      if (o.silent || o.test || /\bTEST\b/i.test(String(m.name || ''))) continue;
      const start = m.match_time ? new Date(m.match_time).getTime() : 0;
      const end = start ? ((o.endTime && new Date(o.endTime).getTime() > start)
        ? new Date(o.endTime).getTime() : start + 90 * 60000) : 0;
      const st = !start ? 'notset' : nowMs < start ? 'upcoming'
        : nowMs < end ? 'live' : 'finished';
      const prev = state[m.id] || {};
      if (!first && prev.st && prev.st !== st) {
        if (st === 'upcoming')
          await sendFcm(this.env, db, { all: true },
            '🗓️ FREE MATCH Scheduled — ' + m.name,
            'Slot booking is OPEN! Match starts in ' + fmtCd(start - nowMs));
        else if (st === 'live')
          await sendFcm(this.env, db, { all: true },
            '🔴 Match Started — ' + m.name,
            'The match is LIVE now! Ends in ' + fmtCd(end - nowMs)
            + '. Booked players, join your slot now.');
        else if (st === 'finished')
          await sendFcm(this.env, db, { all: true },
            '🏁 Match Ended — ' + m.name,
            'The match is over. Check Rankings for the result.');
      }
      // SLOT OPEN (Abdullah 2026-12-17): booking timer khulte hi phone par
      // notification vibrate ke saath, band hone ka countdown chalta hua
      // (v1.14+; purane par time likha aayega). Test match upar hi skip hai.
      const bookOpenAt = o.bookingOpenAt ? new Date(o.bookingOpenAt).getTime() : 0;
      const bookCloseAt = o.bookingCloseAt ? new Date(o.bookingCloseAt).getTime() : start;
      const bookOn = !!(start && o.bookingEnabled !== false && bookOpenAt
        && nowMs >= bookOpenAt && nowMs < bookCloseAt);
      if (!first && bookOn && !prev.book)
        await sendFcm(this.env, db, { all: true },
          '🎟️ Slots OPEN — ' + m.name,
          'Slot booking is open, Warrior! '
          + fmtCd(bookCloseAt - nowMs) + ' left before booking closes — book your slot now!',
          { countdownTo: bookCloseAt, tag: 'slot-' + m.id });
      // Room unlock: password timer khatam, sirf booked captain ko
      const unlockAt = start ? (o.passwordAt ? new Date(o.passwordAt).getTime() : start - 10 * 60000) : 0;
      const unlocked = !!(start && nowMs >= unlockAt && nowMs < end);
      if (!first && unlocked && !prev.unlock && (m.room_id || m.room_pass || m.room_qr)) {
        const booked = db.prepare(
          'SELECT captain_id,slot FROM bookings WHERE match_id=?').all(m.id);
        for (const bk of booked) {
          await sendFcm(this.env, db, { accountIds: [bk.captain_id] },
            '🔓 Room ID Unlocked — ' + m.name,
            'Your Slot ' + bk.slot + ' Room ID / Password / QR is open now. '
            + 'Match starts in ' + fmtCd(start - nowMs) + '. Join on time!', { countdownTo: start, tag: 'room-' + m.id });
        }
      }
      if (prev.st !== st || prev.unlock !== unlocked || prev.book !== bookOn) {
        state[m.id] = { st, unlock: unlocked, book: bookOn }; changed = true;
      }
    }
    if (changed || first) setSet('push_match_ev', JSON.stringify(state));
  }
  async alarm() {
    // har minute: Turso journal flush (hibernation me setInterval nahi chalta)
    try { await this.init(); await this.core.flushJournal(); } catch (e) {}
    try { await this.matchPushEvents(); } catch (e) {}
    try { if (globalThis.__pgaCleanup) globalThis.__pgaCleanup(); } catch (e) {}
    try { await this.ctx.storage.setAlarm(Date.now() + this.alarmDelay()); } catch (e) {}
  }
}

// ---------- CORS: public page pgaesports.web.app (Firebase) se aata hai ----------
// Sirf ye do origin browser me API padh sakte hain. Same-origin (pages.dev/
// local) ko CORS header ki zaroorat nahi, wo pehle jaisa chalta rahega.
// Token Bearer header me jata hai, cookie nahi — isliye credentials allow nahi.
const CORS_ORIGINS = new Set([
  'https://pgaesports.web.app',
  'https://pgaesports.firebaseapp.com',
]);
function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, If-None-Match',
    'Access-Control-Expose-Headers': 'ETag',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}

// ---------- ISOLATE FALLBACK (DO quota khatam ho to bhi server zinda) ----------
// DO duration/rows quota khatam hone par HTTP API Worker isolate me chalta hai:
// memory DB Turso se restore, write Turso journal permanent. Push socket tab
// band rehta hai, client poll fallback se data le leta hai. 60s se purana
// isolate core fresh restore hota hai taaki dusre isolate ka data dikhe.
let isoCore = null, isoAt = 0, isoInit = null;
async function makeIsolateCore(env) {
  const e2 = {};
  for (const k of ['TURSO_DATABASE_URL','TURSO_AUTH_TOKEN','DATABASE_URL','DATABASE_AUTH_TOKEN',
    'PGA_BREVO_API_KEY','BREVO_API_KEY','PGA_RESEND_API_KEY','RESEND_API_KEY',
    'PGA_OTP_FROM','OTP_FROM','PGA_TURN_URLS','PGA_TURN_USERNAME','PGA_TURN_CREDENTIAL',
    'PGA_OWNER_PASSWORD']) if (env[k]) e2[k] = env[k];
  const SQL = await initSqlJs({
    instantiateWasm: (imports, cb) => {
      WebAssembly.instantiate(sqlWasmModule, imports).then((i) => cb(i)).catch(() => {});
      return {};
    },
  });
  const raw = new SQL.Database();
  const bind = (a) => a.map((v) => v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : typeof v === 'bigint' ? Number(v) : v);
  class DatabaseSync {
    constructor() {}
    exec(q) { raw.exec(String(q)); }
    prepare(q) {
      return {
        get: (...args) => { const st = raw.prepare(q); try { st.bind(bind(args)); return st.step() ? st.getAsObject() : undefined; } finally { st.free(); } },
        all: (...args) => { const st = raw.prepare(q); const rows = []; try { st.bind(bind(args)); while (st.step()) rows.push(st.getAsObject()); } finally { st.free(); } return rows; },
        run: (...args) => { const st = raw.prepare(q); try { st.bind(bind(args)); st.step(); } finally { st.free(); }
          let lastId = 0; try { lastId = raw.exec('SELECT last_insert_rowid() AS id')[0].values[0][0]; } catch (e) {}
          return { changes: raw.getRowsModified(), lastInsertRowid: lastId }; },
      };
    }
  }
  e2.PGA_FAST_INIT = '1';
  globalThis.__pgaDbMode = 'isolate-sqljs-fallback';
  globalThis.__pgaOnWrite = () => {};
  const core = createPgaServer({ http: makeHttpShim(), fs: fsShim, path: pathShim, crypto: nodeCrypto, zlib: nodeZlib, DatabaseSync, env: e2 });
  globalThis.__pgaPush = (targets, title, body) => { sendFcm(env, core.db, targets, title, body).catch(() => {}); };
  globalThis.__pgaPushStatus = () => ({ configured: !!fcmServiceAccount(env), last: fcmLast });
  await core.initPromise;
  return core;
}
let isoQueue = Promise.resolve(), isoRefreshAt = 0; const isoTableAt = {}; let isoStampSeen = null;
/* LIVE SYNC JAD: pehle ek hi ghadi thi — har 1 second wala session-check
   use reset kar deta tha, isliye matches/bookings/notifications ki copy
   kabhi taaza hi nahi hoti thi. Ab har table ki apni ghadi hai. */
async function isolateFetchInner(request, env, ctx) {
  if (!isoCore) {
    if (!isoInit) isoInit = makeIsolateCore(env).then((c) => { isoCore = c; isoAt = Date.now(); isoRefreshAt = Date.now(); isoInit = null; return c; })
      .catch((e) => { isoInit = null; throw e; });
    const c0 = await isoInit;
    try {
      const r = c0.db.prepare("SELECT v FROM settings WHERE k='data_stamp'").get();
      if (r && r.v && !isoStampSeen) isoStampSeen = r.v;
    } catch (e) {}
  }
  const url = new URL(request.url);
  const pth = url.pathname;
  /* BACKUP MODE FRESH FIX (2026-12-17): pehle isolate 60s purani copy par
     chalta tha aur har POST us ghadi ko reset kar deta tha — busy isolate
     hamesha purana data dikhata tha (leaderboard me naam gayab, call
     dusre isolate par nahi mila). Ab core zinda rehta hai lekin request
     se pehle Turso se taaza tables aate hain: call hamesha, baki thodi
     der ke hisab se. Request ek-ek karke (mutex) taaki refresh beech me
     data na badle. */
  try {
    let tables = null, maxAge = 500;
    if (pth === '/api/session-check' || pth === '/api/login') { tables = ['sessions','accounts']; maxAge = 500; }
    else if (pth === '/api/live-broadcast' || pth === '/api/admin/live-broadcast') { tables = ['settings','sessions','accounts','admins','admin_sessions','matches','bookings']; maxAge = 250; }
    else if (pth === '/api/call/audio-chunk') { tables = ['settings','accounts','sessions','admins','admin_sessions']; maxAge = 0; } /* BACKUP AWAAZ: chunk dusre isolate se turant dikhe, warna awaaz atke */
    else if (pth.startsWith('/api/call/') || pth.startsWith('/api/live-mic/')) { tables = ['settings','accounts','sessions','admins','admin_sessions','call_history','notifications','tickets']; maxAge = 700; }
    else if (request.method === 'POST' && !pth.startsWith('/api/analytics')) {
      // POST par pura database taaza karna hi 5-10 second ki jad tha.
      // Sirf wahi table jo is kaam ko chahiye.
      if (pth.includes('/matches') || pth === '/api/admin/room' || pth === '/api/book' || pth === '/api/cancel-booking')
        tables = ['matches','bookings','settings','admin_sessions','sessions','accounts','notifications','records'];
      else if (pth.includes('broadcast') || pth.includes('message') || pth.includes('support') || pth.includes('chat'))
        tables = ['notifications','tickets','accounts','settings','admin_sessions','sessions','push_tokens'];
      else if (pth.includes('live-broadcast')) tables = ['settings','admin_sessions','sessions','matches','bookings','accounts'];
      else tables = null;
      maxAge = 800; }
    else if (pth.startsWith('/api/admin/')) { tables = ['accounts','admins','admin_sessions','matches','bookings','notifications','tickets','proofs','settings','call_history','match_records','records','clips','reset_requests']; maxAge = 500; }
    else { tables = ['accounts','matches','bookings','settings','sessions','notifications','tickets','match_records']; maxAge = 500; }
    const ALL = ['match_records','call_history','accounts','admins','matches','settings','sessions','admin_sessions','bookings','tickets','records','reset_requests','clips','notifications','proofs','otp_codes','analytics_daily','analytics_seen','push_tokens'];
    let want = (tables || ALL).filter((t) => Date.now() - (isoTableAt[t] || 0) > maxAge);
    if (want.length && isoCore.refreshFromTurso) {
      // STAMP GATE: dusre isolate ne kuch badla hi nahi to bhaari refresh
      // bilkul nahi — sirf EK stamp row padho. Yahi backup mode ko tez
      // karega, warna har request pura data kheechti thi.
      let stamp = null;
      try { stamp = await readStamp(env, url); } catch (e) {}
      if (stamp && isoStampSeen === stamp) {
        const n = Date.now(); want.forEach((t) => { isoTableAt[t] = n; });
      } else {
        await isoCore.refreshFromTurso(want).catch(() => {});
        const n = Date.now(); want.forEach((t) => { isoTableAt[t] = n; }); isoRefreshAt = n;
        if (stamp) isoStampSeen = stamp;
      }
    }
  } catch (e) {}
  const bodyBuf = request.method === 'POST' ? Buffer.from(await request.arrayBuffer()) : null;
  const req = adaptRequest(request, bodyBuf);
  const { res, done } = adaptResponse();
  const p = isoCore.handler(req, res);
  req._emit();
  await p;
  const out = await done;
  if (request.method === 'POST') { try { await isoCore.flushJournal(); } catch (e) {}
    // apna likha stamp yaad rakho taaki agla request khud ko taaza na kare
    try { const st = globalThis.__pgaDataStamp;
      if (st) { isoStampSeen = st; __stampCache = { v: st, at: Date.now() }; } } catch (e) {} }
  const headers = new Headers(out.headers);
  headers.set('X-PGA-Mode', 'isolate-fallback');
  return new Response(out.body, { status: out.status, headers });
}
/* SPEED TARADEEB (Abdullah 2026-12-18): main cheezein pehle, baaki peeche.
   Chat/typing/message, booking, slot, Room ID, admin match setting,
   live broadcast border/kill = FAST lane. Analytics/profile bhaari/
   ad board/purani list = slow lane, main ke peeche khadi rahegi. */
const PGA_FAST = /(\/api\/(book|cancel-booking|matches|support|admin\/(matches|room|message|live-broadcast|broadcast)|live-broadcast|call\/|live-mic\/|notifications|chats|typing))/;
let isoBusy = false; const isoFastQ = [], isoSlowQ = [];
function isoPump() {
  if (isoBusy) return;
  const job = isoFastQ.shift() || isoSlowQ.shift();
  if (!job) return;
  isoBusy = true;
  job.run().then(job.res, job.rej).finally(() => { isoBusy = false; isoPump(); });
}
function isolateFetch(request, env, ctx) {
  const pth = new URL(request.url).pathname;
  /* Abdullah 2026-12-18: client ke SAB function 1 second — home, live,
     upcoming, leaderboard, board, slot, typing, chat, ID/password,
     admin se jo aaye sab ek speed. Sirf analytics/ad-board/profile
     bhaari peeche. */
  const slow = /^\/api\/(analytics|ads|ad-board|admin\/analytics|admin\/ads)/.test(pth)
    || pth.includes('proof') || pth.includes('clips');
  const fast = !slow;
  return new Promise((res, rej) => {
    (fast ? isoFastQ : isoSlowQ).push({ run: () => isolateFetchInner(request, env, ctx), res, rej });
    isoPump();
  });
}
/* BACKUP TAIYAAR RAKHO (Abdullah 2026-12-18): 1 lakh request khatam ho
   to khula page 1 second ke andar backup par jaye, error dikhe bina.
   Backup isolate thanda ho to pehla jawab Turso restore me atak sakta
   hai, isliye peeche-peeche garam rakho (jawab roke bina, 5 min me ek
   baar per isolate) + har 2 min cron. Garam hote hi restored stamp
   yaad rakho taaki purana data taaza samajh kar na dikhe. */
let isoWarmAt = 0;
function warmIsolate(env, ctx) {
  if (isoCore || isoInit) return Promise.resolve();
  if (Date.now() - isoWarmAt < 300000) return Promise.resolve();
  isoWarmAt = Date.now();
  const p = (async () => {
    try {
      isoInit = makeIsolateCore(env).then((c) => { isoCore = c; isoAt = Date.now(); isoInit = null; return c; })
        .catch((e) => { isoInit = null; throw e; });
      const c = await isoInit;
      try {
        const r = c.db.prepare("SELECT v FROM settings WHERE k='data_stamp'").get();
        if (r && r.v) isoStampSeen = r.v;
      } catch (e) {}
    } catch (e) {}
  })();
  if (ctx && ctx.waitUntil) ctx.waitUntil(p);
  return p;
}

/* TEESRA RASTA — sirf padhne wala cache: asal server aur backup dono
   atkein to aakhiri sahi jawab dikhta rahe, khaali page kabhi nahi.
   Sirf bina-login wale GET (public-state/matches/app-version), koi
   Room ID/password isme nahi jata kyunki bina token ke wo milta hi nahi. */
const pgaReadCache = {};
const PGA_CACHE_PATHS = ['/api/public-state', '/api/matches', '/api/app-version'];
async function pgaCacheSave(request, res) {
  try {
    const pth = new URL(request.url).pathname;
    if (request.method !== 'GET' || !PGA_CACHE_PATHS.includes(pth)) return;
    if (request.headers.get('Authorization')) return;
    if (res.status !== 200) return;
    pgaReadCache[pth] = { body: await res.clone().text(), at: Date.now() };
  } catch (e) {}
}
function pgaCacheServe(request) {
  const pth = new URL(request.url).pathname;
  const c = pgaReadCache[pth];
  if (!c || request.method !== 'GET' || request.headers.get('Authorization')) return null;
  return new Response(c.body, { status: 200, headers: {
    'Content-Type': 'application/json', 'X-PGA-Mode': 'read-cache',
    'X-PGA-Cache-Age': String(Math.round((Date.now() - c.at) / 1000)) } });
}

/* LIVE SYNC LONG-POLL: socket band ho (backup mode) to client ek request
   20 second tak khuli rakhta hai; worker Turso ki sirf EK stamp row har
   ~400ms dekhta hai (ek isolate ke sab client wahi cache baantte hain).
   Admin OK dabate hi stamp badlega aur request turant jawab degi.
   Quota: badlaav na ho to 1 request/20s = 180/gante per khula page,
   100k/din me ~500 page-gante. Har second poll 3600/gante leta. */
let __stampCache = { v: null, at: 0 }, __stampBusy = null;
async function readStamp(env, url) {
  if (Date.now() - __stampCache.at < 120 && __stampCache.v !== null) return __stampCache.v;
  if (__stampBusy) return __stampBusy;
  __stampBusy = (async () => {
    let v = __stampCache.v || '';
    try {
      const tu = (env.TURSO_DATABASE_URL || (/^libsql:/.test(env.DATABASE_URL || '') ? env.DATABASE_URL : ''))
        .replace(/^libsql:\/\//, 'https://').replace(/\/$/, '');
      const tt = env.TURSO_AUTH_TOKEN || env.DATABASE_AUTH_TOKEN || '';
      if (tu && tt) {
        const r = await fetch(tu + '/v2/pipeline', { method: 'POST',
          headers: { Authorization: 'Bearer ' + tt, 'Content-Type': 'application/json' },
          body: JSON.stringify({ requests: [
            { type: 'execute', stmt: { sql: "SELECT v FROM settings WHERE k='data_stamp'", args: [] } },
            { type: 'close' }] }) });
        const j = await r.json();
        const rows = j && j.results && j.results[0] && j.results[0].response
          && j.results[0].response.result && j.results[0].response.result.rows;
        if (rows && rows[0] && rows[0][0]) v = String(rows[0][0].value || '');
      } else {
        const id = env.PGA_SERVER.idFromName('pga-esports-main-v2');
        const r = await env.PGA_SERVER.get(id).fetch(new Request(new URL('/api/changes-stamp', url)));
        const j = await r.json(); if (j && typeof j.stamp === 'string') v = j.stamp;
      }
    } catch (e) {}
    __stampCache = { v, at: Date.now() }; __stampBusy = null; return v;
  })();
  return __stampBusy;
}
async function changesLongPoll(request, env, url) {
  const since = url.searchParams.get('since') || '';
  let v = await readStamp(env, url);
  if (since && v === since) {
    const end = Date.now() + 45000;
    while (Date.now() < end) {
      await new Promise((r) => setTimeout(r, 200));
      v = await readStamp(env, url);
      if (v !== since) break;
    }
  }
  return new Response(JSON.stringify({ stamp: v, changed: !!since && v !== since }),
    { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-PGA-Mode': 'backup' } });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/api/health') {
      try {
        const id = env.PGA_SERVER.idFromName('pga-esports-main-v2');
        const r = await env.PGA_SERVER.get(id).fetch(new Request(new URL('/api/diag', url)));
        const body = await r.text();
        let diag; try { diag = JSON.parse(body); } catch (e) { diag = body.slice(0,300); }
        return new Response(JSON.stringify({ ok: r.ok, status: r.status, at: new Date().toISOString(), diag }),
          { status: r.ok ? 200 : 500, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: String((e && e.stack) || e).slice(0,600) }),
          { status: 500, headers: { 'Content-Type': 'application/json' } });
      }
    }
    if (url.pathname === '/api/changes') {
      // pehle main DO wala turant long-poll; main band/quota khatam ho
      // to bina error dikhaye Turso stamp wala backup long-poll
      warmIsolate(env, ctx);
      try {
        const id = env.PGA_SERVER.idFromName('pga-esports-main-v2');
        const r = await env.PGA_SERVER.get(id).fetch(request.clone());
        if (r.ok) return r;
      } catch (e) {}
      return changesLongPoll(request, env, url);
    }
    if (url.pathname.startsWith('/api/')) {
      const origin = request.headers.get('Origin') || '';
      const allowed = CORS_ORIGINS.has(origin);
      const sameOrigin = origin === url.origin;
      // OPTIONS preflight: sirf allowed origin ko haan, baaki ko saaf na
      if (request.method === 'OPTIONS') {
        if (allowed) return new Response(null, { status: 204, headers: corsHeaders(origin) });
        return new Response('origin not allowed', { status: 403, headers: { Vary: 'Origin' } });
      }
      // WebSocket par CORS nahi hota, isliye Origin khud check karo:
      // allowed Firebase origin, same-origin, ya bina Origin (native/test) chalega
      if (request.headers.get('Upgrade') === 'websocket' && origin && !allowed && !sameOrigin)
        return new Response('origin not allowed', { status: 403 });
      const id = env.PGA_SERVER.idFromName('pga-esports-main-v2');
      warmIsolate(env, ctx); /* backup peeche garam, jawab nahi rukta */
      let res;
      try {
        res = await env.PGA_SERVER.get(id).fetch(request.clone());
        // Abdullah 2026-12-18: main raste se error/quota jawab aaye to
        // page par error KABHI na dikhe — usi pal backup isolate par
        // wahi kaam chalao (padhna aur admin ka likhna dono, session
        // Turso me hai isliye login waisa ka waisa rehta hai).
        if (res.status >= 500 && request.headers.get('Upgrade') !== 'websocket')
          throw new Error('DO ' + res.status + ': ' + (await res.clone().text()).slice(0, 200));
      } catch (e) {
        if (request.headers.get('Upgrade') === 'websocket')
          return new Response(JSON.stringify({ error: 'Server error', detail: String((e && e.stack) || e).slice(0,600) }), { status: 500, headers: { 'Content-Type': 'application/json' } });
        try { res = await isolateFetch(request, env, ctx); }
        catch (e2) {
          const cached = pgaCacheServe(request); /* teesra rasta */
          if (cached) return cached;
          return new Response(JSON.stringify({ error: 'Server error', detail: String((e2 && e2.stack) || e2).slice(0,600), doError: String((e && e.message) || e).slice(0,200) }), { status: 500, headers: { 'Content-Type': 'application/json' } }); }
      }
      // 101 WebSocket upgrade ko haath mat lagao (CORS header wahan chahiye bhi nahi)
      pgaCacheSave(request, res);
      if (!allowed || res.status === 101) return res;
      const headers = new Headers(res.headers);
      for (const [k, v] of Object.entries(corsHeaders(origin))) headers.set(k, v);
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers, webSocket: res.webSocket });
    }
    // static: Workers Static Assets (unlimited bandwidth free)
    return env.ASSETS.fetch(request);
  },
  // har 2 min: backup isolate garam rakho taaki quota khatam hote hi
  // khula page bina error 1 second ke andar backup par chala jaye
  async scheduled(event, env, ctx) {
    ctx.waitUntil(warmIsolate(env, ctx));
  },
};

/* quota fix deploy trigger 2026-12-17 */
