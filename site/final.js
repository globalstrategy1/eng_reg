/* 최종 영문 규정 내려받기
   기준본 영문 + 업로드 완료된 개정 번역(current/{no}/articles) + 채택한 오류 수정(decisions)을 합쳐 .docx를 바로 만든다.
   반영 규칙 (채택한 오류만):
     - "최종 수정안"을 입력했으면 해당 영문 구절을 그 수정안으로 교체
     - 수정 권고가 "A" → "B" 형식이면 자동 교체
     - 그 밖에는 원문 유지 (검토본에 수정 대기로 표시)
   KRXFINAL.html()을 홈 화면이 그린다. */
(function () {
  let idx = null, F = null, sel = '', mode = 'final', busy = false, stat = '', coverMsg = '';
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const sid = x => String(x).split('-').map(Number);
  const cmpId = (a, b) => { const x = sid(a), y = sid(b); return x[0] - y[0] || (x[1] || 0) - (y[1] || 0); };
  const A0 = '\u0001', A1 = '\u0002', P0 = '\u0003', P1 = '\u0004';   // applied / pending markers

  async function load() {
    if (!idx) idx = (await fetch('baseline/index.json').then(r => r.json())).filter(r => !r.skipContent);
    if (!F) {
      // 오류 검토 탭이 쓰는 전수조사 지적사항(aoi_findings.json)을 우선 사용. 조문 표기 "제9조의2제1항" → 기준본 조문 번호 "9-2"
      const aoi = await fetch('aoi_findings.json').then(r => r.ok ? r.json() : null).catch(() => null);
      F = aoi ? aoi.map(x => { const m = /^제(\d+)조(?:의(\d+))?/.exec(x.art || ''); return { ...x, aoi: true, art: m ? m[1] + (m[2] ? '-' + m[2] : '') : x.art }; })
              : await fetch('findings.json').then(r => r.json());
    }
  }
  const noDots = s => String(s || '').trim().replace(/^…+\s*/, '');
  // 채택했는데 최종 수정안이 비어 있으면: 전수조사 항목은 "수정 권고"(고친 구절)를 수정안으로 사용
  const replOf = (f, d) => String(d.final || '').trim() || (f.aoi && f.fix && !/→/.test(f.fix) ? noDots(f.fix) : '');
  async function db() { return window.claude ? claude.use('db') : null; }
  async function decisions() {
    const d = await db(); if (!d) return {};
    const s = await d.collection('decisions').get(); const out = {};
    s.docs.forEach(x => { const v = x.data(); if (v && v.status) out[x.id] = v; });
    return out;
  }
  async function effective(no) {
    const b = await fetch('baseline/' + no + '.json').then(r => r.json());
    const m = Object.fromEntries(b.articles.map(a => [a.id, { ...a }]));
    const d = await db();
    if (d) {
      const s = await d.collection('current/' + no + '/articles').get().catch(() => ({ docs: [] }));
      for (const x of s.docs) { const v = x.data(), o = m[x.id] || { id: x.id };
        m[x.id] = { ...o, id: x.id, kt: v.kt ?? o.kt, ko: v.ko ?? '', en: v.en ?? '', et: v.et ?? o.et, del: !!v.del, upDate: v.koDate || '' }; }
    }
    const cur = d ? await d.doc('current/' + no).get().catch(() => null) : null;
    const curDate = (cur && cur.exists && cur.data().koDate) || '';
    // 번역이 올라온 개정의 개정일만 (기준본 한글 개정일은 영문 미반영일 수 있어 제외)
    const amendDates = [...new Set(Object.values(m).filter(a => 'upDate' in a).map(a => a.upDate || curDate).filter(Boolean))];
    return { reg: b, koDate: curDate || b.koDate, arts: m, amendDates };
  }
  // whitespace-tolerant pattern for an excerpt; a cut-off last word (excerpt truncated) is dropped
  const words = ex => String(ex || '').trim().replace(/…+$/, '').split(/\s+/).filter(Boolean);
  const cutTail = ex => { const w = words(ex); return w.length > 3 && !/[.;:)\]"]$/.test(w[w.length - 1]) && String(ex).length >= 150 ? w.slice(0, -1) : w; };
  const pat = w => w.length ? new RegExp(w.map(reEsc).join('\\s+')) : null;
  const loose = ex => pat(cutTail(ex));
  // replace only the part of the excerpt that the reviewer changed ("최종 수정안" = corrected excerpt)
  function applyRepl(text, ex, repl) {
    const e = String(ex || '').trim().replace(/\s*…+$/, '').trim(), r = String(repl || '').trim().replace(/\s*…+$/, '').trim();
    if (!e || !r) return null;
    if (e.replace(/\s+/g, ' ') === r.replace(/\s+/g, ' ')) return text;   // unchanged
    const start = pat(words(e).slice(0, 12)).exec(text);
    if (!start) return null;
    let p = 0; while (p < e.length && p < r.length && e[p] === r[p]) p++;
    let q = 0; while (q < e.length - p && q < r.length - p && e[e.length - 1 - q] === r[r.length - 1 - q]) q++;
    while (p > 0 && e[p - 1] !== ' ') p--;                          // widen to whole words
    while (q > 0 && e[e.length - q - 1] !== ' ') q--;
    const oldPart = e.slice(p, e.length - q), newPart = r.slice(p, r.length - q);
    if (!oldPart.trim() && !newPart.trim()) return text;               // no change
    const from = start.index, tail = text.slice(from);
    if (oldPart.trim()) {
      const m = pat(words(oldPart)).exec(tail); if (!m) return null;
      applyRepl.last = { old: m[0], new: newPart.trim(), before: text.slice(Math.max(0, from + m.index - 40), from + m.index), after: tail.slice(m.index + m[0].length, m.index + m[0].length + 40) };
      return text.slice(0, from) + tail.slice(0, m.index) + A0 + newPart.trim() + A1 + tail.slice(m.index + m[0].length);
    }
    const before = words(e.slice(0, p)).slice(-6), m = pat(before).exec(tail); if (!m) return null;   // pure insertion
    const at = m.index + m[0].length;
    applyRepl.last = { old: m[0], new: m[0] + ' ' + newPart.trim(), before: text.slice(Math.max(0, from + m.index - 40), from + m.index), after: tail.slice(at, at + 40) };
    return text.slice(0, from) + tail.slice(0, at) + ' ' + A0 + newPart.trim() + A1 + tail.slice(at);
  }
  const arrowPairs = fix => [...String(fix || '').matchAll(/"([^"]+)"\s*→\s*"([^"]+)"/g)].map(m => [m[1], m[2]]);

  // apply decisions to the effective text; returns per-article notes and counts
  function applyAll(no, arts, dec) {
    const st = { applied: 0, pending: 0, open: 0, other: 0 }, notes = {}, ops = {};
    const note = (aid, t) => (notes[aid] = notes[aid] || []).push(t);
    const op = (aid, o) => (ops[aid] = ops[aid] || []).push(o);
    for (const f of F.filter(x => x.no === no)) {
      const d = dec[f.id];
      if (!d) { st.open++; continue; }
      if (d.status !== 'accept') { st.other++; continue; }
      const aid = String(f.art).replace(/^§\s*/, ''), a = arts[aid];
      const repl = replOf(f, d), pairs = arrowPairs(f.fix), re = loose(noDots(f.en));
      let ok = false;
      if (a && a.en) {
        if (repl) { applyRepl.last = null; const t = applyRepl(a.en, noDots(f.en), repl); if (t !== null) { a.en = t; ok = true; if (applyRepl.last) op(aid, { kind: 'applied', ...applyRepl.last, label: `${f.code} ${f.type}` }); } }
        else if (!repl && pairs.length) for (const [x, y] of pairs) if (a.en.includes(x)) { a.en = a.en.split(x).join(A0 + y + A1); ok = true; op(aid, { kind: 'applied', old: x, new: y, all: true, label: `${f.code} ${f.type}` }); }
      }
      if (ok) { st.applied++; note(aid, `[반영] ${f.code} ${f.type}`); }
      else {
        st.pending++;
        if (a && a.en && re && re.test(a.en) && !a.en.includes(P0)) { const mm = re.exec(a.en); op(aid, { kind: 'pending', old: mm[0], new: mm[0], label: `${f.code} ${f.type}` }); a.en = a.en.replace(re, m => P0 + m + P1); }
        note(aid, `[수정 대기] ${f.code} ${f.type} — ${f.fix}${repl ? ' (입력한 수정안의 위치를 영문에서 찾지 못함)' : ''}`);
      }
    }
    return { st, notes, ops };
  }
  async function counts(no) {
    await load(); const dec = await decisions(), st = { applied: 0, pending: 0, open: 0, other: 0 };
    for (const f of F.filter(x => x.no === no)) { const d = dec[f.id]; if (!d) st.open++; else if (d.status !== 'accept') st.other++;
      else if (replOf(f, d) || arrowPairs(f.fix).length) st.applied++; else st.pending++; }
    return st;
  }

  function runs(text, review) {
    const out = []; let cur = '', kind = 0;
    const flush = () => { if (cur) out.push(kind === 1 && review ? { t: cur, color: '0B6E3A', b: true } : kind === 2 && review ? { t: cur, hl: true } : { t: cur }); cur = ''; };
    for (const ch of text) {
      if (ch === A0) { flush(); kind = 1; } else if (ch === A1) { flush(); kind = 0; }
      else if (ch === P0) { flush(); kind = 2; } else if (ch === P1) { flush(); kind = 0; }
      else cur += ch;
    }
    flush(); return out.length ? out : [{ t: '' }];
  }

  let TPL = null;
  async function templates() { if (!TPL) TPL = await fetch('templates/index.json').then(r => r.ok ? r.json() : {}).catch(() => ({})); return TPL; }

  // original-format document: patch the official .docx, changing only the articles that differ
  async function buildFromTemplate(no, how, tplInfo) {
    await load();
    const r = idx.find(x => x.no === no), review = how === 'review';
    const b = await fetch('baseline/' + no + '.json').then(x => x.json());
    const base = Object.fromEntries(b.articles.map(a => [a.id, a]));
    const eff = await effective(no), dec = await decisions();
    const plain = Object.fromEntries(Object.entries(eff.arts).map(([k, v]) => [k, { ...v }]));   // amendments only
    const { st, notes, ops } = applyAll(no, eff.arts, dec);
    const enDate = s => { const m = String(s || '').match(/(\d{4})-(\d{2})-(\d{2})/); return m ? new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }) : s; };
    const plan = [];
    const ids = [...new Set(Object.keys(eff.arts))].sort(cmpId);
    for (const id of ids) {
      const a = plain[id], o = base[id] || {};
      const oldEn = String(o.en || ''), newEn = String(a.en || '');
      const fix = (ops[id] || []).filter(x => x.kind === 'applied' || review);
      if (a.del && !o.del && (o.en || '')) { plan.push({ id, kind: 'deleted', title: a.et }); continue; }
      if (!newEn) continue;
      if (!oldEn) { plan.push({ id, kind: 'new', title: a.et || '', oldLines: [], newLines: newEn.split('\n'), ops: fix, notes: notes[id] }); continue; }
      const same = oldEn.replace(/\s+/g, '') === newEn.replace(/\s+/g, '');
      if (same && !fix.length && !(review && notes[id]) && (a.et || '') === (o.et || '')) continue;
      plan.push({ id, kind: 'edit', title: a.et !== o.et ? a.et : null, oldLines: oldEn.split('\n'), newLines: same ? null : newEn.split('\n'), ops: fix, notes: notes[id] });
    }
    const buf = await fetch('templates/' + no + '.docx').then(x => { if (!x.ok) throw new Error('template'); return x.arrayBuffer(); });
    const { blob, stats } = await KRXREGDOCX.patch(buf, plan, { review, amendDates: eff.amendDates, deletedTitle: id => (eff.arts[id] && eff.arts[id].et) || `[Deleted on ${enDate(eff.koDate)}]` });
    const today = new Date().toISOString().slice(0, 10);
    return { blob, st, stats, name: `${r.regEn} (${review ? '검토본' : '최종본'} ${today}).docx` };
  }

  async function build(no, how) {
    const T = await templates();
    if (T[no] && window.KRXREGDOCX) return buildFromTemplate(no, how, T[no]);
    await load();
    const r = idx.find(x => x.no === no), eff = await effective(no), dec = await decisions();
    const { st, notes } = applyAll(no, eff.arts, dec), review = how === 'review';
    const enDate = s => { const m = String(s || '').match(/(\d{4})-(\d{2})-(\d{2})/); return m ? new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }) : s; };
    const today = new Date().toISOString().slice(0, 10);
    const blocks = [{ h: 1, text: r.regEn },
      { note: `Korean version amended on ${enDate(eff.koDate)}. Rules and Regulations available from this English version do not warrant or assume any liability; only the Korean version shall be deemed authentic.` }];
    if (review) blocks.push({ note: `[검토본 ${today}] 오류 수정 반영 ${st.applied}건(초록 굵은 글씨) · 수정 대기 ${st.pending}건(노란 표시) · 미결정 ${st.open}건 · 보류/기각 ${st.other}건 · 번역 없는 조문은 표시만` });
    let missing = 0;
    for (const a of Object.values(eff.arts).sort((x, y) => cmpId(x.id, y.id))) {
      if (a.del && !a.en) { blocks.push({ p: [{ t: `§${a.id}. ${a.et || '[Deleted]'}`, b: true }] }); continue; }
      if (!a.en) { missing++; if (review) blocks.push({ p: [{ t: `§${a.id}. ${a.et || ''}`, b: true }] }, { p: [{ t: '[번역 없음]', hl: true }] }); continue; }
      blocks.push({ p: [{ t: `§${a.id}. ${a.et || ''}`, b: true }] });
      for (const line of String(a.en).split('\n')) blocks.push({ p: runs(line, review) });
      if (review && notes[a.id]) blocks.push({ note: notes[a.id].join('\n') });
    }
    const blob = await KRXDOCX.build(blocks);
    return { blob, st, missing, name: `${r.regEn} (${how === 'review' ? '검토본' : '최종본'} ${today}).docx` };
  }

  async function refreshStat() {
    if (!sel) { stat = ''; return paint(); }
    stat = '반영 현황 확인 중…'; paint();
    const s = await counts(sel).catch(() => null);
    stat = s ? `채택한 오류 중 문서에 반영 ${s.applied}건 · 수정문이 없어 대기 ${s.pending}건 (검토본에 표시) · 미결정 ${s.open}건 · 보류/기각 ${s.other}건` : '반영 현황을 불러오지 못했습니다';
    paint();
  }
  function paint() { const el = document.getElementById('fin-stat'); if (el) el.textContent = stat + (coverMsg ? ' · ' + coverMsg : ''); }

  function html() {
    if (!idx) { load().then(() => window.KRXHOME && KRXHOME.render()).catch(() => {}); return '<section class=hsec><h3>최종 영문 규정 내려받기</h3><p class=meta>불러오는 중…</p></section>'; }
    const opts = idx.map(r => `<option value="${r.no}" ${sel === r.no ? 'selected' : ''}>${esc(r.regKo)}</option>`).join('');
    return `<section class=hsec><h3>최종 영문 규정 내려받기</h3>
<p class=meta>기준본 영문에 업로드 완료된 개정 번역과 <b>채택한 오류 수정</b>을 반영해 누르는 순간 새로 만듭니다. 결정을 바꾸면 다음 내려받기에 바로 반영됩니다.</p>
<div class=wfrow style="align-items:end"><label>규정<select id=fin-reg><option value="">규정 선택</option>${opts}</select></label>
<label>문서 종류<select id=fin-mode><option value=final ${mode === 'final' ? 'selected' : ''}>최종본 (반영분만, 표시 없음)</option><option value=review ${mode === 'review' ? 'selected' : ''}>검토본 (반영·수정 대기 표시)</option></select></label>
<label>&nbsp;<button class="btn primary" id=fin-docx ${sel && !busy ? '' : 'disabled'}>${busy ? '만드는 중…' : '내려받기 (.docx)'}</button></label></div>
<p class=meta id=fin-stat>${esc(stat + (coverMsg ? ' · ' + coverMsg : ''))}</p><p class=meta>${TPL && sel ? (TPL[sel] ? `원본 양식: ${esc(TPL[sel].file)}` : '원본 파일이 없어 기본 양식으로 만듭니다') : ''}</p></section>`;
  }

  document.addEventListener('change', e => {
    if (e.target.id === 'fin-reg') { templates().then(() => window.KRXHOME && KRXHOME.render()); sel = e.target.value; coverMsg = ''; const b = document.getElementById('fin-docx'); if (b) b.disabled = !sel; refreshStat(); }
    if (e.target.id === 'fin-mode') mode = e.target.value;
  });
  document.addEventListener('click', async e => {
    if (e.target.id !== 'fin-docx' || !sel || busy) return;
    busy = true; e.target.disabled = true; e.target.textContent = '만드는 중…';
    try {
      const { blob, name, stats } = await build(sel, mode);
      const ca = stats && stats.cover && stats.cover.added || [];
      coverMsg = stats && stats.cover ? (ca.length ? `표지 개정 연혁에 추가: ${ca.join(', ')}` : '표지 개정 연혁: 추가할 개정일 없음') : '';
      const dl = window.claude ? await claude.use('downloads') : null;
      if (dl) await dl.save({ filename: name, data: blob });
      else { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500); }
    } catch (err) { console.error(err); alert('문서를 만들지 못했습니다'); }
    busy = false; const b = document.getElementById('fin-docx'); if (b) { b.disabled = !sel; b.textContent = '내려받기 (.docx)'; }
    refreshStat();
  });

  window.KRXFINAL = { html, build, counts };
})();
