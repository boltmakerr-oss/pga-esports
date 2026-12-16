// PGA ESPORTS Pages Function: /api/* (chat/notification/call WebSocket samet)
// peeche wale Worker ke Durable Object ko jata hai. Public link sirf
// pgaesports.pages.dev hai; Worker ka lamba link player ko nahi milta.
export async function onRequest(context) {
  const { request, env } = context;
  const id = env.PGA_SERVER.idFromName('pga-esports-main-v2');
  const stub = env.PGA_SERVER.get(id);
  return stub.fetch(request);
}
