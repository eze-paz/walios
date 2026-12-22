// The binaries of a release (release.mjs): Linux and its start image, from Dropbox by release/files.json ({ name: { sha256, size, dropbox } },
// each one gzipped there; sha256 and size are of the unpacked file). A file is checked once, when it is downloaded, and kept unpacked in
// Cache Storage, so a later start needs no network for it and the browser can keep its compiled code.
const CACHE = 'penguin-release-v1'; let list = null;
const hex = (b) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
async function files() {
  const r = await fetch(new URL('./files.json', import.meta.url), { cache: 'no-cache' }); if (!r.ok) throw new Error('Penguin: files.json: HTTP ' + r.status); return r.json();
}
async function download(name, f) {
  let last; for (let i = 0; i < 3; i++) { if (i) await new Promise((r) => setTimeout(r, 1000 * i));
    try { const r = await fetch(new URL(f.dropbox, import.meta.url)); if (!r.ok) throw new Error('HTTP ' + r.status);
      let b = await r.arrayBuffer(); const h = new Uint8Array(b, 0, 2);
      if (h[0] === 0x1f && h[1] === 0x8b) b = await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
      const got = hex(await crypto.subtle.digest('SHA-256', b)); if (got !== f.sha256) throw new Error('sha256 is ' + got.slice(0, 8) + ', not ' + f.sha256.slice(0, 8)); return b;
    } catch (e) { last = e; } }
  throw new Error('Penguin: could not download ' + name + ': ' + (last?.message || last));
}
// url: where the file is in a development folder; only its name counts. Gives a Response, as fetch() does.
export async function releaseFile(url) {
  const name = new URL(url).pathname.split('/').pop(); list ??= files(); let f;
  try { f = (await list)[name]; } catch (e) { list = null; throw e; } if (!f) throw new Error('Penguin: ' + name + ' is not in files.json');
  const key = 'https://penguin.invalid/release/' + name + '/' + f.sha256; let c = null;
  try { c = await caches.open(CACHE); const hit = await c.match(key); if (hit) return hit; } catch { c = null; }
  const b = await download(name, f), type = name.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream', make = () => new Response(b, { headers: { 'Content-Type': type } });
  if (c) try { await c.put(key, make()); for (const k of await c.keys()) if (k.url !== key && k.url.startsWith('https://penguin.invalid/release/' + name + '/')) await c.delete(k); const hit = await c.match(key); if (hit) return hit; } catch {}   // an older kernel is dropped
  return make();
}
