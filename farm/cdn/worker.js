// The Cloudflare mirror of walios packages (settings.json "mirrors"): GitHub Release assets of
// this repo, served with the headers a browser needs.
//
//   GET /<tag>/<file>  ->  https://github.com/<REPO>/releases/download/<tag>/<file>
//
// GitHub's download redirects to release-assets.githubusercontent.com, which sends no
// Access-Control-Allow-Origin and answers preflights 405, so no page can fetch() a
// release asset. This Worker follows the redirect server-side (CORS does not apply
// there) and re-serves the bytes with ACAO *, CORP cross-origin (cross-origin isolated
// pages need one of the two) and an immutable cache: a tag is a frozen snapshot, so a
// new build is a new tag, never a changed file. Cached per colo with the Cache API; the
// signed redirect URL changes every request, so fetch()'s own cache would never hit.
// See README.md.

const TYPES = { wasm: 'application/wasm', gz: 'application/gzip', json: 'application/json', txt: 'text/plain; charset=utf-8', pem: 'text/plain; charset=utf-8' };
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Cross-Origin-Resource-Policy': 'cross-origin',
  'Timing-Allow-Origin': '*',
};
const NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,199}$/;

export default {
  async fetch(req, env, ctx) {
    const REPO = (env && env.REPO) || 'eze-paz/walios';   // wrangler.toml sets it; a dashboard paste may not
    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: { ...CORS, 'Access-Control-Allow-Methods': 'GET, HEAD', 'Access-Control-Allow-Headers': '*', 'Access-Control-Max-Age': '86400' } });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('method not allowed\n', { status: 405, headers: CORS });
    const url = new URL(req.url);
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts.length === 0) return new Response(`walios package CDN: /<tag>/<file> from https://github.com/${REPO}/releases\n`, { headers: { ...CORS, 'Content-Type': 'text/plain; charset=utf-8' } });
    if (parts.length !== 2 || !NAME.test(parts[0]) || !NAME.test(parts[1])) return new Response('not found\n', { status: 404, headers: CORS });
    const [tag, file] = parts;

    const key = new Request(`${url.origin}/${tag}/${file}`);   // no query, no Range: one entry per asset
    // The cache is an optimisation: if it errors, serve from GitHub rather than fail.
    let res = null;
    try { res = await caches.default.match(key); } catch (_) {}
    if (!res) {
      const up = await fetch(`https://github.com/${REPO}/releases/download/${tag}/${file}`, { redirect: 'follow' });
      if (!up.ok) return new Response(`upstream ${up.status}\n`, { status: up.status === 404 ? 404 : 502, headers: { ...CORS, 'Cache-Control': 'no-store' } });
      const ext = file.slice(file.lastIndexOf('.') + 1).toLowerCase();
      const h = { ...CORS, 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': 'public, max-age=31536000, immutable' };
      const len = up.headers.get('Content-Length');
      if (len) h['Content-Length'] = len;
      res = new Response(up.body, { status: 200, headers: h });
      ctx.waitUntil(caches.default.put(key, res.clone()).catch(() => {}));
    }
    return req.method === 'HEAD' ? new Response(null, { status: res.status, headers: res.headers }) : res;
  },
};
