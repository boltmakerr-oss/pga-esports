// PGA ESPORTS — Cloudflare Workers Free + ek Durable Object (SQLite-backed).
// Original v0.69 server.js ka pura logic server-core.js me waisa hi chalta hai;
// yahan sirf Node shims + WebSocket push/audio relay + static assets routing hai.
import { createPgaServer } from './server-core.js';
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

export class PgaServer {
  constructor(ctx, env) {
    this.ctx = ctx; this.env = env;
    this.core = null; this.ready = null;
    globalThis.__pgaOnWrite = () => this.broadcastChange();
    this.ctx.blockConcurrencyWhile(async () => { await this.init(); });
  }
  async init() {
    if (this.core) return;
    const env = {};
    for (const k of ['TURSO_DATABASE_URL','TURSO_AUTH_TOKEN','DATABASE_URL','DATABASE_AUTH_TOKEN',
      'PGA_BREVO_API_KEY','BREVO_API_KEY','PGA_RESEND_API_KEY','RESEND_API_KEY',
      'PGA_OTP_FROM','OTP_FROM','PGA_TURN_URLS','PGA_TURN_USERNAME','PGA_TURN_CREDENTIAL',
      'PGA_OWNER_PASSWORD']) if (this.env[k]) env[k] = this.env[k];
    this.core = createPgaServer({
      http: makeHttpShim(), fs: fsShim, path: pathShim,
      crypto: nodeCrypto, zlib: nodeZlib,
      DatabaseSync: makeDatabaseSync(this.ctx.storage.sql), env,
    });
    // Turso restore pura hone tak ruko — aadha data par request nahi chalega
    await this.core.initPromise;
    try { await this.ctx.storage.setAlarm(Date.now() + 60000); } catch (e) {}
  }
  broadcastChange() {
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
    await this.init();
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
      this.broadcastChange();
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
      // count sirf admin / Deadly / dekhne wale ko — dusro ko live ka data nahi
      if (att.admin || att.deadly || att.viewing) {
        try { ws.send(msg); } catch (e) {}
      }
    }
  }
  lbAuth(att, j) {
    // login ke baad purana socket bhi sahi pehchana jaye, isliye signal ke
    // saath aaya token yahin check hota hai (token kahin save nahi hota)
    let adm = !!att.admin, deadly = !!att.deadly;
    try {
      if (j.a) adm = !!this.core.adminAuth({ headers: { authorization: 'Bearer ' + j.a } });
    } catch (e) {}
    try {
      if (j.t && !adm) {
        const acc = this.core.auth({ headers: { authorization: 'Bearer ' + j.t } });
        deadly = !!(acc && (String(acc.uid) === '8777611118' || acc.pgaid === '#10001'));
      }
    } catch (e) {}
    return { adm, deadly };
  }
  pushSocket(request, url) {
    if (request.headers.get('Upgrade') !== 'websocket')
      return new Response('websocket chahiye', { status: 426 });
    const pair = new WebSocketPair();
    const { adm, deadly } = this.lbAuth({}, {
      t: url.searchParams.get('t') || '', a: url.searchParams.get('a') || '',
    });
    this.ctx.acceptWebSocket(pair[1], ['push']);
    pair[1].serializeAttachment({ kind: 'push', admin: adm, deadly, viewing: false, viewerKey: '' });
    if (adm || deadly) {
      try { pair[1].send(JSON.stringify({ type: 'lb-viewers', viewers: this.lbViewerCount() })); } catch (e) {}
    }
    return new Response(null, { status: 101, webSocket: pair[0] });
  }
  audioSocket(request, url) {
    if (request.headers.get('Upgrade') !== 'websocket')
      return new Response('websocket chahiye', { status: 426 });
    // Original v0.69 relay wala hi auth/side check
    const token = url.searchParams.get('token') || '';
    const callId = url.searchParams.get('callId') || '';
    const fake = { headers: { authorization: 'Bearer ' + token } };
    const adm = this.core.adminAuth(fake);
    const acc = adm ? null : this.core.auth(fake);
    const calls = globalThis.__pgaCalls || new Map();
    const c = calls.get(callId);
    if ((!adm && !acc) || !c || (c.state !== 'connected' && c.state !== 'ringing'))
      return new Response('call nahi mila', { status: 403 });
    const meKey = adm ? ('admin:' + adm.id) : ('uid:' + acc.uid);
    const side = c.callerKey === meKey ? 'caller'
      : ((c.calleeKey === meKey || (adm && !c.fromAdmin) || (acc && c.fromAdmin && c.toUid === acc.uid)) ? 'callee' : null);
    if (!side) return new Response('side nahi', { status: 403 });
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
        const { adm, deadly } = this.lbAuth(att, j);
        if (!adm && !deadly) {
          if (att.viewing) {
            att.viewing = false;
            try { ws.serializeAttachment(att); } catch (e) {}
            this.broadcastViewers();
          }
          return;
        }
        att.admin = adm; att.deadly = deadly;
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
  async alarm() {
    // har minute: Turso journal flush (hibernation me setInterval nahi chalta)
    try { await this.init(); await this.core.flushJournal(); } catch (e) {}
    try { await this.ctx.storage.setAlarm(Date.now() + 60000); } catch (e) {}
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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      const origin = request.headers.get('Origin') || '';
      const allowed = CORS_ORIGINS.has(origin);
      const sameOrigin = origin === url.origin;
      // OPTIONS preflight: sirf allowed origin ko haan, baaki ko saaf na
      if (request.method === 'OPTIONS') {
        if (allowed) return new Response(null, { status: 204, headers: corsHeaders(origin) });
        return new Response('origin allowed nahi', { status: 403, headers: { Vary: 'Origin' } });
      }
      // WebSocket par CORS nahi hota, isliye Origin khud check karo:
      // allowed Firebase origin, same-origin, ya bina Origin (native/test) chalega
      if (request.headers.get('Upgrade') === 'websocket' && origin && !allowed && !sameOrigin)
        return new Response('origin allowed nahi', { status: 403 });
      const id = env.PGA_SERVER.idFromName('pga-esports-main-v2');
      const res = await env.PGA_SERVER.get(id).fetch(request);
      // 101 WebSocket upgrade ko haath mat lagao (CORS header wahan chahiye bhi nahi)
      if (!allowed || res.status === 101) return res;
      const headers = new Headers(res.headers);
      for (const [k, v] of Object.entries(corsHeaders(origin))) headers.set(k, v);
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers, webSocket: res.webSocket });
    }
    // static: Workers Static Assets (unlimited bandwidth free)
    return env.ASSETS.fetch(request);
  },
};
