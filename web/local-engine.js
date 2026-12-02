// ESTATE OS local engine: runs the SAME server.js inside the app (no Termux, no network).
// Active only inside the Capacitor APK (or with ?local=1). Data: sql.js (SQLite/WASM) saved in IndexedDB.
(function (root) {
  const hex = u => { u.toString = () => Array.prototype.map.call(u, b => b.toString(16).padStart(2, '0')).join(''); return u; };
  function sha256(m) {
    const K = [], H = []; let c = 0;
    for (let n = 2; c < 64; n++) { let p = 1; for (let i = 2; i * i <= n; i++) if (n % i === 0) { p = 0; break; } if (p) { if (c < 8) H[c] = (Math.pow(n, .5) * 4294967296) | 0; K[c++] = (Math.pow(n, 1 / 3) * 4294967296) | 0; } }
    const l = m.length, nb = ((l + 9 + 63) >> 6) << 6, buf = new Uint8Array(nb); buf.set(m); buf[l] = 128;
    const dv = new DataView(buf.buffer); dv.setUint32(nb - 4, (l * 8) >>> 0); dv.setUint32(nb - 8, Math.floor(l / 536870912));
    let h = H.slice(); const w = new Int32Array(64);
    for (let o = 0; o < nb; o += 64) {
      for (let i = 0; i < 16; i++) w[i] = dv.getInt32(o + i * 4);
      for (let i = 16; i < 64; i++) { const a = w[i - 15], d = w[i - 2]; w[i] = (w[i - 16] + (((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3)) + w[i - 7] + (((d >>> 17) | (d << 15)) ^ ((d >>> 19) | (d << 13)) ^ (d >>> 10))) | 0; }
      let [a, b, c2, d, e, f, g, hh] = h;
      for (let i = 0; i < 64; i++) {
        const t1 = (hh + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
        const t2 = ((((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) + ((a & b) ^ (a & c2) ^ (b & c2))) | 0;
        hh = g; g = f; f = e; e = (d + t1) | 0; d = c2; c2 = b; b = a; a = (t1 + t2) | 0;
      }
      h = [h[0] + a | 0, h[1] + b | 0, h[2] + c2 | 0, h[3] + d | 0, h[4] + e | 0, h[5] + f | 0, h[6] + g | 0, h[7] + hh | 0];
    }
    const out = new Uint8Array(32), ov = new DataView(out.buffer); h.forEach((x, i) => ov.setInt32(i * 4, x)); return out;
  }
  const enc = s => new TextEncoder().encode(s);
  const B = { from(s, e) { if (e === 'hex') return Uint8Array.from(s.match(/../g) || [], x => parseInt(x, 16)); if (e === 'base64') return Uint8Array.from(atob(s), ch => ch.charCodeAt(0)); return enc(s); } };
  const cryptoShim = {
    randomBytes: n => { const a = new Uint8Array(n); (root.crypto || require('crypto').webcrypto).getRandomValues(a); return hex(a); },
    scryptSync: (pw, salt) => { let d = sha256(enc(pw + ':' + salt)); for (let i = 0; i < 3000; i++) d = sha256(d); const o = new Uint8Array(64); o.set(d); o.set(sha256(d), 32); return hex(o); },
    timingSafeEqual: (a, b) => { if (a.length !== b.length) throw new Error('length'); let r = 0; for (let i = 0; i < a.length; i++) r |= a[i] ^ b[i]; return r === 0; },
  };
  function makeAdapter(D, save) {
    const nn = a => a.map(v => v === undefined ? null : v);
    return {
      exec(sql) { D.exec(sql); save(); },
      prepare(sql) {
        return {
          all(...a) { const st = D.prepare(sql); try { st.bind(nn(a)); const r = []; while (st.step()) r.push(st.getAsObject()); return r; } finally { st.free(); } },
          get(...a) { return this.all(...a)[0]; },
          run(...a) { D.run(sql, nn(a)); const id = D.exec('SELECT last_insert_rowid()')[0].values[0][0]; save(); return { lastInsertRowid: id, changes: D.getRowsModified() }; },
        };
      },
    };
  }
  function load(src, req, name) { const m = { exports: {} }; new Function('require', 'module', 'exports', '__dirname', 'process', 'Buffer', src)(req, m, m.exports, '/', { env: {} }, B); return m.exports; }
  function makeLocal(D, save, serverSrc, aiSrc) {
    const adapter = makeAdapter(D, save), ai = load(aiSrc, () => ({}));
    const req = n => ({
      http: { createServer: cb => ({ listen() {}, _cb: cb }) }, fs: {}, path: { join: (...a) => a.join('/'), normalize: x => x, extname: () => '' },
      crypto: cryptoShim, 'node:sqlite': { DatabaseSync: function () { return adapter; } }, './ai': ai,
    })[n];
    const handler = load(serverSrc, req).server._cb;
    return async function (url, init, jar) {
      let res; const done = new Promise(ok => { res = { ended: false, status: 200, h: {}, writeHead(c, h) { this.status = c; this.h = h || {}; }, end(d) { this.ended = true; ok(d); } }; });
      const r = { method: (init.method || 'GET').toUpperCase(), url: url.pathname + url.search, headers: { cookie: jar.get() ? 'sid=' + jar.get() : '' }, socket: { remoteAddress: 'local' }, _l: {}, on(e, f) { this._l[e] = f; }, destroy() {} };
      const p = handler(r, res); if (r._l.data) r._l.data(init.body || ''); if (r._l.end) r._l.end();
      await p; if (!res.ended) throw new Error('Engine did not respond');
      const data = await done, h = { ...res.h }, sc = h['Set-Cookie']; delete h['Set-Cookie'];
      if (sc !== undefined) { const m = /sid=([^;]*)/.exec(sc); jar.set(/Max-Age=0/.test(sc) || !m ? '' : m[1]); }
      return new Response(data, { status: res.status, headers: h });
    };
  }
  if (typeof module !== 'undefined' && module.exports) { module.exports = { sha256, makeAdapter, makeLocal }; return; }
  // ---- browser / APK bootstrap ----
  if (!(root.Capacitor && root.Capacitor.isNativePlatform && root.Capacitor.isNativePlatform()) && !/[?&]local=1/.test(location.search)) return;
  const realFetch = root.fetch.bind(root);
  const idb = (mode, fn) => new Promise((ok, no) => { const o = indexedDB.open('estate-os', 1); o.onupgradeneeded = () => o.result.createObjectStore('kv'); o.onerror = () => no(o.error); o.onsuccess = () => { const t = o.result.transaction('kv', mode), q = fn(t.objectStore('kv')); t.oncomplete = () => ok(q && q.result); t.onerror = () => no(t.error); }; });
  const loadScript = src => new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new Error('Cannot load ' + src)); document.head.appendChild(s); });
  root.engineReady = (async () => {
    await loadScript('sql-wasm.js'); const SQL = await root.initSqlJs({ locateFile: f => f });
    const saved = await idb('readonly', s => s.get('db')), D = saved ? new SQL.Database(saved) : new SQL.Database();
    let t = null; const flush = async () => { clearTimeout(t); t = null; const b = D.export(); D.exec('PRAGMA foreign_keys=ON'); await idb('readwrite', s => s.put(b, 'db')); };
    const save = () => { clearTimeout(t); t = setTimeout(flush, 300); };
    document.addEventListener('visibilitychange', () => { if (document.hidden && t) flush(); });
    try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch {}
    const [s, a] = await Promise.all([realFetch('server.js').then(r => r.text()), realFetch('ai.js').then(r => r.text())]);
    const local = makeLocal(D, save, s, a), jar = { get: () => localStorage.sid || '', set: v => { localStorage.sid = v; } };
    root.fetch = (input, init = {}) => { const u = new URL(typeof input === 'string' ? input : input.url, location.href); return u.pathname.startsWith('/api/') ? local(u, init, jar) : realFetch(input, init); };
  })();
})(typeof window !== 'undefined' ? window : globalThis);
