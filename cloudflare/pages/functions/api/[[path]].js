// PGA ESPORTS Pages Function: /api/* (chat/notification/call WebSocket samet)
// peeche wale Worker (pgaesports-api) ko proxy hota hai. Public link sirf
// pgaesports.pages.dev hai; Worker ka lamba link player ko nahi milta.
// Pages project ka root directory cloudflare/ hai, isliye functions/ yahin
// (cloudflare/functions/) rakha hai — pages/functions/ wala purana path
// root=cloudflare par deploy nahi hota tha, /api par index.html aa raha tha.
// Durable Object binding ki zaroorat nahi: proxy seedha Worker ko jata hai,
// wahi ek Durable Object pura server chalata hai.
const WORKER_ORIGIN = 'https://pgaesports-api.boltmakerr.workers.dev';

export async function onRequest(context) {
  const { request } = context;
  const url = new URL(request.url);
  const target = WORKER_ORIGIN + url.pathname + url.search;
  const headers = new Headers(request.headers);
  // Origin hatao: browser ke liye ye same-origin (pages.dev) hai, Worker ka
  // CORS/WebSocket Origin check sirf web.app cross-origin ke liye hai.
  headers.delete('origin');
  headers.delete('host');
  const init = { method: request.method, headers, redirect: 'manual' };
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    init.body = request.body;
    // Node/undici local test ke liye; Cloudflare par ignore hota hai
    init.duplex = 'half';
  }
  // WebSocket upgrade bhi isi fetch se jata hai, 101 jawab waisa hi wapas.
  return fetch(target, init);
}
