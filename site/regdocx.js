/* 원본 영문 규정(.docx)을 그대로 두고 바뀐 조문만 고쳐 쓴다 (JSZip 필요).
   KRXREGDOCX.patch(arrayBuffer, plan, opts) -> Blob
     plan = [{ id, kind: 'edit'|'new'|'deleted', title, oldLines, newLines, notes }]
       newLines 안의 표시: \u0001…\u0002 반영한 수정, \u0003…\u0004 수정 대기
     opts = { review: bool, deletedTitle(id), amendDates: ['YYYY-MM-DD'] }  표지 개정 연혁에 표지 최신 날짜보다 늦은 개정일을 덧붙인다 */
(function () {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main', XML = 'http://www.w3.org/XML/1998/namespace';
  const HEAD = /^\s*§\s*(\d+(?:-\d+)?)\s*\.\s*(.*)$/, ADD = /^\s*(ADDENDA|ADDENDUM|Addenda|Addendum)\b/, BREAK = /^\s*(CHAPTER|Chapter|SECTION|Section|PART|Part|SUB-?SECTION|Sub-?section)\b/;
  const MARK = /^\s*(?:\(\d+\)|\d+(?:-\d+)?\.|\([a-z]\)|\([ivx]+\)|[a-z]\.)\s*/;
  const norm = s => String(s || '').replace(/[\u0001-\u0004]/g, '').replace(/\s+/g, '').replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
  const key = s => norm(String(s || '').replace(MARK, ''));
  const kids = (el, name) => [...el.childNodes].filter(n => n.nodeType === 1 && n.namespaceURI === W && n.localName === name);
  const one = (el, name) => kids(el, name)[0] || null;
  function ptext(p) { let s = ''; const walk = n => { for (const c of n.childNodes) { if (c.nodeType !== 1) continue; if (c.namespaceURI === W && c.localName === 't') s += c.textContent; else if (c.namespaceURI === W && c.localName === 'tab') s += '\t'; else if (!(c.namespaceURI === W && (c.localName === 'pPr' || c.localName === 'del'))) walk(c); } }; walk(p); return s; }
  const styleOf = p => { const pPr = one(p, 'pPr'), st = pPr && one(pPr, 'pStyle'); return st ? (st.getAttributeNS(W, 'val') || st.getAttribute('w:val') || '') : ''; };
  const hasNum = p => { const pPr = one(p, 'pPr'); return !!(pPr && one(pPr, 'numPr')); };
  const firstRPr = p => {          // formatting of the first text run; else any run; else the paragraph mark's
    const rs = [...p.getElementsByTagNameNS(W, 'r')];
    for (const r of rs) if (r.getElementsByTagNameNS(W, 't').length) { const rp = one(r, 'rPr'); return rp ? rp.cloneNode(true) : null; }
    for (const r of rs) { const rp = one(r, 'rPr'); if (rp) return rp.cloneNode(true); }
    const pPr = one(p, 'pPr'), mr = pPr && one(pPr, 'rPr');
    if (mr) { const c = mr.cloneNode(true); for (const x of [...c.childNodes]) if (x.nodeType === 1 && ['ins', 'del', 'moveFrom', 'moveTo', 'rPrChange'].includes(x.localName)) c.removeChild(x); return c; }
    return null; };

  function el(doc, name) { return doc.createElementNS(W, 'w:' + name); }
  function makeRun(doc, rPr, text, kind, review) {
    const r = el(doc, 'r'); let rp = rPr ? rPr.cloneNode(true) : null;
    if (review && kind) {
      if (!rp) rp = el(doc, 'rPr');
      if (kind === 1) { for (const n of kids(rp, 'color')) rp.removeChild(n); const c = el(doc, 'color'); c.setAttributeNS(W, 'w:val', '0B6E3A'); rp.appendChild(c); if (!one(rp, 'b')) rp.insertBefore(el(doc, 'b'), rp.firstChild); }
      if (kind === 2) { for (const n of kids(rp, 'highlight')) rp.removeChild(n); const h = el(doc, 'highlight'); h.setAttributeNS(W, 'w:val', 'yellow'); rp.appendChild(h); }
      if (kind === 3) { for (const n of kids(rp, 'color')) rp.removeChild(n); const c = el(doc, 'color'); c.setAttributeNS(W, 'w:val', '555555'); rp.appendChild(c); rp.appendChild(el(doc, 'i')); }
    }
    if (rp) r.appendChild(rp);
    String(text).split('\t').forEach((seg, i) => { if (i) r.appendChild(el(doc, 'tab')); if (seg) { const t = el(doc, 't'); t.setAttributeNS(XML, 'xml:space', 'preserve'); t.textContent = seg; r.appendChild(t); } });
    return r;
  }
  function segments(text) {          // -> [[kind, text]] kind 0 plain, 1 applied, 2 pending
    const out = []; let cur = '', k = 0;
    for (const ch of String(text)) { const nk = ch === '\u0001' ? 1 : ch === '\u0003' ? 2 : (ch === '\u0002' || ch === '\u0004') ? 0 : -1; if (nk >= 0) { if (cur) out.push([k, cur]); cur = ''; k = nk; } else cur += ch; }
    if (cur) out.push([k, cur]); return out;
  }
  function setText(doc, p, text, review, kindAll) {
    const rPr = firstRPr(p);
    for (const c of [...p.childNodes]) if (!(c.nodeType === 1 && c.namespaceURI === W && c.localName === 'pPr')) p.removeChild(c);
    for (const [k, s] of segments(text)) p.appendChild(makeRun(doc, rPr, s, kindAll || k, review));
  }
  function cloneShell(doc, p, dropNum) {          // paragraph with the same pPr, no content
    const n = el(doc, 'p'), pPr = one(p, 'pPr');
    if (pPr) { const c = pPr.cloneNode(true); if (dropNum) for (const x of kids(c, 'numPr')) c.removeChild(x); n.appendChild(c); }
    const rp = firstRPr(p); if (rp) { const r = el(doc, 'r'); r.appendChild(rp); n.appendChild(r); }
    return n;
  }
  // fit new text to an existing paragraph: drop a leading number the paragraph shows by auto-numbering, keep marker\ttext layout
  function fitLine(pText, autoNum, oldLine, newLine) {
    const om = String(oldLine).match(MARK), nm = String(newLine).replace(/[\u0001-\u0004]/g, '').match(MARK);
    let t = newLine;
    if (om && nm && !norm(pText).startsWith(norm(om[0])) && (autoNum || true)) t = String(newLine).replace(MARK, '');
    const tm = String(pText).match(/^(\s*\S+)\t/);
    if (tm && String(t).replace(/[\u0001-\u0004]/g, '').startsWith(tm[1].trim() + ' ')) t = String(t).replace(tm[1].trim() + ' ', tm[1].trim() + '\t');
    return t;
  }
  function lcs(a, b) {
    const n = a.length, m = b.length, L = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    const ops = []; let i = 0, j = 0;
    while (i < n && j < m) { if (a[i] === b[j]) { ops.push(['=', i, j]); i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) { ops.push(['-', i, -1]); i++; } else { ops.push(['+', -1, j]); j++; } }
    while (i < n) ops.push(['-', i++, -1]); while (j < m) ops.push(['+', -1, j++]);
    return ops;
  }

  const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const wpat = s => String(s || '').trim().split(/\s+/).filter(Boolean).map(reEsc).join('\\s*');
  const runText = r => [...r.getElementsByTagNameNS(W, 't')].map(t => t.textContent).join('') + '';
  function runsOf(p) { return [...p.getElementsByTagNameNS(W, 'r')].filter(r => r.getElementsByTagNameNS(W, 't').length || r.getElementsByTagNameNS(W, 'tab').length); }
  // replace a phrase inside one paragraph, keeping every other run (and its formatting) as it is
  function replaceIn(doc, p, o, review, plain) {
    const runs = runsOf(p); if (!runs.length) return false;
    const segs = runs.map(r => { let s = ''; for (const c of r.childNodes) if (c.nodeType === 1 && c.namespaceURI === W) { if (c.localName === 't') s += c.textContent; else if (c.localName === 'tab') s += '\t'; } return s; });
    const full = segs.join('');
    let m = null;
    if (!plain && (o.before || o.after)) { try { m = new RegExp(`${wpat(o.before.slice(-25))}\\s*(${wpat(o.old)})(?=\\s*${wpat(o.after.slice(0, 25))})`, 'd').exec(full); } catch (e) { m = null; } }
    else if (plain) { try { m = new RegExp(`(${wpat(o.old)})`, 'd').exec(full); } catch (e) { m = null; } }
    if (!m || !m.indices) return false;
    const [s, e] = m.indices[1]; let acc = 0, i0 = -1, k0 = 0, i1 = -1, k1 = 0;
    segs.forEach((t, i) => { if (i0 < 0 && s < acc + t.length) { i0 = i; k0 = s - acc; } if (i1 < 0 && e <= acc + t.length) { i1 = i; k1 = e - acc; } acc += t.length; });
    if (i0 < 0 || i1 < 0) return false;
    const r0 = runs[i0], r1 = runs[i1], parent = r0.parentNode;
    for (let i = i0; i <= i1; i++) if (runs[i].parentNode !== parent) return false;
    const rp0 = one(r0, 'rPr');
    const pieces = [];
    if (k0 > 0) pieces.push(makeRun(doc, rp0, segs[i0].slice(0, k0), 0, false));
    const kind = o.kind === 'pending' ? 2 : 1;
    if (o.kind === 'pending' && !review) return true;
    pieces.push(makeRun(doc, rp0, o.kind === 'pending' ? full.slice(s, e) : o.new, kind, review));
    if (k1 < segs[i1].length) pieces.push(makeRun(doc, one(r1, 'rPr'), segs[i1].slice(k1), 0, false));
    for (const x of pieces) parent.insertBefore(x, r0);
    for (let i = i0; i <= i1; i++) parent.removeChild(runs[i]);
    return true;
  }
  function applyOps(doc, h, rng, ops, review, notes) {
    const paras = [h, ...rng.filter(n => n.localName === 'p')], miss = [];
    for (const o of ops || []) {
      let done = false;
      if (o.all) { for (const p of paras) { let n = 0; while (n++ < 20 && !(o.new.includes(o.old)) && replaceIn(doc, p, { ...o, before: '', after: '' }, review, true)) done = true; if (o.new.includes(o.old) && replaceIn(doc, p, { ...o, before: '', after: '' }, review, true)) done = true; } }   // every occurrence
      else {
        for (const p of paras) if (replaceIn(doc, p, o, review, false)) { done = true; break; }
        if (!done && !(o.before || o.after)) for (const p of paras) if (replaceIn(doc, p, o, review, true)) { done = true; break; }
        if (!done && (o.before || o.after) && String(o.old).trim().split(/\s+/).length >= 3) for (const p of paras) if (replaceIn(doc, p, o, review, true)) { done = true; break; }
      }
      if (!done) miss.push(`[문서에서 위치를 찾지 못해 반영하지 못함] ${o.label || ''}: "${String(o.old).slice(0, 60)}"`);
    }
    return miss;
  }
  // cover page "Amended on" history: add amendment dates later than the newest date already on the cover
  const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  const DATE_RE = new RegExp('(' + MONTHS.join('|') + ')\\s+(\\d{1,2})\\s*,\\s*(\\d{4})', 'g');
  const iso = (mo, d, y) => `${y}-${String(MONTHS.indexOf(mo) + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const enLong = s => { const [y, m, d] = s.split('-').map(Number); return `${MONTHS[m - 1]} ${d}, ${y}`; };
  function coverDates(doc, body, dates, review) {
    const want = [...new Set((dates || []).filter(x => /^\d{4}-\d{2}-\d{2}$/.test(x)))].sort();
    const res = { added: [], skipped: [] };
    if (!want.length) return res;
    const all = [...body.getElementsByTagNameNS(W, 'p')], cover = [];
    for (const p of all) { const t = ptext(p).trim(); if (/English version|^table of contents|^contents$|^목\s*차/i.test(t) || HEAD.test(t)) break; cover.push(p); }
    let last = null, max = '';
    for (const p of cover) { const t = ptext(p); let m, any = false; DATE_RE.lastIndex = 0; while ((m = DATE_RE.exec(t))) { any = true; const v = iso(m[1], m[2], m[3]); if (v > max) max = v; } if (any) last = p; }
    if (!last) { res.skipped = want; return res; }
    const ctext = cover.map(ptext).join('\n'), semi = (ctext.match(/\d{4}\s*;/g) || []).length, comma = (ctext.match(/\d{4}\s*,\s*[A-Z]/g) || []).length;
    const SEP = comma > semi ? ',' : ';';                       // the cover's own separator between dates of one year
    const stripDot = p => { const ts = [...p.getElementsByTagNameNS(W, 't')].filter(t => t.textContent.trim()); const t = ts[ts.length - 1]; if (t && /\d{4}\s*\.\s*$/.test(t.textContent)) t.textContent = t.textContent.replace(/\.\s*$/, ''); };
    for (const d of want) {
      if (d <= max) { res.skipped.push(d); continue; }
      const lt = ptext(last).trim(), ds = [...lt.matchAll(DATE_RE)], lastYear = ds.length ? ds[ds.length - 1][3] : '';
      const perLine = /^(formulated|enacted|established|wholly amended)\b/i.test(lt) || (/^amended on\b/i.test(lt) && ds.length === 1);
      if (perLine) {                                            // "Amended on <date>" one per line
        const p = cloneShell(doc, last, false); setText(doc, p, `Amended on ${enLong(d)}`, review, review ? 1 : 0);
        last.parentNode.insertBefore(p, last.nextSibling); last = p;
      } else if (lastYear === d.slice(0, 4)) {                  // same year: append to the line
        stripDot(last);
        const raw = ptext(last), txt = /[;,]\s+$/.test(raw) ? enLong(d) : /[;,]$/.test(raw) ? ' ' + enLong(d) : `${SEP} ${enLong(d)}`;
        last.appendChild(makeRun(doc, firstRPr(last), txt, review ? 1 : 0, review));
      } else {                                                  // new year: new line in the same style
        const p = cloneShell(doc, last, false); setText(doc, p, enLong(d), review, review ? 1 : 0);
        last.parentNode.insertBefore(p, last.nextSibling); last = p;
      }
      max = d; res.added.push(d);
    }
    return res;
  }
  async function patch(buf, plan, opts = {}) {
    const z = await JSZip.loadAsync(buf), xml = await z.file('word/document.xml').async('string');
    const doc = new DOMParser().parseFromString(xml, 'application/xml'), body = doc.getElementsByTagNameNS(W, 'body')[0];
    const review = !!opts.review, stats = { edited: 0, rebuilt: 0, added: 0, deleted: 0, missing: [] };
    const top = () => [...body.childNodes].filter(n => n.nodeType === 1 && (n.localName === 'p' || n.localName === 'tbl'));
    function index() {                                           // article id -> heading paragraph (body, before addenda)
      const H = {}, nodes = top(); let seen = false, addendaAt = null;
      for (const n of nodes) {
        if (n.localName !== 'p') continue; const t = ptext(n);
        if (seen && ADD.test(t.trim())) { addendaAt = n; break; }
        const m = t.match(HEAD); if (!m) continue;
        if (/^(toc|목차)/i.test(styleOf(n)) || /\t\s*\d+\s*$/.test(t)) continue;
        seen = true; if (!H[m[1]]) H[m[1]] = n;
      }
      return { H, nodes, addendaAt };
    }
    function range(h, nodes) {                                   // nodes after the heading up to the next heading / chapter / addenda
      const out = []; let i = nodes.indexOf(h) + 1;
      for (; i < nodes.length; i++) { const n = nodes[i]; if (n.localName === 'p') { const t = ptext(n).trim(); if (HEAD.test(t) || ADD.test(t) || BREAK.test(t) || /^Heading1$/i.test(styleOf(n))) break; } out.push(n); }
      return out;
    }
    const notesPara = (ref, lines) => { const p = cloneShell(doc, ref, true); setText(doc, p, lines.join(' / '), true, 3); return p; };
    function rebuild(h, rng, newLines, notes) {
      const paras = rng.filter(n => n.localName === 'p'), filled = paras.filter(p => ptext(p).trim());
      const tpl = filled.find(p => !hasNum(p)) || filled[0] || h, blank = paras.find(p => !ptext(p).trim());
      const spaced = !!blank && paras.length > filled.length;
      const anchor = rng.length ? rng[rng.length - 1].nextSibling : h.nextSibling;
      for (const n of rng) body.removeChild(n);
      newLines.forEach((line, i) => {
        if (spaced && i) body.insertBefore(cloneShell(doc, blank, true), anchor);
        const p = cloneShell(doc, tpl, true); setText(doc, p, line, review); body.insertBefore(p, anchor);
      });
      if (review && notes && notes.length) body.insertBefore(notesPara(tpl, notes), anchor);
      if (spaced) body.insertBefore(cloneShell(doc, blank, true), anchor);
    }
    let { H, nodes } = index();
    for (const it of plan) {
      const h = H[it.id];
      if (it.kind === 'new' && !h) {                             // insert after the previous article present in the document
        const ids = Object.keys(H).sort((a, b) => { const x = a.split('-').map(Number), y = b.split('-').map(Number); return x[0] - y[0] || (x[1] || 0) - (y[1] || 0); });
        const lt = ids.filter(x => { const a = x.split('-').map(Number), b = it.id.split('-').map(Number); return a[0] < b[0] || (a[0] === b[0] && (a[1] || 0) < (b[1] || 0)); }).pop();
        if (!lt) { stats.missing.push(it.id); continue; }
        const ph = H[lt], prng = range(ph, nodes), after = prng.length ? prng[prng.length - 1].nextSibling : ph.nextSibling;
        const nh = ph.cloneNode(true); setText(doc, nh, `§${it.id}. ${it.title || ''}`, review, review ? 1 : 0); body.insertBefore(nh, after);
        const filled = prng.filter(n => n.localName === 'p' && ptext(n).trim()), tpl = filled.find(p => !hasNum(p)) || filled[0] || ph;
        const blank = prng.find(n => n.localName === 'p' && !ptext(n).trim());
        for (const line of it.newLines) { if (blank) body.insertBefore(cloneShell(doc, blank, true), after); const p = cloneShell(doc, tpl, true); setText(doc, p, line, review); body.insertBefore(p, after); }
        if (review && it.notes && it.notes.length) body.insertBefore(notesPara(tpl, it.notes), after);
        if (blank) body.insertBefore(cloneShell(doc, blank, true), after);
        stats.added++; ({ H, nodes } = index()); continue;
      }
      if (!h) { stats.missing.push(it.id); continue; }
      const rng = range(h, nodes);
      if (it.title != null && it.kind !== 'deleted') { const cur = ptext(h).match(HEAD); if (cur && norm(cur[2]) !== norm(it.title) && it.title) setText(doc, h, `§${it.id}. ${it.title}`, review, review ? 1 : 0); }
      if (it.kind === 'deleted') { setText(doc, h, `§${it.id}. ${opts.deletedTitle ? opts.deletedTitle(it.id) : '[Deleted]'}`, review, review ? 1 : 0); const keep = rng.filter(n => n.localName === 'p' && !ptext(n).trim()).pop(); for (const n of rng) if (n !== keep) body.removeChild(n); stats.deleted++; ({ H, nodes } = index()); continue; }
      if (!it.newLines) {                                       // corrections only: phrase-level, no rebuild
        const miss = applyOps(doc, h, rng, it.ops, review);
        const nts = [...(it.notes || []), ...miss];
        if (review && nts.length) { const last = rng.filter(n => n.localName === 'p' && ptext(n).trim()).pop() || h; last.parentNode.insertBefore(notesPara(last, nts), last.nextSibling); }
        if (miss.length) stats.missing.push(...miss.map(() => it.id));
        stats.edited++; ({ H, nodes } = index()); continue;
      }
      // line-level edit (amendment text)
      const oldK = it.oldLines.map(key), newK = it.newLines.map(key), ops = lcs(oldK, newK);
      const paras = rng.filter(n => n.localName === 'p'), used = new Set();
      const findPara = line => { const k = key(line); return paras.find(p => !used.has(p) && (key(ptext(p)) === k || norm(ptext(p)) === norm(line))); };
      let ok = true, k = 0, edits = [];
      while (k < ops.length) {
        if (ops[k][0] === '=') { const p = findPara(it.oldLines[ops[k][1]]); if (p) used.add(p); if (it.newLines[ops[k][2]].match(/[\u0001-\u0004]/)) { if (p) edits.push([p, it.oldLines[ops[k][1]], it.newLines[ops[k][2]]]); else ok = false; } k++; continue; }
        const dels = [], adds = []; while (k < ops.length && ops[k][0] !== '=') { if (ops[k][0] === '-') dels.push(ops[k][1]); else adds.push(ops[k][2]); k++; }
        if (dels.length !== adds.length) { ok = false; break; }
        dels.forEach((di, x) => { const p = findPara(it.oldLines[di]); if (!p) ok = false; else { used.add(p); edits.push([p, it.oldLines[di], it.newLines[adds[x]]]); } });
        if (!ok) break;
      }
      if (ok) {
        for (const [p, ol, nl] of edits) setText(doc, p, fitLine(ptext(p), hasNum(p), ol, nl), review, review ? 1 : 0);
        stats.edited++;
      } else { rebuild(h, rng, it.newLines, null); stats.rebuilt++; }
      ({ H, nodes } = index());
      { const h2 = H[it.id], rng2 = h2 ? range(h2, nodes) : [], miss = h2 ? applyOps(doc, h2, rng2, it.ops, review) : [];
        const nts = [...(it.notes || []), ...miss];
        if (h2 && review && nts.length) { const last = rng2.filter(n => n.localName === 'p' && ptext(n).trim()).pop() || h2; last.parentNode.insertBefore(notesPara(last, nts), last.nextSibling); } }
      ({ H, nodes } = index());
    }
    stats.cover = coverDates(doc, body, opts.amendDates, review);
    z.file('word/document.xml', new XMLSerializer().serializeToString(doc));
    const blob = await z.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', compression: 'DEFLATE' });
    return { blob, stats };
  }
  window.KRXREGDOCX = { patch, _t: { norm, key, lcs, fitLine, coverDates } };
})();
