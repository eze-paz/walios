// A standalone app's ONLY cloud syncer: no workspace sync, other-package
// scans, or package-wide prefetch. One stat/hydrate per requested asset.
(function () {
  'use strict';
  const ROOT = 'sandpie/shared-installed/';
  const STATE_KEY = 'sandpie-pkg-state';
  const LOCATION_KEY = 'sandpie-package-locations-v1';
  const RUNTIME_FILE = /\.(?:html?|css|js|json)$/i;
  const params = new URLSearchParams(location.search);
  const pkg = validPart(params.get('pkg') || '');
  const rawEntry = params.get('entry') || '';
  // The opener double-encodes the entry path so it survives transport as one
  // parameter; URLSearchParams consumed one layer, leaving 'SEGUIMENT%20EF.html'
  // where the hub file is 'SEGUIMENT EF.html'. Decode the second layer (fallback
  // to the raw value if it is not valid percent-encoding).
  let entry = rawEntry; try { entry = decodeURIComponent(rawEntry); } catch (_) {}
  const state = { location: null, started: false, jobs: new Map(), uploads: new Map(), poll: null };
  function validPart(value) {
    return value && value !== '.' && value !== '..' && !/[/\\|<>:"?*]/.test(value) && ![...value].some(c => c.charCodeAt(0) < 32) ? value : '';
  }
  function relative(path) {
    if (typeof path !== 'string' || !path.startsWith(ROOT + pkg + '/')) return '';
    const parts = path.slice((ROOT + pkg + '/').length).split('/');
    return parts.every(validPart) ? parts.join('/') : '';
  }
  const provider = () => window.Sandpie && Sandpie.syncProvider();
  const readStates = () => { try { return JSON.parse(localStorage.getItem(STATE_KEY) || '{}'); } catch (_) { return {}; } };
  function packageState() { return readStates()[pkg] || {}; }
  function update(mutator) {
    const all = readStates(), current = all[pkg] || (all[pkg] = {});
    mutator(current);
    localStorage.setItem(STATE_KEY, JSON.stringify(all));
    return current;
  }
  const locations = () => { try { return JSON.parse(localStorage.getItem(LOCATION_KEY) || '{}'); } catch (_) { return {}; } };
  function cloudOptions() { return { team: state.location.team !== false }; }
  function cloudPath(rel = '') { return state.location.root + (rel ? '/' + rel : ''); }
  async function findPackage() {
    const p = provider();
    if (!p || !p.cloudConnected() || !p.cloudStat) throw new Error('Dropbox is not connected');
    if (!pkg) throw new Error('Missing package id');
    let found = locations()[pkg];
    if (found && found.root) {
      try {
        const stat = await p.cloudStat(found.root, { team: found.team !== false });
        if (stat && stat.kind === 'folder') { state.location = found; return found; }
      } catch (_) { /* it may have moved between departments */ }
    }
    // The department sharing.js recorded for this app (from the Apps panel's listing).
    const hubRoot = p.cloudParent && p.cloudParent();
    const known = packageState().team;
    if (hubRoot && known) {
      const root = String(hubRoot).replace(/\/+$/, '') + '/' + known + '/' + pkg;
      try {
        const stat = await p.cloudStat(root, { team: true });
        if (stat && stat.kind === 'folder') {
          found = { root, dept: known, team: true };
          state.location = found;
          const all = locations(); all[pkg] = found; localStorage.setItem(LOCATION_KEY, JSON.stringify(all));
          return found;
        }
      } catch (_) { /* moved: look through the departments */ }
    }
    for (const dept of await p.listTeamFolders()) {
      const entries = await p.cloudList(dept.path, false, { team: dept.team !== false });
      const match = entries.find(e => e.kind === 'folder' && e.name === pkg);
      if (match) {
        found = { root: match.path, dept: dept.name, team: dept.team !== false };
        state.location = found;
        const all = locations(); all[pkg] = found; localStorage.setItem(LOCATION_KEY, JSON.stringify(all));
        update(mk => { mk.team = dept.name; });
        return found;
      }
    }
    // No recursive listing of the team root: apps live at <root>/<department>/<app>,
    // and a recursive listing would walk every app's files (GBs, thousands of them).
    throw new Error('The app folder was not found in Dropbox');
  }
  function announce(paths) { if (paths.length) try { SandpieAnnounceFiles(paths, 'cloud'); } catch (_) {} }
  async function hydrate(path, fresh = false, supplied = null) {
    const rel = relative(path);
    if (!rel || !state.location) return { ok: false, status: 404, reason: 'outside-package' };
    const key = rel + (fresh ? ':fresh' : '');
    if (state.jobs.has(key)) return state.jobs.get(key);
    const job = (async () => {
      try {
        const p = provider(), exists = await opfs.exists(path), mk = packageState();
        if (!fresh && exists) return { ok: true };
        if (mk.dirty && mk.dirty[rel] && exists) return { ok: true, pending: true };
        const remote = supplied || await p.cloudStat(cloudPath(rel), cloudOptions());
        if (!remote) {
          if (exists && mk.revs && mk.revs[rel] && !(mk.dirty && mk.dirty[rel])) await opfs.remove(path);
          update(cur => { if (cur.hub) delete cur.hub[rel]; });
          return { ok: await opfs.exists(path), status: 404, reason: 'not-in-dropbox' };
        }
        if (!remote.rev) return { ok: false, status: 503, reason: 'not-a-file' };
        if (exists && mk.revs && mk.revs[rel] === remote.rev) {
          update(cur => { (cur.hub || (cur.hub = {}))[rel] = remote.rev; });
          return { ok: true };
        }
        const bytes = await p.cloudDownload(cloudPath(rel), cloudOptions());
        await opfs.write(path, bytes);
        update(cur => {
          (cur.revs || (cur.revs = {}))[rel] = remote.rev;
          (cur.hub || (cur.hub = {}))[rel] = remote.rev;
          if (remote.size != null) (cur.sizes || (cur.sizes = {}))[rel] = remote.size;
        });
        announce([path]);
        return { ok: true };
      } catch (error) {
        const message = String(error && error.message || error);
        console.warn('[app-sync]', pkg + '/' + rel, message);
        return { ok: false, status: 503, reason: 'download-failed', error: message };
      }
    })().finally(() => state.jobs.delete(key));
    state.jobs.set(key, job);
    return job;
  }
  async function changed(path) {
    const rel = relative(path);
    if (!rel) return;
    update(mk => { (mk.dirty || (mk.dirty = {}))[rel] = true; });
    const existing = state.uploads.get(rel);
    if (existing) { existing.again = true; return; }
    const task = { again: false };
    state.uploads.set(rel, task);
    task.promise = (async () => {
      // This coordinates concurrent uploads; a durable SW write outbox is a
      // separate data-safety change, not silently claimed here.
      await new Promise(resolve => setTimeout(resolve, 1200));
      do {
        task.again = false;
        try {
          const bytes = await opfs.readBytes(ROOT + pkg + '/' + rel);
          const remote = await provider().cloudStat(cloudPath(rel), cloudOptions());
          const known = packageState().revs && packageState().revs[rel];
          // An unknown local revision (never downloaded here, or state lost) is a
          // conflict too: the local edit is not known to be based on what the hub
          // holds now, so uploading would blindly overwrite someone's newer
          // version (2026-11-26 entrada__indice.json incident). Keep it pending.
          if (remote && (!known || remote.rev !== known)) throw new Error('remote revision changed; local edit kept pending');
          // Anchor the write at the revision just stat'ed: the provider rejects
          // the upload if anyone changed the file between stat and upload.
          const uploaded = await provider().cloudUpload(cloudPath(rel), bytes, cloudOptions(), remote ? remote.rev : '');
          // Record our own revision BEFORE honouring a re-entrant edit, or the
          // second upload would compare against a stale rev and stay pending for
          // ever (two saves in quick succession never converged).
          update(mk => { (mk.revs || (mk.revs = {}))[rel] = uploaded.rev || ''; });
          if (task.again) continue;
          update(mk => { delete mk.dirty[rel]; });
        } catch (error) { console.warn('[app-sync] upload pending:', pkg + '/' + rel, error); }
      } while (task.again);
    })().finally(() => state.uploads.delete(rel));
    return task.promise;
  }
  // Re-read this app's file list and refresh the runtime files already on this device.
  // withCursor: list with a cursor (cloudListWithCursor) and return it, for the
  // longpoll below; '' when there is none (no cursor API, or the listing failed).
  async function refreshPackage(withCursor = false) {
    if (!state.location || state.refreshing) return '';
    state.refreshing = true;
    let next = '';
    try {
      const p = provider();
      let entries;
      if (withCursor && p.cloudListWithCursor) { const r = await p.cloudListWithCursor(cloudPath(), cloudOptions()); entries = (r && r.entries) || []; next = (r && r.cursor) || ''; }
      else entries = await p.cloudList(cloudPath(), true, cloudOptions());
      const hub = {}, sizes = {}, prefix = (state.location.root + '/').toLowerCase();
      for (const file of entries) {
        if (file.kind !== 'file' || !String(file.path || '').toLowerCase().startsWith(prefix)) continue;
        const rel = file.path.slice(prefix.length);
        if (relative(ROOT + pkg + '/' + rel)) { hub[rel] = file.rev || ''; if (file.size != null) sizes[rel] = file.size; }
      }
      const mk = packageState();
      update(cur => { cur.hub = hub; cur.sizes = sizes; });
      await refreshManifest(hub, mk);
      const refreshed = [];
      for (const [rel, rev] of Object.entries(hub)) {
        const path = ROOT + pkg + '/' + rel;
        // Only files this device fetched have a recorded revision: the rest of a large
        // app (thousands of files) is skipped without touching the disk.
        if (!(mk.revs && rel in mk.revs) || mk.revs[rel] === rev || (mk.dirty && mk.dirty[rel]) || !await opfs.exists(path)) continue;
        // A stale local copy: a runtime file the open page uses is fetched again now;
        // anything else (data, media) is dropped and fetched on its next read.
        if (!RUNTIME_FILE.test(rel)) { try { await opfs.remove(path); } catch (_) {} update(cur => { if (cur.revs) delete cur.revs[rel]; }); continue; }
        if ((await hydrate(path, true)).ok) refreshed.push(path);
      }
      announce(refreshed);
    } catch (error) { console.warn('[app-sync] package refresh failed:', error); next = ''; }
    finally { state.refreshing = false; }
    return next;
  }
  // The app is open: its manifest (.sandpie.json — title, main file, owner, icon) is
  // read again when its revision differs from the one sharing.js last read. The Apps
  // panel reads a manifest only for an app it has never seen, so this is how a rename
  // or a new icon reaches a device that already knew the app.
  const META = '.sandpie.json';
  async function refreshManifest(hub, mk) {
    if (!(META in hub) || !hub[META] || hub[META] === mk.metaRev || (mk.dirty && mk.dirty[META])) return;
    let j = null;
    try { j = JSON.parse(new TextDecoder().decode(await provider().cloudDownload(cloudPath(META), cloudOptions()))); } catch (_) { return; }
    if (!j || typeof j !== 'object') return;
    const rev = hub[META];
    update(cur => {
      cur.metaRev = rev;
      if (typeof j.title === 'string') cur.title = j.title;
      if (typeof j.owner === 'string') { cur.owner = j.owner; cur.metaOwnerRev = rev; }
      if (typeof j.pin === 'string' && j.pin in hub) cur.pin = j.pin;
      const icon = typeof j.icon === 'string' && /^data:image\//i.test(j.icon) ? j.icon : null;
      const tint = typeof j.tint === 'string' ? j.tint : null;
      cur.metaIcon = !!icon;
      if (icon || tint) cur.thumb = { rel: cur.pin || j.pin || '', rev, tint, src: icon };
    });
  }
  // This app is open, so it watches its OWN folder: Dropbox holds list_folder/longpoll
  // open on the folder's cursor and answers {changes:true} as soon as a file in it
  // changes; the folder is then listed again (fresh cursor) and the local runtime
  // files refreshed. Nothing else is watched — no page longpolls the whole team root.
  // A hidden page stops watching (and lets another tab's copy of the app take over);
  // shown again, it re-lists and watches again. While the longpoll fails, the folder
  // is re-listed every FALLBACK_MS (the old timer's pace). One watcher per app across
  // every tab and frame (Web Locks), since each page of the app loads its own syncer.
  const LONGPOLL_URL = 'https://notify.dropboxapi.com/2/files/list_folder/longpoll';
  const LONGPOLL_TIMEOUT_S = 120;      // Dropbox allows 30..480 (it adds up to 90s jitter)
  const FALLBACK_MS = 120000;
  const watch = { running: false, queued: false, cursor: '', listings: 0, wakes: 0, failures: 0, lastError: '', stop: false, abort: null };
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  async function watchLoop() {
    watch.running = true;
    try {
      while (!watch.stop) {
        if (document.hidden) break;
        if (!watch.cursor) {
          watch.listings++;
          watch.cursor = await refreshPackage(true);
          if (!watch.cursor) { await sleep(FALLBACK_MS); continue; }
        }
        let data = null;
        try {
          const ac = new AbortController(); watch.abort = ac;
          const res = await fetch(LONGPOLL_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cursor: watch.cursor, timeout: LONGPOLL_TIMEOUT_S }), signal: ac.signal });
          if (res.ok) data = await res.json();
          else watch.lastError = 'HTTP ' + res.status;
        } catch (error) { watch.lastError = String(error && error.message || error); }
        finally { watch.abort = null; }
        if (watch.stop) break;
        if (!data) { watch.failures++; watch.cursor = ''; await sleep(FALLBACK_MS); continue; }   // expired cursor or outage: re-list after the fallback wait
        watch.failures = 0; watch.lastError = '';
        if (data.changes) { watch.wakes++; await sleep(1500); watch.cursor = ''; }   // a save uploads several files in one burst
        if (data.backoff) await sleep(data.backoff * 1000);
      }
    } finally { watch.running = false; watch.cursor = ''; }
  }
  function startWatching() {
    if (watch.running || watch.queued || document.hidden) return;
    watch.stop = false; watch.queued = true;
    const run = () => { watch.queued = false; return watchLoop(); };
    if (navigator.locks && navigator.locks.request) navigator.locks.request('sandpie-app-watch:' + pkg, run).catch(() => { watch.queued = false; });
    else run();
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && state.started) startWatching(); });
  function stopWatching() { watch.stop = true; try { if (watch.abort) watch.abort.abort(); } catch (_) {} }
  function wire() {
    navigator.serviceWorker.addEventListener('message', event => {
      const d = event.data || {}, port = event.ports && event.ports[0];
      if (d.type === 'sw-hydrate' && d.packageHost) {
        if (d.pkg !== pkg) return;
        if (!state.started) state.ready.then(result => result.ok ? hydrate(d.rel, !!d.fresh).then(value => port && port.postMessage(value)) : port && port.postMessage(result));
        else hydrate(d.rel, !!d.fresh).then(result => port && port.postMessage(result));
      }
      if (d.type === 'sw-opfs-changed' && Array.isArray(d.paths)) {
        for (const path of d.paths) if (typeof path === 'string' && path.startsWith(ROOT + pkg + '/') && relative(path)) changed(path);
      }
    });
  }
  async function boot() {
    if (!pkg) { if (document.body) document.body.textContent = 'Missing or invalid package id.'; return { ok: false, status: 400 }; }
    wire();
    const deadline = Date.now() + 10000;
    while ((!provider() || !provider().cloudStat) && Date.now() < deadline) await new Promise(r => setTimeout(r, 30));
    try {
      await findPackage();
      if (entry.startsWith('/files/')) {
        // Openers may append a cache-buster query (?x=1) to the entry URL; the
        // hub path must not carry it (validPart rejects '?', so hydrate 404'd
        // with "The app could not be downloaded").
        const result = await hydrate(entry.slice(7).split('?')[0], true);
        if (result.status === 404 && result.reason === 'not-in-dropbox') throw new Error('This HTML file does not exist in the app folder');
        if (!result.ok) throw new Error(result.error || 'The app could not be downloaded');
      }
      state.started = true;
      const message = { type: 'sandpie-package-ready', pkg, ok: true };
      if (document.body) document.body.textContent = 'This app is synchronized with its Dropbox folder.';
      if (navigator.serviceWorker) {
        const registration = await navigator.serviceWorker.ready;
        (registration.active || navigator.serviceWorker.controller).postMessage(message);
      }
      if (parent !== window) parent.postMessage(message, location.origin);
      // After SSO, sandpie.html opens the host at top level (no parent to
      // receive the ready message). Resume the artifact, never leave a blank
      // sync status page where the app should be.
      else if (entry.startsWith('/files/')) {
        const target = new URL(entry, location.origin);
        target.searchParams.set('__sp_pkg_boot', pkg);
        location.replace(target.pathname + target.search + target.hash);
        return { ok: true };
      }
      // Metadata is package-scoped. Only already-local runtime files refresh;
      // historical CSVs and large assets are never prefetched.
      startWatching();
      return { ok: true };
    } catch (error) {
      const message = { type: 'sandpie-package-ready', pkg, ok: false, status: 503, error: String(error.message || error) };
      if (document.body) document.body.textContent = message.error;
      if (parent !== window) parent.postMessage(message, location.origin);
      console.error('[app-sync]', message.error);
      return message;
    }
  }
  window.SandpiePackageSync = { hydrate, refreshPackage, pkg, startWatching, stopWatching,
    watchState: () => ({ running: watch.running, cursor: watch.cursor, listings: watch.listings, wakes: watch.wakes, failures: watch.failures, lastError: watch.lastError }),
    debug: () => ({ pkg, root: state.location && state.location.root, started: state.started, state: packageState() }) };
  state.ready = boot();
})();
