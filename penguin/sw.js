// the AnuraOS-style browser's service worker: every /px/<url> request is fetched over WISP
// (TCP through the relay, TLS done in wasm by @mercuryworkshop/epoxy-tls), and the HTML/CSS
// is rewritten client-side so the page's links stay in the proxy. The Node server does
// nothing for the browser but serve this file.
import init, { EpoxyClient, EpoxyClientOptions } from 'https://cdn.jsdelivr.net/npm/@mercuryworkshop/epoxy-tls@2.1.20-1/minimal/epoxy-bundled.js';

const WISP = new URL(self.location.href).searchParams.get('wisp') || 'wss://hurt-agata-liventcord-api-7072e9a6.koyeb.app/';

let clientp = null;
const client = () => clientp ||= (async () => {
  await init();
  const o = new EpoxyClientOptions();
  o.user_agent = navigator.userAgent;
  o.wisp_v2 = new URL(self.location.href).searchParams.get('v2') !== '0';
  o.udp_extension_required = true;
  o.redirect_limit = 20;
  return new EpoxyClient(WISP, o);
})();

self.addEventListener('install', (e) => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

const htmlUrl = (u, fin) => u.replace(/^https?:/i, '').replace(/^\/+/, '');
function rewrite(html, fin, what) {
  const org = new URL(fin).origin;
  const px = (u) => '/px/' + (u.startsWith('//') ? 'https:' + u : u.startsWith('/') ? org + u : u);
  if (what === 'css') {
    return html.replace(/url\(\s*(["']?)((?:https?:)?\/\/[^"')]+|\/(?!px\/)[^"')]+)\1\s*\)/gi,
      (m, q, u) => 'url(' + q + px(u) + q + ')');
  }
  html = html.replace(/<meta[^>]+http-equiv=["']?content-security-policy["']?[^>]*>/gi, '');
  html = html.replace(/(\s(?:href|src|action|poster|formaction)\s*=\s*)(["'])((?:https?:)?\/\/[^"']+|\/(?!px\/)[^"']*)\2/gi,
    (m, a, q, u) => a + q + px(u) + q);
  const base = '<base href="/px/' + fin + '">';
  return /<head[^>]*>/i.test(html) ? html.replace(/<head([^>]*)>/i, (m, a) => '<head' + a + '>' + base) : base + html;
}

async function proxy(url) {
  let target = url.href.slice(url.origin.length + 4); // after '/px/'
  if (!/^https?:/i.test(target)) target = 'https://' + target;
  const res = await (await client()).fetch(target, {});
  const ct = res.headers.get('content-type') || '';
  let body = await res.arrayBuffer();
  const fin = (res.url && /^https?:/.test(res.url)) ? res.url : target;
  if (ct.includes('text/html') || ct.includes('text/css')) {
    const t = new TextDecoder().decode(body);
    body = new TextEncoder().encode(rewrite(t, fin, ct.includes('text/css') ? 'css' : 'html'));
  }
  // forward only safe headers: the site's own COOP/CORP/COEP would make the frame cross-origin or get it blocked
  const h = new Headers();
  for (const [k, v] of res.headers.entries()) if (/^(content-type|cache-control|date|last-modified|etag|server)$/i.test(k)) h.set(k, v);
  if (!h.has('content-type')) h.set('content-type', ct || 'application/octet-stream');
  // the desktop page is COEP: require-corp, so every proxied document must carry it too or the frame is blocked
  h.set('cross-origin-embedder-policy', 'require-corp');
  h.set('cross-origin-opener-policy', 'same-origin');
  return new Response(body, { status: res.status, headers: h });
}

self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (u.pathname.startsWith('/px/')) e.respondWith(proxy(u).catch((err) => new Response('proxy error: ' + err.message, { status: 502, headers: { 'content-type': 'text/plain', 'cross-origin-embedder-policy': 'require-corp' } })));
});