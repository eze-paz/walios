// A store for fs-remote.js over plain HTTP (the fake server is in fs-hook.mjs). It shows what a real one needs: about 25 lines.
const CODE = { 403: 'EACCES', 404: 'ENOENT', 409: 'EEXIST', 412: 'ENOTEMPTY', 507: 'ENOSPC' };
export default async function httpStore({ url }) {
  const ask = async (op, p, o = {}) => { let r; try { r = await fetch(url + op + '?p=' + encodeURIComponent(p) + (o.q || ''), o); } catch (e) { throw Object.assign(new Error('no connection: ' + e.message), { code: 'EIO', retry: e.name !== 'AbortError' }); }
    if (!r.ok) throw Object.assign(new Error(op + ' ' + p + ': HTTP ' + r.status), { code: CODE[r.status] || 'EIO', retry: r.status === 503 || r.status === 429 }); return r; };
  return {
    list: async (p) => (await ask('list', p)).json(), stat: async (p) => (await ask('stat', p)).json(),
    read: async (p, off, len, { signal }) => new Uint8Array(await (await ask('read', p, { signal, headers: { Range: `bytes=${off}-${off + len - 1}` } })).arrayBuffer()),
    write: async (p, blob, { signal }) => (await ask('write', p, { method: 'PUT', body: blob, signal })).json(),
    mkdir: (p) => ask('mkdir', p, { method: 'POST' }), remove: (p, { dir }) => ask('remove', p, { method: 'POST', q: dir ? '&dir=1' : '' }), rename: (a, b) => ask('rename', a, { method: 'POST', q: '&to=' + encodeURIComponent(b) }),
    watch: async (changed) => { for (let n = 0; ;) { try { const r = await (await ask('changes', '', { q: '&since=' + n })).json(); n = r.n; for (const p of r.paths) changed(p); } catch { await new Promise((r) => setTimeout(r, 1000)); } } },
    space: async () => ({ total: 1e9, free: 5e8 }),
  };
}
