// build/farm/cdn/releases.mjs -- the permanent releases of this repo that hold every package and
// binary: packages-1, packages-2, ... A file is an asset named by its content, <sha256[0:8]>-<name>,
// so it is never overwritten and a published link never changes. GitHub allows 1000 assets in a
// release: the next one is started when the last is full.
// A farm run's own files are there too, as <tag>.index.json, <tag>.overlays.tar.gz, <tag>.logs.tar.gz
// (build/farm/publish-run.mjs writes them, build/farm/run-file.sh fetches them).
export const REPO = process.env.GITHUB_REPOSITORY || 'eze-paz/walios';
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
const FULL = 950, isPermanent = (tag) => /^packages-\d+$/.test(tag);   // 50 short of the limit: two runs may upload at once
export const assetName = (name, sha) => sha.slice(0, 8) + '-' + name.replace(/\//g, '_');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One API call; null on 404. A spent rate limit (GITHUB_TOKEN: 1000 calls an hour) is waited out.
export async function gh(method, url, body, headers = {}) {
  for (let t = 1; ; t++) {
    let r = null, text = '';
    try {
      r = await fetch(url.startsWith('http') ? url : 'https://api.github.com' + url, { method, body, headers: {
        ...(TOKEN ? { Authorization: 'Bearer ' + TOKEN } : {}), Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...headers } });
      if (r.status === 404) return null;
      if (r.status === 204) return {};
      if (r.ok) return await r.json();
      text = (await r.text()).slice(0, 200);
    } catch (e) { text = e.message; }
    const limited = r && (r.status === 429 || (r.status === 403 && /rate limit|abuse/i.test(text)));
    if ((!limited && r && r.status < 500) || t >= (limited ? 40 : 5)) throw new Error(`${method} ${url}: ${r ? r.status : ''} ${text}`);
    const reset = limited && r.headers.get('x-ratelimit-remaining') === '0' ? +r.headers.get('x-ratelimit-reset') * 1000 - Date.now() + 5000 : 0;
    const ms = limited ? Math.max(reset, 60000) : 3000 * t;
    if (limited) console.log(`GitHub's rate limit: waiting ${Math.round(ms / 1000)} s`);
    await sleep(ms);
  }
}

// A release and its assets: { id, assets: Map name -> asset }, or null when there is none.
async function load(tag) {
  const rel = await gh('GET', `/repos/${REPO}/releases/tags/${tag}`); if (!rel) return null;
  const assets = new Map();
  for (let page = 1; ; page++) {
    const a = await gh('GET', `/repos/${REPO}/releases/${rel.id}/assets?per_page=100&page=${page}`);
    for (const x of a) assets.set(x.name, x);
    if (a.length < 100) return { id: rel.id, assets };
  }
}

export class Releases {
  constructor() { this.rels = new Map(); this.names = new Map(); this.making = new Map(); }
  get(tag) { if (!this.rels.has(tag)) this.rels.set(tag, load(tag)); return this.rels.get(tag); }
  _names(tag) { return this.names.get(tag) || this.names.set(tag, new Set()).get(tag); }
  // The permanent releases as they are, and the files package-index.json already gives a place there.
  async open(idx, assetOf) {
    for (let n = 1; ; n++) { const r = await this.get('packages-' + n); if (!r) break; for (const a of r.assets.keys()) this._names('packages-' + n).add(a); }
    for (const f of Object.values((idx && idx.files) || {})) { const a = assetOf(f.cloudflare); if (a && isPermanent(a.release)) this._names(a.release).add(a.asset); }
    return this;
  }
  // The permanent release for asset <name>: where it already is, else the first with room.
  place(name) {
    for (const [tag, s] of this.names) if (isPermanent(tag) && s.has(name)) return tag;
    for (let n = 1; ; n++) { const s = this._names('packages-' + n); if (s.size < FULL) { s.add(name); return 'packages-' + n; } }
  }
  async has(tag, name) { const r = await this.get(tag), a = r && r.assets.get(name); return !!(a && a.state === 'uploaded'); }
  async make(tag) {
    const r = await gh('POST', `/repos/${REPO}/releases`, JSON.stringify({ tag_name: tag, name: tag.replace(/^packages-/, 'Walios packages '), target_commitish: 'main',
      body: 'Every package and binary Walios installs, and what the build farm builds. Files are named by their content and never change; package-index.json lists them. Permanent: do not delete.' }));
    return { id: r.id, assets: new Map() };
  }
  // body: a Buffer or a Blob. An asset an earlier try left half uploaded is replaced; a whole one is
  // kept, unless replace (a run's e2e.json).
  async upload(tag, name, body, replace) {
    if (!replace && await this.has(tag, name)) return false;
    if (!(await this.get(tag))) { if (!this.making.has(tag)) this.making.set(tag, this.make(tag)); this.rels.set(tag, this.making.get(tag)); }
    for (let t = 1; ; t++) {
      const r = await this.get(tag), old = r.assets.get(name);
      if (old) { await gh('DELETE', `/repos/${REPO}/releases/assets/${old.id}`); r.assets.delete(name); }
      try {
        r.assets.set(name, await gh('POST', `https://uploads.github.com/repos/${REPO}/releases/${r.id}/assets?name=${encodeURIComponent(name)}`, body, { 'Content-Type': 'application/octet-stream' }) || (() => { throw new Error(`${tag}/${name}: the release is gone`); })());
        return true;
      } catch (e) {   // a try that failed on the way back may have left the asset there
        if (t > 3 || !/already_exists/.test(e.message)) throw e;
        this.rels.delete(tag); const a = (await this.get(tag)).assets.get(name);
        if (a && a.state === 'uploaded' && a.size === (body.size ?? body.length)) return true;
      }
    }
  }
}
export async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const it = items[i++]; await fn(it); } }));
}
