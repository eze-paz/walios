// build/farm/cdn/releases.mjs -- the releases of this repo. There are two kinds, and nothing else
// makes a release:
//  - packages-1, packages-2, ...: stable. What Walios installs (package-index.json), each file named
//    by its content, <sha256[0:8]>-<name>, so it is never overwritten and a published link never
//    changes; and what the toolchain is made of, <build>.<file>.
//  - prototypes: what a workflow builds (put.mjs, publish-run.mjs), <build>.<file>. A package gets
//    from there into the stable ones when package-index.json lists it (dropbox-mirror.mjs, publish.mjs).
// get.sh fetches a <build>'s <file> from either. GitHub allows 1000 assets in a release: the next
// one (packages-3, prototypes-2) is started when the last is full. Nothing is ever deleted by a script.
export const REPO = process.env.GITHUB_REPOSITORY || 'eze-paz/walios';
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
const FULL = 950;   // 50 short of the limit: two runs may upload at once
const nth = (kind, n) => kind === 'prototypes' && n === 1 ? kind : `${kind}-${n}`;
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
  // Reads the releases of a kind ('packages', 'prototypes') as they are; idx, assetOf: and the
  // places package-index.json already gives its files there.
  async open(kind, idx, assetOf) {
    for (let n = 1; ; n++) { const r = await this.get(nth(kind, n)); if (!r) break; for (const a of r.assets.keys()) this._names(nth(kind, n)).add(a); }
    for (const f of Object.values((idx && idx.files) || {})) { const a = assetOf(f.cloudflare); if (a && a.release.startsWith(kind)) this._names(a.release).add(a.asset); }
    return this;
  }
  find(name, kind) { for (let n = 1; this.names.has(nth(kind, n)); n++) if (this.names.get(nth(kind, n)).has(name)) return nth(kind, n); return null; }
  // The release for asset <name>: where it already is, else the first with room.
  place(name, kind) {
    const at = this.find(name, kind); if (at) return at;
    for (let n = 1; ; n++) { const s = this._names(nth(kind, n)); if (s.size < FULL) { s.add(name); return nth(kind, n); } }
  }
  async has(tag, name) { const r = await this.get(tag), a = r && r.assets.get(name); return !!(a && a.state === 'uploaded'); }
  async make(tag) {
    const r = await gh('POST', `/repos/${REPO}/releases`, JSON.stringify({ tag_name: tag, target_commitish: 'main', ...(tag.startsWith('prototypes')
      ? { name: 'Prototypes', prerelease: true, body: 'Builds that Walios does not install (yet): the farm, Blink, Wine, Go, the runtimes, test files. A file is named <build>.<file>.' }
      : { name: tag.replace(/^packages-/, 'Walios packages '), body: 'Every package and binary Walios installs, and what its toolchain is made of. Files never change; package-index.json lists them. Permanent: do not delete.' }) }));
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
