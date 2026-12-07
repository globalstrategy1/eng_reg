/* AWS runtime: stands in for the claude.ai page runtime (db, user, downloads) using /api on this site.
   db paths are the same as on claude.ai: collection/doc/collection/doc ... */
(function () {
  const NAME_KEY = 'krxaws:name';
  const lsGet = k => { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
  function askName(force) {
    let n = force ? '' : lsGet(NAME_KEY);
    if (!n) n = (prompt('결정자·담당자로 표시할 이름을 입력하세요', lsGet(NAME_KEY)) || '').trim().slice(0, 40) || lsGet(NAME_KEY) || '익명';
    lsSet(NAME_KEY, n); return n;
  }
  let me = null;
  const myName = () => me || (me = askName(false));

  async function sha256hex(t) { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)); return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join(''); }
  async function call(method, url, body) {
    const t = body === undefined ? '' : JSON.stringify(body);
    const headers = { 'x-amz-content-sha256': await sha256hex(t) };
    if (body !== undefined) headers['content-type'] = 'application/json';
    return fetch(url, { method, headers, body: body === undefined ? undefined : t, credentials: 'same-origin', cache: 'no-store' });
  }
  const err = r => ({ code: r.status === 413 ? 'quota_exceeded' : r.status === 429 ? 'rate_limited' : 'http_' + r.status });
  const enc = encodeURIComponent;
  async function getColl(path) { const r = await call('GET', 'api/coll?path=' + enc(path)); if (!r.ok) throw err(r); return r.json(); }
  async function getDoc(path) { const r = await call('GET', 'api/doc?path=' + enc(path)); if (r.status === 404) return null; if (!r.ok) throw err(r); return r.json(); }
  const collSnap = o => { const docs = Object.entries(o).map(([id, v]) => ({ id, exists: true, data: () => v })); return { docs, size: docs.length, empty: !docs.length, metadata: { fromCache: false } }; };
  const docSnap = (path, v) => ({ id: path.split('/').pop(), exists: v != null, data: () => (v == null ? undefined : v), metadata: { fromCache: false } });

  // polling listeners (replace realtime snapshots)
  const L = new Set();
  async function poll(l) {
    try {
      const v = l.kind === 'coll' ? await getColl(l.path) : await getDoc(l.path);
      const s = JSON.stringify(v); l.failed = false;
      if (s === l.last) return; l.last = s;
      l.cb(l.kind === 'coll' ? collSnap(v) : docSnap(l.path, v));
    } catch (e) { if (!l.failed && l.err) l.err(e); l.failed = true; }
  }
  setInterval(() => { if (!document.hidden) L.forEach(poll); }, 10000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) L.forEach(poll); });
  let dirty = new Set(), dt = null;
  function touched(path) {
    dirty.add(path); dirty.add(path.split('/').slice(0, -1).join('/'));
    clearTimeout(dt); dt = setTimeout(() => { const d = dirty; dirty = new Set(); L.forEach(l => { if (d.has(l.path)) poll(l); }); }, 250);
  }
  function listen(kind, path, cb, onErr) { const l = { kind, path, cb, err: onErr, last: null }; L.add(l); poll(l); return () => L.delete(l); }

  const db = {
    doc(path) {
      return {
        async get() { return docSnap(path, await getDoc(path)); },
        async set(body) { const r = await call('PUT', 'api/doc?path=' + enc(path), body); if (!r.ok) throw err(r); touched(path); },
        async update(body) { const r = await call('PATCH', 'api/doc?path=' + enc(path), body); if (r.status === 404) throw { code: 'invalid_argument' }; if (!r.ok) throw err(r); touched(path); },
        async delete() { const r = await call('DELETE', 'api/doc?path=' + enc(path)); if (!r.ok) throw err(r); touched(path); },
        onSnapshot(cb, onErr) { return listen('doc', path, cb, onErr); }
      };
    },
    collection(path) {
      return {
        async get() { return collSnap(await getColl(path)); },
        onSnapshot(cb, onErr) { return listen('coll', path, cb, onErr); }
      };
    }
  };

  const user = {
    async id() { return myName(); },
    async can() { return true; },
    async profiles(ids) { const n = myName(); return Object.fromEntries((ids || []).filter(Boolean).map(i => [i, { name: i, isMe: i === n, avatarUrl: '' }])); },
    async search(q) { const n = myName(), t = String(q || '').trim(); return t ? [{ id: t, name: t, isMe: t === n }] : [{ id: n, name: n, isMe: true }]; }
  };

  const MIME = { csv: 'text/csv;charset=utf-8', md: 'text/markdown;charset=utf-8', html: 'text/html;charset=utf-8', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
  const downloads = {
    async save({ filename, data }) {
      const ext = String(filename).split('.').pop().toLowerCase();
      const blob = data instanceof Blob ? data : new Blob([data], { type: MIME[ext] || 'application/octet-stream' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename;
      document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
    }
  };

  // AI (stands in for the page runtime's model calls): runs on the server (Claude, or Gemini as backup) as a background job
  async function aiRun(prompt, asJson) {
    const r = await call('POST', 'api/ai', { prompt: String(prompt), json: !!asJson });
    if (r.status === 413) throw { code: 'invalid_argument' };
    if (!r.ok) throw { code: r.status === 429 ? 'rate_limited' : 'unavailable' };
    const { id } = await r.json(), t0 = Date.now();
    while (Date.now() - t0 < 300000) {
      await new Promise(ok => setTimeout(ok, 2000));
      const j = await getDoc('jobs/' + id).catch(() => null);
      if (j && j.status === 'done') { call('DELETE', 'api/doc?path=' + enc('jobs/' + id)).catch(() => {}); return j; }
      if (j && j.status === 'error') { call('DELETE', 'api/doc?path=' + enc('jobs/' + id)).catch(() => {}); throw { code: /키|key/i.test(j.error || '') ? 'not_granted' : /429|혼잡|busy|503/.test(j.error || '') ? 'rate_limited' : 'unavailable', message: j.error }; }
    }
    throw { code: 'timeout' };
  }
  const sample = {
    async json(prompt) {
      const j = await aiRun(prompt, true); let v;
      try { v = JSON.parse(j.text); } catch (e) { const t = String(j.text || ''); try { v = JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)); } catch (e2) { throw { code: 'invalid_json' }; } }
      if (v && typeof v === 'object') { Object.defineProperty(v, '_model', { value: j.model }); Object.defineProperty(v, '_backup', { value: !!j.backup }); }
      return v;
    },
    async text(prompt) { return (await aiRun(prompt, false)).text; }
  };

  window.claude = { async use(name) { return name === 'db' ? db : name === 'user' ? user : name === 'downloads' ? downloads : name === 'sample' ? sample : null; } };
  window.KRXAWS = { runJob: () => call('POST', 'api/job/run', {}), postSin: body => call('POST', 'api/sin', body), getJob: id => getDoc('jobs/' + id), rename() { me = askName(true); return me; } };

  // AI drafting is not used on this site: hide the draft buttons. Keep line breaks in AI summaries.
  const st = document.createElement('style');
  st.textContent = '[data-act=draftall],[data-act=draft]{display:none!important}.desc{white-space:pre-line}.vstep.now{border-color:#0b1f4b;box-shadow:inset 0 0 0 1px #0b1f4b}.vstep.dim{opacity:.6}.vstep .btn{margin-right:6px}.vstep .meta{overflow-wrap:anywhere}.aiauto{margin-top:8px;padding:6px 10px;border-left:3px solid #c98a00;background:rgba(201,138,0,.08);font-size:.92em}.aiauto ul{margin:4px 0 0 18px;padding:0}';
  document.head.appendChild(st);
  document.addEventListener('DOMContentLoaded', () => {
    const pr = document.querySelector('.prog'); if (!pr) return;
    const b = document.createElement('button'); b.className = 'btn'; b.title = '이름 바꾸기'; b.textContent = myName();
    b.onclick = () => { b.textContent = window.KRXAWS.rename(); };
    pr.appendChild(b);
  });
})();
