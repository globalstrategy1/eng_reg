/* 개정 번역 워크플로: 감지 → 가번역 → 번역 의뢰 → 검수 → 업로드 완료
   db 구조
     updates/{uid}                    개정 사례 (규정 1건의 개정 1회)
     updates/{uid}/articles/{artId}   변경 조문 (koOld, koNew, enOld, draft, final, review …)
     current/{no}                     최신 반영 버전 {bookid, koDate}
     current/{no}/articles/{artId}    업로드 완료 후 갱신된 조문 (기준본 위에 덮어씀)
     meta/job                         매월 자동 확인 기록 */
{
const STEPS = [['detected', '감지'], ['drafted', '가번역'], ['assigned', '번역 의뢰'], ['review', '검수'], ['done', '업로드 완료']];
const STEP_I = Object.fromEntries(STEPS.map((s, i) => [s[0], i]));
const CH = { new: '신설', modified: '개정', deleted: '삭제' };
const SRC = { auto: '자동 감지', manual: '직접 등록', review: '검토 결과', verify: '번역 검증' };
let runningJob = false, A = null, idx = [], updates = {}, cur = null, view = 'list', arts = {}, artUnsub = null, baseCache = {}, ovCache = {}, cfgRules = '', job = null, building = null, drafting = null;
const chain = {};
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// 본문 조문 "13-2", 부칙 조문 "add-2342-4"(부칙 제2342호 제4조) — 부칙은 본문 뒤로 정렬
const sid = x => { const m = String(x).match(/^add-(d?\d+)-(\d+)(?:-(\d+))?$/); return m ? [1e9 + (parseInt(m[1].replace(/^d/, ''), 10) || 0), +m[2], +(m[3] || 0)] : String(x).split('-').map(Number); };
const cmpId = (a, b) => { const x = sid(a), y = sid(b); return x[0] - y[0] || (x[1] || 0) - (y[1] || 0) || (x[2] || 0) - (y[2] || 0); };
const isAdd = id => /^add-/.test(String(id));
const norm = s => String(s || '').replace(/\s+/g, '');
const TOK = s => (s || '').match(/[가-힣A-Za-z0-9.,%]+|\s+|[^\s가-힣A-Za-z0-9]/g) || [];
const artLabel = id => KRXSIN.label(id);
const enLabel = id => KRXSIN.enLabel(id);

function write(path, body, merge) {
  if (!A.db) { A.toast('공유 저장소에 연결되어 있지 않아 저장할 수 없습니다'); return Promise.resolve(false); }
  const run = () => (merge ? A.db.doc(path).update(body) : A.db.doc(path).set(body)).then(() => true, e => {
    if (e && e.code === 'invalid_argument' && merge) return A.db.doc(path).set(body).then(() => true, () => false);
    A.toast(e && e.code === 'quota_exceeded' ? '저장 공간이 가득 찼습니다' : '저장하지 못했습니다'); return false;
  });
  chain[path] = (chain[path] || Promise.resolve()).then(run, run);
  return chain[path];
}

async function baseline(no) {
  if (!baseCache[no]) baseCache[no] = fetch('baseline/' + no + '.json').then(r => r.json());
  return baseCache[no];
}
async function overlay(no, fresh) {
  if (!A.db) return {};
  if (!ovCache[no] || fresh) ovCache[no] = A.db.collection('current/' + no + '/articles').get().then(s => Object.fromEntries(s.docs.map(d => [d.id, d.data()])), () => ({}));
  return ovCache[no];
}
async function effective(no) {
  const b = await baseline(no), o = await overlay(no);
  const m = Object.fromEntries(b.articles.map(a => [a.id, { ...a }]));
  for (const [id, v] of Object.entries(o)) m[id] = { ...(m[id] || { id }), kt: v.kt ?? (m[id] || {}).kt, ko: v.ko ?? '', en: v.en ?? '', et: v.et ?? (m[id] || {}).et, del: !!v.del };
  return { reg: b, arts: Object.values(m).sort((x, y) => cmpId(x.id, y.id)) };
}
function relatedTerms(articles, regulation) {
  const decisions = A.dec();
  const passages = articles.filter(a => a.change !== 'deleted').flatMap(a =>
    [a.kt, a.koNew, ...(a.koFrag || []), ...(a.sinRows || []).map(r => r.n)]
      .filter(Boolean).map(t => t.normalize('NFC')));
  const selected = [];
  for (const term of A.HG || []) {
    const decision = decisions[term.id];
    if (decision?.status !== 'accept' || !decision.choice?.trim()) continue;
    const scopes = (term.regs || '').split(',').map(s => s.trim()).filter(Boolean);
    if (scopes.length && !scopes.includes(regulation)) continue;
    const words = term.ko.trim().normalize('NFC').split(/\s+/);
    const literal = words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[ \\t]*');
    const pattern = new RegExp('(?<![\\p{L}\\p{N}])' + literal +
      '(?:으로부터|에게서|에서|으로|부터|까지|에게|처럼|보다|에는|에도|으로는|와의|과의|은|는|이|가|을|를|의|에|로|와|과|도|만)?(?![\\p{L}\\p{N}])', 'u');
    if (passages.some(p => pattern.test(p))) selected.push({...term, target: decision.choice.trim()});
  }
  return selected;
}
function glossary(articles, regulation) {
  return relatedTerms(articles, regulation).map(g => `- ${g.ko} → ${g.target}`).join('\n') || '(해당 확정 용어 없음)';
}

// ---------- diff (word level) ----------
function diff(a, b) {
  const ops = lcsOps(a, b);
  if (!ops) return `<del>${esc(a)}</del><ins>${esc(b)}</ins>`;
  let out = '', mode = '', buf = '';
  const flush = () => { if (buf) out += mode === '-' ? `<del>${esc(buf)}</del>` : mode === '+' ? `<ins>${esc(buf)}</ins>` : esc(buf); buf = ''; };
  for (const [op, t] of ops) { if (op !== mode) { flush(); mode = op; } buf += t; }
  flush();
  return out.replace(/\n/g, '<br>');
}

// ---------- parse pasted KO text ----------
function parseKo(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n').map(l => l.replace(/ /g, ' ').trim()).filter(Boolean);
  const out = []; let cur = null;
  for (const l of lines) {
    if (/^부\s*칙/.test(l)) break;
    const m = l.match(/^제(\d+)조(?:의(\d+))?\s*\(([^)]*)\)\s*(.*)$/);
    if (m) { cur = { id: m[1] + (m[2] ? '-' + m[2] : ''), title: m[3].trim(), lines: m[4] ? [m[4]] : [] }; out.push(cur); continue; }
    if (cur && !/^제\d+(편|장|절|관)\s/.test(l)) cur.lines.push(l);
  }
  return out.map(a => ({ id: a.id, title: a.title, ko: a.lines.join('\n'), deleted: /^삭제/.test(a.title) || /^삭제\s*</.test(a.lines.join(' ')) }));
}
async function compare(no, newArts) {
  const { arts: old } = await effective(no);
  const om = Object.fromEntries(old.filter(a => a.ko).map(a => [a.id, a])), nm = Object.fromEntries(newArts.map(a => [a.id, a]));
  const ch = [];
  for (const a of newArts) {
    const o = om[a.id];
    if (!o || o.del) { if (!a.deleted) ch.push({ id: a.id, change: 'new', kt: a.title, koOld: o ? o.ko : '', koNew: a.ko, enOld: o ? o.en : '', et: o ? o.et : '' }); }
    else if (a.deleted && !o.del) ch.push({ id: a.id, change: 'deleted', kt: o.kt, koOld: o.ko, koNew: a.ko, enOld: o.en, et: o.et });
    else if (norm(a.ko) !== norm(o.ko)) ch.push({ id: a.id, change: 'modified', kt: a.title || o.kt, koOld: o.ko, koNew: a.ko, enOld: o.en, et: o.et });
  }
  return { changes: ch.sort((x, y) => cmpId(x.id, y.id)), same: newArts.length - ch.length, parsed: newArts.length };
}
async function createCase(meta, changes) {
  const uid = meta.uid || ('u-' + meta.no + '-' + (meta.bookid || Date.now().toString(36)));
  const counts = { new: 0, modified: 0, deleted: 0, byul: (meta.byul || []).length }; changes.forEach(c => counts[c.change]++);
  const body = { no: meta.no, regKo: meta.regKo, regEn: meta.regEn, bookid: meta.bookid || '', koDate: meta.koDate || '', startDate: meta.startDate || '', prevKoDate: meta.prevKoDate || '', source: meta.source, status: 'detected', counts, translator: '', reviewer: null, due: '', note: meta.note || '', byul: meta.byul || [], aiModel: meta.aiModel || null, createdAt: new Date().toISOString(), createdBy: A.me || null };
  if (!(await write('updates/' + uid, body))) return null;
  for (const c of changes) await write(`updates/${uid}/articles/${c.id}`, { ...c, draft: '', draftTitle: '', draftBy: '', final: '', finalTitle: '', review: null, note: '', updatedAt: new Date().toISOString() });
  return uid;
}

// ---------- draft via Claude ----------
async function draft(uid, a) {
  const s = await claude.use('sample');
  if (!s) { A.toast('이 화면에서는 가번역을 생성할 수 없습니다'); return false; }
  const u = updates[uid];
  const prompt = `${cfgRules}\n\n## 이 조문에 적용할 확정 용어집\n${glossary([a], u.regKo)}\n\n## 작업\n규정: ${u.regKo} (${u.regEn})\n조문: ${artLabel(a.id)} (${enLabel(a.id)}), 변경 구분: ${CH[a.change]}\n\n### 국문 (개정 전)\n${a.koOld || '(없음: 신설 조문)'}\n\n### 국문 (개정 후)\n${a.koNew}\n\n### 기존 영문 번역\n${a.et ? enLabel(a.id) + '. ' + a.et + '\n' : ''}${a.enOld || '(없음)'}\n\n위 규칙에 따라 개정 후 국문의 영문 번역을 만들어라. 기존 영문 번역에서 국문이 바뀌지 않은 부분은 그대로 유지한다. JSON 하나로만 답하라: {"title": "영문 조 제목(§ 번호 제외)", "text": "영문 본문"}`;
  try {
    const r = await s.json(prompt, { modelTier: 'default', cache: false });
    if (!r || typeof r.text !== 'string') throw { code: 'invalid_json' };
    await write(`updates/${uid}/articles/${a.id}`, { draft: r.text, draftTitle: String(r.title || ''), draftBy: 'page', draftAt: new Date().toISOString() }, true);
    return true;
  } catch (e) {
    A.toast(e && e.code === 'not_granted' ? '가번역 기능 사용이 허용되지 않았습니다' : e && e.code === 'rate_limited' ? '요청이 많아 잠시 후 다시 시도해 주세요' : '가번역을 만들지 못했습니다');
    return false;
  }
}

// ---------- exports ----------
async function save(filename, data) {
  const dl = await claude.use('downloads');
  if (!dl) { A.toast('이 화면에서는 파일을 저장할 수 없습니다'); return; }
  try { await dl.save({ filename, data }); } catch (e) { if (e && e.code !== 'declined') A.toast('파일을 저장하지 못했습니다'); }
}
function caseArts() { return Object.values(arts).sort((x, y) => cmpId(x.id, y.id)); }
async function exportBrief(uid) {
  const u = updates[uid], list = caseArts();
  let md = `# 번역 의뢰서: ${u.regKo}\n\n- 영문 명칭: ${u.regEn}\n- 국문 개정일: ${u.koDate || '-'}${u.startDate ? ` (시행 ${u.startDate})` : ''}\n- 변경 조문: 신설 ${u.counts.new} · 개정 ${u.counts.modified} · 삭제 ${u.counts.deleted}\n- 번역 담당: ${u.translator || '-'}\n- 기한: ${u.due || '-'}${(u.byul || []).length ? `\n\n## 번역할 별표\n\n${u.byul.map(x => `- ${x.label.split('<')[0].trim()} (${CH[x.change] || ''})`).join('\n')}` : ''}\n\n## 번역 규칙\n\n${cfgRules.replace(/^# .*\n/, '')}\n\n## 이 조문에 적용할 확정 용어집\n\n${glossary(list, u.regKo)}\n\n## 조문\n`;
  for (const a of list) {
    md += `\n### ${artLabel(a.id)}${a.kt ? `(${a.kt})` : ''} · ${CH[a.change]}\n\n**국문 (개정 후)**\n\n${a.koNew || '-'}\n\n**국문 (개정 전)**\n\n${a.koOld || '(없음)'}\n\n**기존 영문**\n\n${a.et ? enLabel(a.id) + '. ' + a.et + '\n\n' : ''}${a.enOld || '(없음)'}\n\n**가번역**\n\n${a.draftTitle ? enLabel(a.id) + '. ' + a.draftTitle + '\n\n' : ''}${a.draft || '(아직 없음)'}\n`;
  }
  await save(`번역의뢰서_${u.regKo}_${u.koDate || ''}.md`, md);
}
async function fullText(uid) {
  const u = updates[uid], { arts: base } = await effective(u.no), ch = Object.fromEntries(caseArts().map(a => [a.id, a]));
  const ids = [...new Set(base.map(a => a.id).concat(Object.keys(ch)))].sort(cmpId);
  const parts = [], todo = [];
  const enDate = d => { const m = String(d || '').match(/(\d{4})-(\d{2})-(\d{2})/); return m ? new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }) : d; };
  for (const id of ids) {
    const b = base.find(x => x.id === id) || {}, c = ch[id];
    if (c && c.change === 'deleted') { parts.push({ id, title: `[Deleted on ${enDate(u.koDate)}]`, text: '' }); continue; }
    if (c) { const t = c.final || c.draft; if (!c.final) todo.push(id); parts.push({ id, title: c.finalTitle || c.draftTitle || c.et || b.et || '', text: t || '(번역 없음)' }); continue; }
    if (b.del && !b.en) continue;
    if (!b.en) { if (b.ko) todo.push(id); parts.push({ id, title: b.et || '', text: b.en || '(번역 없음)' }); continue; }
    parts.push({ id, title: b.et || '', text: b.en });
  }
  return { u, parts, todo };
}
async function exportFull(uid, fmt) {
  const { u, parts, todo } = await fullText(uid);
  const head = `${u.regEn}\n\nKorean version amended on ${u.koDate}. Only the Korean version shall be deemed authentic.`;
  if (fmt === 'md') {
    const md = `# ${u.regEn}\n\n_Korean version amended on ${u.koDate}. Rules and Regulations available from this English version do not warrant or assume any liability; only the Korean version shall be deemed authentic._\n\n` + parts.map(p => `## §${p.id}. ${p.title}\n\n${p.text}`).join('\n\n') + '\n';
    await save(`${u.regEn}_${u.koDate}.md`, md);
  } else {
    const h = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(u.regEn)}</title><style>body{font:11pt/1.55 'Times New Roman',serif;max-width:46em;margin:2.5em auto;padding:0 1.5em;color:#111}h1{font-size:18pt;text-align:center}h2{font-size:12pt;color:#1a4fa0;margin:1.6em 0 .4em}p{margin:.35em 0;white-space:pre-wrap}.n{font-style:italic;text-align:center;color:#444}</style></head><body><h1>${esc(u.regEn)}</h1><p class=n>Korean version amended on ${esc(u.koDate)}. Only the Korean version shall be deemed authentic.</p>` + parts.map(p => `<h2>§${esc(p.id)}. ${esc(p.title)}</h2>${p.text ? `<p>${esc(p.text)}</p>` : ''}`).join('') + '</body></html>';
    await save(`${u.regEn}_${u.koDate}.html`, h);
  }
  if (todo.length) A.toast(`최종 번역이 없는 조문 ${todo.length}개는 가번역 또는 "(번역 없음)"으로 들어갔습니다`);
}

// ---------- token ops (LCS) ----------
function lcsOps(a, b) {
  const X = TOK(a), Y = TOK(b);
  let p = 0; while (p < X.length && p < Y.length && X[p] === Y[p]) p++;
  let q = 0; while (q < X.length - p && q < Y.length - p && X[X.length - 1 - q] === Y[Y.length - 1 - q]) q++;
  const pre = Y.slice(0, p).map(t => ['=', t]), suf = Y.slice(Y.length - q).map(t => ['=', t]);
  const mid = lcsCore(X.slice(p, X.length - q), Y.slice(p, Y.length - q));
  return mid ? pre.concat(mid, suf) : null;
}
function lcsCore(x, y) {
  const n = x.length, m = y.length;
  if (n * m > 6e6) return null;
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const ops = []; let i = 0, j = 0;
  while (i < n && j < m) { if (x[i] === y[j]) { ops.push(['=', y[j]]); i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) { ops.push(['-', x[i]]); i++; } else { ops.push(['+', y[j]]); j++; } }
  while (i < n) ops.push(['-', x[i++]]); while (j < m) ops.push(['+', y[j++]]);
  return ops;
}

// ---------- vendor docx ----------
const MARK = '번역문 작성란';
function hlPairs(flat) { const p = []; for (let i = 0; i + 1 < (flat || []).length; i += 2) p.push([flat[i], flat[i + 1]]); return p; }
function splitVendor(paras) {
  let st = -1; paras.forEach((p, i) => { if (p.text.trim().startsWith(MARK)) st = i; });
  const ps = st >= 0 ? paras.slice(st + 1) : paras;
  const out = []; let c = null;
  const pack = a => {
    let text = '', hl = [];
    a.paras.forEach((p, i) => { if (i) text += '\n'; for (const r of p.runs) { const s = text.length; text += r.t; if ((r.hl || r.ins) && r.t.trim()) hl.push([s, text.length]); } });
    const t = text.replace(/\s+$/, '');
    const m = []; for (const r of hl.map(([s, e]) => [s, Math.min(e, t.length)]).filter(([s, e]) => e > s)) { const l = m[m.length - 1]; if (l && r[0] <= l[1] + 1) l[1] = Math.max(l[1], r[1]); else m.push(r); }
    return { id: a.id, title: a.title, text: t, hl: m, ...(a.add ? { add: a.add } : {}) };
  };
  // 부칙: "ADDENDA" 다음 머리글의 개정번호(없으면 날짜)로 구분 → add-2342-4 / add-d20250709-4
  let supplement = '', head = null, expectHead = false;
  for (const p of ps) {
    const tx = p.text.trim();
    if (/^(?:ADDENDA|ADDENDUM|SUPPLEMENTARY PROVISIONS)\b/i.test(tx) && tx.length < 200) {
      head = KRXSIN.enAddHead(tx); supplement = head.key || 'unknown'; expectHead = !head.key; c = null; continue;
    }
    if (expectHead && tx) {
      expectHead = false;
      if (/^\(.*\)$|^Regulation No\./i.test(tx) && tx.length < 200) { head = KRXSIN.enAddHead(tx); supplement = head.key || 'unknown'; c = null; continue; }
    }
    if (supplement && /^\(Regulation No\.\s*\d+/i.test(tx)) { head = KRXSIN.enAddHead(tx); supplement = head.key; c = null; continue; }
    const mm = p.text.match(/^\s*§\s?(\d+)(?:-(\d+))?(?:\.\s*|\s+)(?=[A-Z\[(]|$)(.*)$/);
    if (mm && p.text.trim().length < 220) { c = { id: (supplement ? 'add-' + supplement + '-' : '') + mm[1] + (mm[2] ? '-' + mm[2] : ''), title: mm[3].trim(), paras: [], ...(supplement ? { add: { no: head.no, date: head.date } } : {}) }; out.push(c); continue; }
    if (c) c.paras.push(p);
  }
  return { arts: out.map(pack), whole: pack({ id: '', title: '', paras: ps.filter(p => p.text.trim()) }) };
}
async function upload(file) {
  if (!/\.docx$/i.test(file.name)) { A.toast('.docx 파일만 올릴 수 있습니다'); return; }
  let paras; try { paras = await KRXDOCX.read(file); } catch (e) { A.toast('문서를 읽지 못했습니다. Word(.docx) 파일인지 확인해 주세요'); return; }
  const { arts: va, whole } = splitVendor(paras), list = caseArts(), need = list.filter(a => a.change !== 'deleted');
  const byDate = KRXSIN.alignAddenda(va, list).filter(m => m.why === 'date').map(m => m.to);
  if (!va.length && need.length === 1 && whole.text) va.push({ ...whole, id: need[0].id });
  const ids = new Set(list.map(a => a.id)), now = new Date().toISOString();
  let n = 0;
  for (const v of va) if (ids.has(v.id)) { await write(`updates/${cur}/articles/${v.id}`, { vendorText: v.text, vendorTitle: v.title, vendorHl: v.hl.flat(), vendorFile: file.name, vendorAt: now, vendorBy: A.me || null }, true); n++; }
  const missing = need.filter(a => !va.some(v => v.id === a.id)).map(a => a.id), extra = va.filter(v => !ids.has(v.id)).map(v => v.id);
  const patch = { vendorFile: file.name, vendorAt: now, vendorMissing: missing, vendorExtra: extra, vendorAddByDate: byDate };
  if (stepIdx(updates[cur]) < 3) patch.status = 'review';
  await write('updates/' + cur, patch, true);
  A.toast(n ? `번역본에서 ${n}개 조문을 읽었습니다${missing.length ? `, ${missing.length}개는 찾지 못했습니다` : ''}` : '번역본에서 "§번호. 제목" 형식의 조문을 찾지 못했습니다');
}

// ---------- consistency checks ----------
const KO_PAT = { ge: /이상(?!거래|급등|급락|매매|징후|호가|시세|과열|변동|유무|여부|현상|발생|주문|이\s*있|이\s*없|한|을\s*발견|이\s*생)/g, le: /(?<![(（])(?<!부득)(?<!소수점\s?)이하(?!\s*(?:같다|이\s|"|“|「|'|‘|이\s*항|이\s*조|이\s*호|이\s*목|생략|제\s*\d|[가-힣]{0,12}에서\s*같다|같은|별표|그\s|해당\s|각\s))/g, gt: /초과/g, lt: /미만/g };
const EN_PAT = { ge: /\bor (?:more|greater|higher|above|over|longer|larger|later)\b|\bnot less than\b|\bat least\b|\b(?:greater|more|higher|larger) than or equal to\b|\bequal to or (?:greater|more|higher|larger) than\b|\bno less than\b|\bnot lower than\b|\bminimum of\b|\bor exceed/gi, le: /\bor (?:less|lower|below|fewer|shorter|under|earlier)\b|\bnot more than\b|\bnot exceeding\b|\bno more than\b|\bat most\b|\b(?:less|lower) than or equal to\b|\bequal to or (?:less|lower) than\b|\bdo(?:es)? not exceed\b|\bup to\b|\bmaximum of\b|\bnot higher than\b|\bwithin\b/gi, gt: /\bexceed(?:s|ing|ed)?\b|\bin excess of\b|\b(?:more|greater|higher|larger|longer) than\b|\bover\b|\babove\b/gi, lt: /\b(?:less|lower|fewer|shorter|smaller) than\b|\bbelow\b|\bunder\b|\bshort of\b|\bfalls? short\b/gi };
const LBL = { ge: '이상', le: '이하', gt: '초과', lt: '미만' }, ENL = { ge: 'or more / not less than', le: 'or less / not more than', gt: 'more than / exceeding', lt: 'less than / below' };
const MON = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function cnt(re, s) { re.lastIndex = 0; return (String(s).match(re) || []).length; }
function pctKo(t) { const s = new Set(); t = t.replace(/(\d)\.\s(\d)/g, '$1.$2'); for (const m of t.matchAll(/(\d+(?:\.\d+)?)\s*(?:%|퍼센트)/g)) s.add(+m[1]); for (const m of t.matchAll(/(\d+)\s*분의\s*(\d+(?:\.\d+)?)(?!\s*초)/g)) if (+m[1] && !['1000', '10000'].includes(m[1])) s.add(Math.round(m[2] / m[1] * 1e6) / 1e4); return s; }
function pctEn(t) { const s = new Set(); t = t.replace(/\b[A-Za-z\-]+\s*\((\d[\d,.]*)\)/g, ' $1 '); for (const m of t.matchAll(/(\d+(?:\.\d+)?)\s*(?:%|percent|per cent)/gi)) s.add(+m[1]); for (const m of t.matchAll(/(\d+(?:\.\d+)?)\s*\/\s*(\d+)/g)) if (+m[2]) s.add(Math.round(m[1] / m[2] * 1e6) / 1e4); for (const m of t.matchAll(/\b(0\.\d+)\b/g)) s.add(Math.round(m[1] * 1e6) / 1e4); for (const m of t.matchAll(/(\d+(?:\.\d+)?)\s*basis points?/gi)) s.add(m[1] / 100); if (/\bhalf\b|\bmajority\b/i.test(t)) s.add(50); if (/¼/.test(t)) s.add(25); if (/\bzero\b/i.test(t)) s.add(0); return s; }
// 오류 분류(분류체계 A1~F2)로 자동 검토 메시지를 태그
const TAX_LEGEND = 'F1 개정 미반영: 국문이 개정(신설·삭제·변경)됐는데 영문이 이전 판에 머물러 조문 구성이나 내용이 다름. 삭제된 구 조문·구 참조가 남은 경우\nF2 조문 번역 누락: 같은 개정판인데 국문 조문(또는 항 전체)이 영문에 없음\nA1 경계·비교 표현 오역: 이상·이하·초과·미만·이내·범위내·까지 등 경계값 포함 여부가 바뀜 (≥ ↔ >, ≤ ↔ <)\nA2 수치·금액·기간·날짜·통화 오류: 숫자, 금액 단위, 일수·기간, 비율, 날짜·연도, 통화 표기가 국문과 다르거나 문장 안에서 서로 충돌\nA3 긍정·부정·포함·제외·방향 반전: 포함↔제외, 소유한↔소유하지 아니한, 산입↔불산입, 상승↔하락처럼 극성이나 방향이 뒤집힘\nA4 대상·주체·객체 오류: 규율 대상이 다른 것으로 바뀜 (ETN→ELW, 매수호가→매도호가, 금액→수량)\nA5 의미 범위·관계 왜곡: 대상은 맞으나 범위가 좁아지거나 넓어짐, 병렬·종속 관계나 적용 범위가 달라짐, 법률 효과가 다른 비슷한 표현 사용 (증권→s\nA6 의무·재량·금지 강도 변경: ~하여야 한다·할 수 없다·한다(의무)가 should·may·should not 등으로 약해지거나 반대로 강해짐\nA7 원문에 없는 내용 추가: 국문에 없는 요건·조건·대상·설명을 덧붙임 (위탁자 동의 추가, "quantity or amount" 추가)\nA8 원문 내용 누락: 조문 안의 단어·구·목록 항목·단서가 빠짐 (코넥스시장 누락). 조문 전체 누락은 F, 인용 누락은 B4\nB1 조 번호 오기: 인용한 조 번호가 다름. 다른 법령·규정의 조 번호 포함 (§89→§39, 제8조의2→§84-2, 「상법」 제461조→46, \nB2 항·호·목 지정 오기: 조는 맞으나 항·호·목 번호나 글자가 다르거나 단위가 바뀜 (마목→(d), §113(2)→(1), 호→항, 전체 조→제2항)\nB3 인용 표기 형식 오류: 번호는 맞지만 표기 방식이 틀려 다르게 읽힘 (제N조의M→§N(M), 165-11(1)→165(11)1, 제18조제2항 제4·\nB4 인용 누락·불완전: 국문의 근거조항·인용 항/목이 영문에서 빠지거나 일부만 남음 ("제1항에 따라" 누락, 다목 누락)\nC1 부적절한 용어 선택: 틀리거나 오해를 부르는 용어 (위탁증거금→good faith deposit, 레포 환매→redemption, 분할납부→spli\nC2 용어 불일치(혼용): 같은 국문 용어를 규정 안이나 규정 사이에서 여러 영문으로 씀 (미수령: unreceived/not yet received/u\nC3 정의 용어 미사용·구분 상실: §2 정의 용어를 본문에서 다르게 쓰거나, 서로 다른 정의 용어를 하나의 영문으로 합침 (자회사·종속회사→subsidiary)\nC4 고유명칭 오류: 규정명·기관명·위원회명·문서명 표기 오류 (…Regulations 복수형, Commission/Committee, 부칙에서 R\nD1 조문 번호 체계 오기: 조문 자체의 항·호·목 번호가 중복·누락·순서 오류 ((4)가 반복, 호가 모두 4.)\nD2 표기 형식 오류: 조 제목 형식(§N. 마침표), 개정일 표기, 따옴표·괄호 짝, 레이아웃\nE1 문법 오류: 관사(a/an), 수 일치, 중복 단어, 시제\nE2 어색한 표현·문체: 뜻은 통하나 부자연스럽거나 법령 문체에 맞지 않음 ("it deems difficult", "the financial reso\nE3 철자·오탈자: 철자 오류, 잘린 단어, 오타 (litters, liquidly)';
function codeOf(msg) {
  const R = [[/하이라이트|지운 부분|기존 번역과 같|기존 번역과 달라|바뀌지 않은/, '검수'], [/"이상"|"이하"|"초과"|"미만"|계열\(/, 'A1'], [/비율|수치|숫자/, 'A2'], [/§\d+\(\d+\)"|로 적었습니다/, 'B3'], [/인용한 제\d+조|인용이 영문에 없|인용한 제/, 'B4'], [/조문이 없습니다|항이 없습니다|남아 있습니다/, 'F2'], [/개정·신설일|날짜/, 'D2'], [/항 개수|호 개수/, 'D1'], [/^용어/, 'C2'], [/관사/, 'E1'], [/deems|"\$"/, 'E2']];
  for (const [re, c] of R) if (re.test(msg)) return c;
  return '';
}
function kw(g) { return g.ko.replace(/\s*\(.*$/, '').replace(/\(.*$/, '').trim(); }

function analyze(a, regulation) {
  const iss = [], v = a.vendorText || '', ko = a.koNew || '', base = a.change === 'modified' ? (a.enOld || '') : '';
  const add = (lv, msg) => iss.push({ lv, msg, code: codeOf(msg) });
  const res = { iss, ins: null };
  if (a.change === 'deleted') return res;
  if (!v) { add('상', '번역본에 이 조문이 없습니다'); return res; }
  // highlight vs real change
  const hl = hlPairs(a.vendorHl);
  const inHl = (s, e) => hl.some(([x, y]) => s < y && e > x);
  if (base) {
    if (norm(base) === norm(v)) add('상', '국문이 바뀌었는데 영문은 기존 번역과 같습니다');
    const ops = lcsOps(base, v);
    if (ops) {
      let pos = 0; const ins = [], segs = []; let run = null, dels = 0, delRun = false;
      for (const [op, t] of ops) {
        if (op === '+') { if (t.trim()) ins.push([pos, pos + t.length]); if (!run) run = [pos, pos]; run[1] = pos + t.length; pos += t.length; }
        else { if (run) { segs.push(run); run = null; } if (op === '=') pos += t.length; }
        if (op === '-' && t.trim()) { if (!delRun) { dels++; delRun = true; } } else if (op !== '-') delRun = false;
      }
      if (run) segs.push(run);
      for (let k = segs.length - 1; k > 0; k--) if (!v.slice(segs[k - 1][1], segs[k][0]).trim()) { segs[k - 1][1] = segs[k][1]; segs.splice(k, 1); }
      res.ins = ins;
      const unhl = segs.filter(([s, e]) => v.slice(s, e).trim() && !inHl(s, e));
      if (unhl.length) add('중', `하이라이트 없이 바뀐 부분 ${unhl.length}곳: ` + unhl.slice(0, 3).map(([s, e]) => `"${v.slice(s, e).trim().slice(0, 40)}"`).join(', ') + (unhl.length > 3 ? ' 외' : ''));
      const same = hl.filter(([s, e]) => !ins.some(([x, y]) => s < y && e > x) && v.slice(s, e).trim().length > 2);
      if (same.length) add('하', `기존 영문과 같은데 하이라이트된 부분 ${same.length}곳`);
      if (dels) add('하', `기존 영문에서 지운 부분 ${dels}곳 (지운 글자는 하이라이트로 표시할 수 없으니 "기존 영문 대비 비교"에서 확인)`);
    }
  } else if (a.change === 'new' && !hl.length) { /* 신설 조문은 전체가 새 내용 */ }
  // thresholds
  const k = {}, e = {}; let vv = v.toLowerCase();
  for (const key in KO_PAT) k[key] = cnt(KO_PAT[key], ko);
  for (const key of ['ge', 'le']) { e[key] = cnt(EN_PAT[key], vv); vv = vv.replace(EN_PAT[key], ' '); }
  for (const key of ['gt', 'lt']) e[key] = cnt(EN_PAT[key], vv);
  for (const [i, x] of [['ge', 'gt'], ['gt', 'ge'], ['le', 'lt'], ['lt', 'le']]) if (k[i] > e[i] && e[x] > k[x]) add('상', `국문 "${LBL[i]}" ${k[i]}회인데 영문은 "${LBL[x]}" 계열(${ENL[x]})로 옮겨진 것으로 보입니다. "${ENL[i]}"로 옮겨야 합니다`);
  // percentages
  const kp = pctKo(ko), ep = pctEn(v);
  const mp = [...kp].filter(p => ![...ep].some(q => Math.abs(p - q) < 0.01));
  if (mp.length) add('상', `국문 비율 ${mp.join('%, ')}%가 영문에서 확인되지 않습니다`);
  // article references
  for (const m of new Set([...ko.matchAll(/제(\d+)조의(\d+)/g)].map(m => m[1] + '-' + m[2]))) {
    const [x, y] = m.split('-');
    if (new RegExp('§\\s?' + x + '-' + y + '(?!\\d)').test(v)) continue;
    if (new RegExp('§\\s?' + x + '\\(' + y + '\\)').test(v) && !new RegExp('제' + x + '조제' + y + '항').test(ko)) add('상', `제${x}조의${y}를 "§${x}(${y})"(제${x}조 제${y}항)로 적었습니다. §${x}-${y}로 고쳐야 합니다`);
    else add('중', `국문이 인용한 제${x}조의${y}(§${x}-${y})가 영문에 없습니다`);
  }
  const arts = new Set([...ko.replace(/제\d+조의\d+/g, ' ').matchAll(/제(\d+)조/g)].map(m => m[1]));
  const miss = [...arts].filter(n => !new RegExp('(?:§\\s?|Articles?\\s+|[,&]\\s*|and\\s+|through\\s+)' + n + '(?![\\d-])').test(v));
  if (miss.length) add('중', `국문이 인용한 제${miss.join('조, 제')}조가 영문에 보이지 않습니다`);
  const kh = new Set([...ko.replace(/제\d+조(?:의\d+)?\s*제\d+항(?:\s*(?:부터|및|ㆍ|·|,|또는|내지|과|와)\s*제\d+항)*/g, ' ').replace(/같은\s*조\s*제\d+항/g, ' ').matchAll(/(?<!조)제(\d+)항/g)].map(m => m[1]));
  const eh = new Set([...v.matchAll(/(?:[Pp]aragraphs?|[Pp]aras?\.)((?:\s*(?:,|and|or|through|to|&|~)?\s*\(\d+\))+)/g)].flatMap(m => [...m[1].matchAll(/\((\d+)\)/g)].map(x => x[1])));
  for (const m of v.matchAll(/\((\d+)\)\]?\s*(?:through|to|~)\s*\(?(\d+)\)/g)) for (let i = +m[1]; i <= +m[2]; i++) eh.add(String(i));
  const hm = [...kh].filter(x => !eh.has(x));
  if (hm.length) add('중', `국문의 "제${hm.join('항, 제')}항" 인용이 영문에 없습니다 (paragraph (${hm.join('), (')}))`);
  // amendment dates
  const kd = [...new Set([...ko.matchAll(/(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\.?/g)].map(m => `${MON[+m[2] - 1]} ${+m[3]}, ${m[1]}`))];
  const dm = kd.filter(d => !v.includes(d));
  if (dm.length) add('중', `국문 개정·신설일 ${dm.join('; ')}이(가) 영문에 없습니다`);
  // structure
  const kn = (ko.match(/^[①-⑳㉑-㉟]/gm) || []).length, en = (v.match(/^\s*\(\d+\)\s/gm) || []).length;
  if (kn && en !== kn) add('중', `항 개수가 다릅니다: 국문 ${kn}개, 영문 ${en}개`);
  const ks = (ko.match(/^\d+(?:의\d+)?\.\s/gm) || []).length, es = (v.match(/^\s*\d+(?:-\d+)?\.\s/gm) || []).length;
  if (ks && es !== ks) add('하', `호 개수가 다릅니다: 국문 ${ks}개, 영문 ${es}개`);
  // glossary
  for (const g of relatedTerms([a], regulation)) {
    const target = g.target;
    for (const x of g.vars.filter(z => z.avoid && !/\(단독\)/.test(z.v))) {
      const term = x.v.replace(/\s*\(.*\)$/, '');
      if (target.toLowerCase().includes(term.toLowerCase())) continue;
      if (new RegExp('\\b' + term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(v)) add(g.pri === '상' ? '상' : '중', `용어: "${g.ko}"는 "${target}"로 통일합니다 (번역본: "${term}")`);
    }
  }
  // style
  for (const m of v.matchAll(/\ba (ETNs?|ELWs?|ETFs?|(?!one\b|once\b)[aeio][a-z]{3,})\b/g)) add('하', `관사: "a ${m[1]}" → "an ${m[1]}"`);
  for (const m of v.matchAll(/\ban ((?!hour|honest|honou?r|heir)[b-df-gj-np-tv-z][a-z]{2,})\b/g)) add('하', `관사: "an ${m[1]}" → "a ${m[1]}"`);
  if (/\bit deems difficult|\bExchange deems difficult/.test(v)) add('하', '"deems difficult" → "it is deemed difficult" / "deems it difficult"');
  if (/\[\$\s?\d/.test(v)) add('하', '"$" 기호를 "§"로 고쳐야 합니다');
  return res;
}
function vendorHtml(a, res) {
  const v = a.vendorText || '', hl = hlPairs(a.vendorHl), ins = (res && res.ins) || [];
  const cls = new Array(v.length).fill(0);
  hl.forEach(([s, e]) => { for (let i = s; i < e && i < v.length; i++) cls[i] |= 1; });
  ins.forEach(([s, e]) => { for (let i = s; i < e && i < v.length; i++) cls[i] |= 2; });
  let h = '', i = 0;
  while (i < v.length) { let j = i; while (j < v.length && cls[j] === cls[i]) j++; const t = esc(v.slice(i, j)).replace(/\n/g, '<br>'); const c = cls[i]; h += c === 0 ? t : c === 1 ? `<span class=vhs>${t}</span>` : c === 2 ? `<span class=vnh>${t}</span>` : `<span class=vh>${t}</span>`; i = j; }
  return h;
}
function sevCount(list) { const c = { 상: 0, 중: 0, 하: 0 }; list.forEach(x => c[x.lv]++); return c; }

// ---------- 신·구조문대비표 ----------
const CIRC = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳㉑㉒㉓㉔㉕㉖㉗㉘㉙㉚㉛㉜㉝㉞㉟';
const RE_SAME = /\(\s*(?:생\s*략|현\s*행\s*과\s*같\s*음)\s*\)/g, RE_NEW = /<\s*신\s*설\s*>/, RE_DEL = /<\s*삭\s*제\s*>|^\s*삭\s*제\s*$/;
const RE_HEAD = /^\s*제\s*(\d+)\s*조(?:\s*의\s*(\d+))?\s*(?:\(([^)]*)\))?/;
function cleanCell(s) { return String(s || '').replace(/ /g, ' ').replace(/[ \t]+/g, ' ').trim(); }
function fragsOf(cell) {
  const s = cleanCell(cell); if (!s || RE_NEW.test(s) || RE_DEL.test(s)) return [];
  return s.replace(RE_SAME, ' ').split(/-{2,}|―{2,}|─{2,}/).map(x => x.replace(RE_HEAD, '').replace(new RegExp('^\\s*(?:[' + CIRC + ']\\s*(?:[·∼~,]\\s*[' + CIRC + ']\\s*)*|\\d+(?:의\\d+)?\\.\\s*(?:[∼~]\\s*\\d+\\.)?|[가-하]\\.)'), '').replace(/[.,·\s]+$/, '').trim()).filter(x => /[가-힣A-Za-z0-9]/.test(x));
}
function parseSin(blocks) { return KRXSIN.parse(blocks).arts; } // 분석은 sinparse.js
function sinHtml(rows) {
  const fmt = s => esc(s).replace(/(-{2,}|―{2,})/g, '<span class=same>$1</span>').replace(/(\(\s*(?:생\s*략|현\s*행\s*과\s*같\s*음)\s*\)|&lt;\s*신\s*설\s*&gt;|&lt;\s*삭\s*제\s*&gt;)/g, '<span class=same>$1</span>');
  const nfmt = s => { if (RE_NEW.test(s) || RE_DEL.test(s)) return fmt(s); const e = esc(s); return e.split(/(-{2,}|―{2,}|\(\s*(?:생\s*략|현\s*행\s*과\s*같\s*음)\s*\))/).map((x, i) => i % 2 ? `<span class=same>${x}</span>` : (x.replace(RE_HEAD, '').trim() && /[가-힣A-Za-z0-9]/.test(x.replace(new RegExp('^\\s*[' + CIRC + ']'), '').replace(/^\s*\d+\.\s*/, '')) && !RE_HEAD.test(x) ? `<mark class=kchg>${x}</mark>` : x)).join(''); };
  return `<div class=sint><div class=sinh><span>현행</span><span>개정</span></div>${rows.map(r => `<div class=sinr><div>${fmt(r.o)}</div><div>${RE_NEW.test(r.o) ? `<mark class=kchg>${esc(r.n)}</mark>` : nfmt(r.n)}</div></div>`).join('')}</div>`;
}
function regFromName(name) {
  const n = norm(String(name || '').replace(/\.[^.]+$/, '').replace(/[_\-·()\[\]]/g, ''));
  let best = null; for (const r of idx) if (!r.skipContent && n.includes(norm(r.regKo)) && (!best || norm(r.regKo).length > norm(best.regKo).length)) best = r;
  return best ? best.no : '';
}
function guessReg(arts) {
  let best = null, bestScore = 0;
  const pieces = a => a.rows.flatMap(r => [r.o, ...fragsOf(r.n)]).map(x => norm(String(x).replace(RE_SAME, '').replace(RE_HEAD, '').replace(new RegExp('^[' + CIRC + ']'), ''))).filter(x => x.length >= 12 && !/^<?신설>?$/.test(x));
  return Promise.all(idx.filter(r => !r.skipContent).map(async r => {
    const b = await baseline(r.no); const m = Object.fromEntries(b.articles.map(a => [a.id, a]));
    let s = 0;
    for (const a of arts) {
      const x = m[a.id]; if (!x) continue;
      if (a.kt && norm(x.kt).includes(norm(a.kt).slice(0, 12))) s += 1;
      const ko = norm(x.ko);
      for (const p of pieces(a)) { const probe = p.slice(0, 40); if (ko.includes(probe)) s += 3; }
    }
    if (s > bestScore) { bestScore = s; best = r.no; }
  })).then(() => best);
}
function paraMap(t) {
  const m = {}; let cur = 0, buf = [];
  for (const l of String(t || '').split('\n')) { const mm = l.match(/^\s*\((\d+)\)\s/); if (mm) { if (cur || buf.length) m[cur] = (m[cur] || '') + buf.join('\n'); cur = +mm[1]; buf = [l]; } else buf.push(l); }
  m[cur] = (m[cur] || '') + buf.join('\n');
  return m;
}

// highlight vs change analysis shared by both analyzers
function hlCheck(v, base, hlFlat, add) {
  const hl = hlPairs(hlFlat), inHl = (s, e) => hl.some(([x, y]) => s < y && e > x);
  const ops = lcsOps(base, v); if (!ops) return null;
  let pos = 0; const ins = [], segs = []; let run = null, dels = 0, delRun = false;
  for (const [op, t] of ops) {
    if (op === '+') { if (t.trim()) ins.push([pos, pos + t.length]); if (!run) run = [pos, pos]; run[1] = pos + t.length; pos += t.length; }
    else { if (run) { segs.push(run); run = null; } if (op === '=') pos += t.length; }
    if (op === '-' && t.trim()) { if (!delRun) { dels++; delRun = true; } } else if (op !== '-') delRun = false;
  }
  if (run) segs.push(run);
  for (let k = segs.length - 1; k > 0; k--) if (!v.slice(segs[k - 1][1], segs[k][0]).trim()) { segs[k - 1][1] = segs[k][1]; segs.splice(k, 1); }
  if (hl.length) {
    const unhl = segs.filter(([s, e]) => v.slice(s, e).trim() && !inHl(s, e));
    if (unhl.length) add('중', `하이라이트 없이 바뀐 부분 ${unhl.length}곳: ` + unhl.slice(0, 3).map(([s, e]) => `"${v.slice(s, e).trim().slice(0, 40)}"`).join(', ') + (unhl.length > 3 ? ' 외' : ''));
  }
  if (dels) add('하', `기존 영문에서 지운 부분 ${dels}곳 ("기존 영문 대비 비교"에서 확인)`);
  return ins;
}

function analyzeSin(a, regulation) {
  const iss = [], add = (lv, msg) => iss.push({ lv, msg, code: codeOf(msg) }), res = { iss, ins: null };
  const v = a.vendorText || '', base = a.enOld || '', F = (a.koFrag || []).join('\n');
  if (a.change === 'deleted') { if (v && !/Deleted/i.test(v)) add('중', '국문은 삭제됐는데 번역본에 내용이 남아 있습니다 ([Deleted on …]로 표기)'); return res; }
  if (!v) { add('상', '번역본에 이 조문이 없습니다'); return res; }
  if (base && norm(base) === norm(v)) add('상', '국문이 바뀌었는데 영문은 기존 번역과 같습니다');
  let changed = v;
  if (base) { const ins = hlCheck(v, base, a.vendorHl, add); if (ins) { res.ins = ins; changed = ins.map(([s, e]) => v.slice(s, e)).join(' '); } }
  // paragraph mapping
  const K = new Set(a.koParas || []);
  if (base && K.size) {
    const pv = paraMap(v), pb = paraMap(base);
    for (const p of K) {
      if (!pv[p]) add('상', `국문 제${p}항이 개정됐는데 번역본에 (${p})항이 없습니다`);
      else if (pb[p] && norm(pb[p]) === norm(pv[p])) add('상', `국문 제${p}항이 개정됐는데 영문 (${p})항은 기존 번역과 같습니다`);
    }
    for (const p of Object.keys(pv).map(Number).filter(n => n && !K.has(n))) if (pb[p] && norm(pb[p]) !== norm(pv[p])) add('중', `국문이 바뀌지 않은 제${p}항의 영문 (${p})이 기존 번역과 달라졌습니다`);
  }
  // fragment checks
  const kp = pctKo(F), ep = pctEn(v), mp = [...kp].filter(p => ![...ep].some(q => Math.abs(p - q) < 0.01));
  if (mp.length) add('상', `개정 부분의 비율 ${mp.join('%, ')}%가 영문에서 확인되지 않습니다`);
  for (const m of new Set([...F.matchAll(/제(\d+)조의(\d+)/g)].map(m => m[1] + '-' + m[2]))) {
    const [x, y] = m.split('-');
    if (new RegExp('§\\s?' + x + '-' + y + '(?!\\d)').test(v)) continue;
    if (new RegExp('§\\s?' + x + '\\(' + y + '\\)').test(v) && !new RegExp('제' + x + '조제' + y + '항').test(F)) add('상', `제${x}조의${y}를 "§${x}(${y})"로 적었습니다. §${x}-${y}로 고쳐야 합니다`);
    else add('중', `개정 부분이 인용한 제${x}조의${y}(§${x}-${y})가 영문에 없습니다`);
  }
  const arts = [...new Set([...F.replace(/제\d+조의\d+/g, ' ').matchAll(/제(\d+)조/g)].map(m => m[1]))].filter(n => !new RegExp('(?:§\\s?|Articles?\\s+|[,&]\\s*|and\\s+|through\\s+)' + n + '(?![\\d-])').test(v));
  if (arts.length) add('중', `개정 부분이 인용한 제${arts.join('조, 제')}조가 영문에 보이지 않습니다`);
  const kd = [...new Set([...F.matchAll(/(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\.?/g)].map(m => `${MON[+m[2] - 1]} ${+m[3]}, ${m[1]}`))].filter(d => !v.includes(d));
  if (kd.length) add('중', `개정 부분의 날짜 ${kd.join('; ')}이(가) 영문에 없습니다`);
  const k = {}, e = {}; let vv = changed.toLowerCase();
  for (const key in KO_PAT) k[key] = cnt(KO_PAT[key], F);
  for (const key of ['ge', 'le']) { e[key] = cnt(EN_PAT[key], vv); vv = vv.replace(EN_PAT[key], ' '); }
  for (const key of ['gt', 'lt']) e[key] = cnt(EN_PAT[key], vv);
  for (const [i, x] of [['ge', 'gt'], ['gt', 'ge'], ['le', 'lt'], ['lt', 'le']]) if (k[i] && e[x] && !e[i]) add('상', `개정 부분의 "${LBL[i]}"이 영문에서 "${LBL[x]}" 계열(${ENL[x]})로 옮겨진 것으로 보입니다. "${ENL[i]}"로 옮겨야 합니다`);
  for (const g of relatedTerms([a], regulation)) {
    const target = g.target;
    for (const x of g.vars.filter(z => z.avoid && !/\(단독\)/.test(z.v))) { const term = x.v.replace(/\s*\(.*\)$/, ''); if (target.toLowerCase().includes(term.toLowerCase())) continue; if (new RegExp('\\b' + term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(changed)) add(g.pri === '상' ? '상' : '중', `용어: "${g.ko}"는 "${target}"로 통일합니다 (번역본: "${term}")`); }
  }
  for (const m of v.matchAll(/\ba (ETNs?|ELWs?|ETFs?|(?!one\b|once\b)[aeio][a-z]{3,})\b/g)) add('하', `관사: "a ${m[1]}" → "an ${m[1]}"`);
  for (const m of v.matchAll(/\ban ((?!hour|honest|honou?r|heir)[b-df-gj-np-tv-z][a-z]{2,})\b/g)) add('하', `관사: "an ${m[1]}" → "a ${m[1]}"`);
  if (/\bit deems difficult|\bExchange deems difficult/.test(v)) add('하', '"deems difficult" → "it is deemed difficult" / "deems it difficult"');
  if (/\[\$\s?\d/.test(v)) add('하', '"$" 기호를 "§"로 고쳐야 합니다');
  return res;
}
function factChecks(a) {
  const issues = [], seen = new Set();
  function warn(msg, lv='중') {
    if (!seen.has(msg)) issues.push({lv, msg, code:msg.includes('법률 표현') ? 'A6' : 'A2'});
    seen.add(msg);
  }
  const en = a.vendorText || '';
  if (!en || a.change === 'deleted') return issues;
  const ko = a.koNew || (a.koFrag || []).join('\n');
  const months = MON.map(m => m + '|' + m.slice(0,3) + '\\.?').join('|');
  const pattern = new RegExp('\\b(' + months + ')\\s+(\\d{1,2}),?\\s+(\\d{4})\\b','gi');
  const dates = [];
  function date(y,m,d,label) {
    const value = new Date(Date.UTC(y,m-1,d));
    if (value.getUTCFullYear() !== y || value.getUTCMonth()+1 !== m || value.getUTCDate() !== d) {
      warn('존재하지 않는 날짜: ' + label,'상'); return null;
    }
    return value.getTime();
  }
  for (const hit of en.matchAll(pattern)) {
    const month = MON.findIndex(m => m.slice(0,3).toLowerCase() === hit[1].slice(0,3).toLowerCase())+1;
    dates.push({start:hit.index,end:hit.index+hit[0].length,value:date(+hit[3],month,+hit[2],hit[0]),label:hit[0]});
  }
  for (const hit of en.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
    dates.push({start:hit.index,end:hit.index+hit[0].length,value:date(+hit[1],+hit[2],+hit[3],hit[0]),label:hit[0]});
  }
  dates.sort((a,b)=>a.start-b.start);
  dates.forEach((d,i) => {
    const prev=dates[i-1];
    if (prev && prev.value !== null && d.value !== null && prev.value>d.value &&
        /^\s*(?:to|through|until|[-–—~])\s*$/i.test(en.slice(prev.end,d.start)))
      warn('기간의 시작일이 종료일보다 늦습니다: '+prev.label+' → '+d.label,'상');
  });
  const dateCounts=new Map();
  for (const hit of ko.matchAll(/(\d{4})\s*(?:년|\.)\s*(\d{1,2})\s*(?:월|\.)\s*(\d{1,2})(?:\s*일|\.)/g)) {
    const value=date(+hit[1],+hit[2],+hit[3],hit[0]);
    if (value === null) continue;
    const count=(dateCounts.get(value)||0)+1;
    dateCounts.set(value,count);
    if (dates.filter(d=>d.value===value).length<count) warn('국문 날짜의 영문 표기·등장 횟수 확인: '+hit[0]);
  }
  const scales = {trillion:1e12,billion:1e9,million:1e6,thousand:1e3};
  const amounts = new Set();
  for (const hit of en.matchAll(/(?:\b(KRW|won)\s*|₩\s*)([\d,]+(?:\.\d+)?)\s*(trillion|billion|million|thousand)?\b|\b([\d,]+(?:\.\d+)?)\s*(trillion|billion|million|thousand)?\s*(?:won|KRW)\b/gi))
    amounts.add(Number((hit[2]||hit[4]).replaceAll(',',''))*(scales[(hit[3]||hit[5]||'').toLowerCase()]||1));
  for (const hit of ko.matchAll(/[\d,]+(?:\.\d+)?(?:\s*[조억만천]\s*[\d,]+(?:\.\d+)?)*\s*[조억만천]?\s*원/g)) {
    const units={'조':1e12,'억':1e8,'만':1e4,'천':1e3};
    const value=[...hit[0].matchAll(/([\d,]+(?:\.\d+)?)\s*([조억만천])?/g)].reduce((sum,x)=>sum+Number(x[1].replaceAll(',',''))*(units[x[2]]||1),0);
    if (!amounts.has(value)) warn('원화 금액 또는 통화 표기 확인: '+hit[0].trim()+' = KRW '+value.toLocaleString('en-US'));
  }
  const duties = [
    [/하여야\s*한다|해야\s*한다/, /\b(?:shall(?!\s+not)|must(?!\s+not)|(?:is|are) required to)\b/i,'의무'],
    [/할\s*수\s*있다/, /\b(?:may|can|(?:is|are) permitted to)\b/i,'재량'],
    [/하여서는\s*(?:아니\s*된다|안\s*된다)|할\s*수\s*없다/, /\b(?:shall not|must not|may not|cannot|prohibited|not permitted)\b/i,'금지·불가']
  ];
  function checkDuties(sourceText, english, where) {
    for (const [source,target,label] of duties) {
      const match=sourceText.match(source);
      if (match && !target.test(english)) warn(where+'법률 표현 대조 필요 ('+label+'): '+match[0]);
    }
  }
  checkDuties(ko,en,'');
  const englishParas=paraMap(en);
  for (const part of ko.matchAll(/(?:^|\n)\s*([①-⑳])([^①-⑳]*)/g)) {
    const n=CIRC.indexOf(part[1])+1;
    if (englishParas[n]) checkDuties(part[2],englishParas[n],'제'+n+'항 ');
  }
  return issues;
}

function analyzeAny(a, reg) {
  const result = a.koFrag ? analyzeSin(a, reg) : analyze(a, reg);
  const target = a.final || a.vendorText || a.draft || '';
  const label = a.final ? '최종 번역' : a.vendorText ? '업체 번역' : '가번역';
  result.iss.push(...factChecks({...a, vendorText:target}).map(x=>({...x,msg:label+' · '+x.msg})));
  return result;
}

// ---------- AI review ----------
// 2단계: ① 검토 → ② 다른 검토자 입장에서 자체 재검토(지적 철회·수정·추가).
// 조문 하나만 보지 않도록 같은 문서의 정의어, 기존 번역 용례, 조 제목, 같은 사례의 다른 조문, 인용한 상위 규정 조 제목을 함께 준다.
const AI_STOP = new Set('the of and or to in a an by for be shall any such which that this with on as is are under pursuant from its it may each other than not no all has have been where when cases case relevant following thereof therein'.split(' '));
const aiWords = s => (String(s || '').toLowerCase().match(/[a-z][a-z-]{2,}/g) || []).filter(w => !AI_STOP.has(w));
const aiSentences = t => String(t || '').split(/\n+|(?<=[.;])\s+(?=[(A-Z“"])/).map(s => s.trim()).filter(s => s.length > 30);
function aiChangedEn(a) {                       // lines of the vendor text that are not in the current official text
  const old = new Set(String(a.enOld || '').split('\n').map(s => s.trim()).filter(Boolean));
  return String(a.vendorText || '').split('\n').map(s => s.trim()).filter(s => s && !old.has(s));
}
function aiKoChanged(a) { return (a.koFrag || []).join(' ') || String(a.koNew || ''); }
async function aiDocContext(u, a) {
  const b = await baseline(u.no).catch(() => ({ articles: [] })), arts = b.articles || [];
  const all = arts.map(x => x.en || '').join('\n');
  // 정의어: (hereinafter referred to as "X") 앞부분
  const defs = [], seen = new Set();
  for (const m of all.matchAll(/([^.;()\n]{0,160})\(hereinafter (?:referred to as |the )?[“"]([^”"]{1,60})[”"][^)]{0,60}\)/g)) {
    if (seen.has(m[2])) continue; seen.add(m[2]);
    defs.push(`- “${m[2]}” = ${m[1].trim().split(/\s+/).slice(-14).join(' ')}`);
    if (defs.length >= 15) break;
  }
  // 문서 용례: 바뀐 영문과 단어가 많이 겹치는 기존 번역 문장
  const tw = new Set(aiWords(aiChangedEn(a).join(' ') + ' ' + (a.vendorTitle || '')));
  const cand = [];
  for (const x of arts) {
    if (x.id === a.id || !x.en) continue;
    for (const s of aiSentences(x.en)) {
      const w = new Set(aiWords(s)); let hit = 0;
      for (const t of tw) if (w.has(t)) hit++;
      if (hit >= 3) cand.push([hit / Math.sqrt(w.size + 6), `[§${x.id}] ${s.slice(0, 380)}`]);
    }
  }
  const uses = cand.sort((p, q) => q[0] - p[0]).slice(0, 8).map(c => '- ' + c[1]);
  const titles = arts.filter(x => x.kt || x.et).slice(0, 220).map(x => `- ${artLabel(x.id)}(${x.kt || ''}) → §${x.id}. ${x.et || ''}`);
  // 인용한 상위 규정(시행세칙이면 본 규정) 조 제목
  let parent = '';
  const m = /^Enforcement Rules of (.+)$/i.exec(u.regEn || ''), pr = m && idx.find(r => r.regEn === m[1]);
  if (pr) {
    const nums = [...new Set([...aiKoChanged(a).matchAll(/규정\s*제(\d+)조(?:의(\d+))?/g)].map(x => x[1] + (x[2] ? '-' + x[2] : '')))];
    if (nums.length) {
      const pb = await baseline(pr.no).catch(() => ({ articles: [] }));
      parent = nums.map(n => { const t = (pb.articles || []).find(x => x.id === n); return t ? `- 「${pr.regKo}」 ${artLabel(n)}(${t.kt || ''}) → [§${n}] ${t.et || ''}` : `- 「${pr.regKo}」 ${artLabel(n)}: 해당 조문 없음`; }).join('\n');
    }
  }
  // 같은 사례의 다른 조문 (바뀐 부분과 그 조문의 AI 검토 결과)
  const sib = caseArts().filter(x => x.id !== a.id && x.vendorText && x.change !== 'deleted').slice(0, 12).map(x => {
    const ai = x.ai && x.ai.items && x.ai.items.length ? '\n  AI 지적: ' + x.ai.items.map(i => `${i.quote ? '"' + i.quote.slice(0, 80) + '" → ' : ''}"${(i.suggestion || '').slice(0, 160)}"`).join(' / ') : '';
    return `- ${enLabel(x.id)}(${x.kt || ''}) 국문 바뀐 부분: ${aiKoChanged(x).slice(0, 400)}\n  새 영문 바뀐 줄: ${aiChangedEn(x).join(' ').slice(0, 600)}${ai}`;
  });
  // 자동 점검: 코드가 찾은 의심 부분 (모델이 확인)
  const auto = [], ch = aiChangedEn(a).join('\n'), koc = aiKoChanged(a);
  const defNames = new Set(defs.map(d => (d.match(/“([^”]+)”/) || [])[1]));
  if (defNames.has('the Regulation') && /\bthe Regulations\b/.test(ch)) auto.push('"the Regulations"(복수): 정의어는 "the Regulation"(단수)');
  for (const mm of ch.matchAll(/relevant (?:r|R)egulations?\b/g)) auto.push(`"${mm[0]}": 국문 "해당 규정"이 특정 조문을 가리키면 "relevant provision"`);
  for (const mm of ch.matchAll(/\[§[\d\-()a-z]+\] of the Regulations? (?:on|concerning|regarding) [a-z ]{3,60}/g)) auto.push(`"${mm[0]}": "X에 관한 규정 제N조"의 수식 관계가 달리 읽힘 → "the provisions on X under [§N] of the Regulation" 형태 검토`);
  const koNums = new Set([...koc.matchAll(/제(\d+)조(?:의(\d+))?/g)].map(x => x[1] + (x[2] ? '-' + x[2] : '')));
  const enNums = new Set([...ch.matchAll(/\[§(\d+(?:-\d+)?)/g)].map(x => x[1]));
  for (const n of enNums) if (koNums.size && !koNums.has(n)) auto.push(`영문 [§${n}]: 국문 바뀐 부분에 제${n.replace('-', '조의')}조 인용이 없음 (국문 인용: ${[...koNums].map(x => '제' + x.replace('-', '조의') + '조').join(', ')})`);
  for (const mm of ch.matchAll(/\b(designations? of (?:an )?administrative issues?)\b/gi)) if (/designation as an administrative issue/.test(all)) auto.push(`"${mm[1]}": 문서 용례는 "designation as an administrative issue"`);
  if (/유예/.test(koc) && /\bdefer/i.test(ch) && /postpon/i.test(all)) auto.push('"defer…": 문서에서 "유예"는 postpone/postponement로 씀 (조 제목·용례 확인)');
  return { defs, uses, titles, parent, sib, auto: [...new Set(auto)] };
}
const AI_CHECKS = `검토 기준
1. 국문 개정 내용이 새 영문에 빠짐없이 정확하게 반영되었는가 (신·구조문대비표의 "개정" 칸에서 "-----"는 현행과 같은 부분, 글자로 적힌 부분이 바뀐 부분이다)
2. 국문이 바뀌지 않은 부분의 영문을 기존 번역과 다르게 바꾸지 않았는가 (불필요한 변경)
3. 번역의 정확성과 적절성: 경계값(이상/이하/초과/미만), 수치, 조문 인용 표기(제N조의M → §N-M), 개정일 표기, 용어집, 문법·관사, 법령 영문 문체
4. 인용 조문 번호: 국문이 인용한 조 번호와 영문 [§…]가 정확히 같은가. 아래 '인용한 상위 규정 조 제목'으로 대조한다.
5. 정의어: 문서가 정의한 용어(아래 '정의어')는 정의된 뜻으로만 쓴다. 예) 시행세칙에서 "the Regulation"(대문자)은 상위 규정 전체를 뜻한다. 국문 "해당 규정"·"같은 조"처럼 바로 앞의 특정 조문을 가리키면 "the relevant provision"으로 쓰고 "the Regulation"/"the relevant Regulation"으로 쓰지 않는다. 규정명은 단수(the Regulation)다.
6. 수식 관계: "X에 관한 규정 제N조"에서 "X에 관한"은 제N조를 꾸민다. "[§N] of the Regulation on X"는 '제N조가 X에 미치는 효력' 또는 'X에 관한 규정'으로 잘못 읽히므로, "the provisions on X under [§N] of the Regulation"처럼 수식 대상이 분명한 구조를 쓴다.
7. 문서 용례 우선: 같은 국문 표현은 이 문서의 기존 번역(아래 '문서 용례'·'조 제목')과 같은 영문으로 쓴다. 예) 관리종목 지정 → designation as an administrative issue, 상장폐지의 유예 → postponement of delisting. 용례와 다르면 지적한다.
8. 같은 사례의 다른 조문과 같은 국문은 같은 영문으로 처리하고, 나란히 있는 조문의 수정안도 같은 방식으로 맞춘다.

수정안 작성 규칙
- quote는 고칠 최소 구간만 새 영문에서 그대로 옮긴다. 문장 전체 교체는 피한다.
- suggestion은 quote 자리에 넣었을 때 문장이 완전해야 하고, quote 안에 있던 다른 요소(수식어, 인용, 단서, 개정일 표기)를 빠뜨리지 않는다. 문장 전체를 바꿔야 하면 국문의 모든 요소가 남았는지 대조한다.
- suggestion 자체도 위 기준(정의어, 용례, 수식 관계, 인용)을 지켜야 한다.
- 한 조문에 같은 문제가 여러 번 나오면 quote마다 따로 적는다.
- 지적끼리 quote가 겹치면 안 된다. 한 quote가 다른 quote를 포함하면 하나로 합쳐 한 번에 고친다 (수정안을 차례로 적용할 수 있어야 함).`;
function aiTarget(u, a, ctx) {
  const ko = a.sinRows ? a.sinRows.map(r => `현행: ${r.o}\n개정: ${r.n}${r.r && r.r !== r.n ? `\n개정 후 전문(-----로 생략된 부분을 현행 문구로 복원): ${r.r}` : ''}`).join('\n') : `개정 전: ${a.koOld}\n개정 후: ${a.koNew}`;
  return `## 번역 규칙
${cfgRules}

## 이 조문에 적용할 확정 용어집
${glossary([a], u.regKo)}

## 오류 분류표 (type에 코드로 적음. 판정이 겹치면 F → B → D1 → C → A → D2 → E 순서로 하나만)
${TAX_LEGEND}

## 이 문서의 정의어
${ctx.defs.join('\n') || '(없음)'}

## 인용한 상위 규정 조 제목
${ctx.parent || '(해당 없음)'}

## 문서 용례 (같은 문서의 현행 공식 번역에서 비슷한 문장)
${ctx.uses.join('\n') || '(없음)'}

## 이 문서의 조 제목 (국문 → 영문)
${ctx.titles.join('\n') || '(없음)'}

## 같은 사례의 다른 조문
${ctx.sib.join('\n') || '(없음)'}

## 자동 점검 결과 (코드가 찾은 의심 부분. 맞는지 확인해 맞으면 지적에 넣고, 아니면 무시)
${ctx.auto.map(x => '- ' + x).join('\n') || '(없음)'}

## 대상
규정: ${u.regKo} (${u.regEn}) ${artLabel(a.id)}${a.kt ? `(${a.kt})` : ''} · ${CH[a.change]}

### 국문 신·구조문
${ko}

### 국문 바뀐 부분
${(a.koFrag || []).map(f => '- ' + f).join('\n') || '(대비표 참조)'}

### 기존 영문 (현행 공식 번역)
${a.et ? enLabel(a.id) + '. ' + a.et + '\n' : ''}${a.enOld || '(없음)'}

### 새 영문 (번역업체)
${a.vendorTitle ? enLabel(a.id) + '. ' + a.vendorTitle + '\n' : ''}${a.vendorText}`;
}
const AI_JSON = `{"overall": "한 줄 총평(한국어)", "items": [{"severity": "상|중|하", "type": "오류 분류 코드 하나(A1~F2). 불필요한 변경은 '검수'", "quote": "새 영문에서 고칠 부분을 원문 그대로 짧게 (없으면 빈 문자열)", "suggestion": "quote를 대신할 영문 (quote가 비면 추가할 영문)", "reason": "이유 (한국어, 국문 근거 포함)"}]}`;
const aiItems = r => Array.isArray(r && r.items) ? r.items.filter(x => x && (x.reason || x.suggestion)).slice(0, 20).map(x => ({ severity: ['상', '중', '하'].includes(x.severity) ? x.severity : '중', type: String(x.type || ''), quote: String(x.quote || ''), suggestion: String(x.suggestion || ''), reason: String(x.reason || '') })) : [];
async function aiReview(uid, a) {
  const s = await claude.use('sample');
  if (!s) { A.toast('이 화면에서는 AI 검토를 쓸 수 없습니다'); return false; }
  const u = updates[uid];
  try {
    const ctx = await aiDocContext(u, a), body = aiTarget(u, a, ctx);
    const p1 = `너는 한국거래소(KRX) 규정의 공식 영문 번역을 검수하는 전문가다. 아래 조문의 국문이 개정되어 번역업체가 새 영문을 보냈다. 새 영문을 검토해 고칠 부분을 제안하라.

${AI_CHECKS}

${body}

JSON 하나로만 답하라:
${AI_JSON}
고칠 것이 없으면 items는 빈 배열로 둔다. 기존 번역의 문체를 존중하고, 사소한 취향 차이는 제안하지 않는다.`;
    const r1 = await s.json(p1, { modelTier: 'default', cache: false });
    const items1 = aiItems(r1);
    // ② 재검토: 다른 검토자 입장에서 1차 의견을 다시 확인
    const p2 = `너는 한국거래소(KRX) 규정 영문 번역의 선임 검수자다. 다른 검토자가 아래 조문에 낸 1차 검토 의견을 다시 확인해 최종 의견을 확정하라.

해야 할 일
- 1차 지적마다 국문 원문과 문서 관례로 다시 확인한다. 맞으면 유지하고, 틀리면 빼고, 수정안이 부정확하면 고친다.
- 특히 수정안이 (a) 원문의 수식어·인용·단서를 빠뜨렸는지 (b) 정의어(예: the Regulation)를 잘못 썼는지 (c) 수식 관계가 달리 읽히는지 (d) 문서 용례·조 제목과 다른 용어를 썼는지 (e) 같은 사례의 다른 조문과 처리가 다른지 확인한다.
- 1차 검토가 놓친 오류가 있으면 추가한다.
- 고친 지적은 reason 끝에 "(재검토: 무엇을 왜 고쳤는지)"를 덧붙인다.

${AI_CHECKS}

${body}

## 1차 검토 의견
${JSON.stringify({ overall: (r1 && r1.overall) || '', items: items1 }, null, 1)}

최종 의견을 JSON 하나로만 답하라 (1차와 같은 형식):
${AI_JSON}
고칠 것이 없으면 items는 빈 배열로 둔다. 사소한 취향 차이는 제안하지 않는다.`;
    let r = r1, items = items1, passes = 1;
    try { const r2 = await s.json(p2, { modelTier: 'default', cache: false }); if (r2 && Array.isArray(r2.items)) { r = r2; items = aiItems(r2); passes = 2; } } catch (e) { /* 재검토 실패 시 1차 의견 유지 */ }
    await write(`updates/${uid}/articles/${a.id}`, { ai: { overall: String((r && r.overall) || ''), items, at: new Date().toISOString(), applied: [], model: (r && r._model) || (r1 && r1._model) || '', backup: !!(r && r._backup), passes, auto: ctx.auto, first: passes === 2 ? items1.length : undefined, recheck: a._recheck ? true : undefined } }, true);
    return true;
  } catch (e) {
    A.toast(e && e.code === 'not_granted' ? 'AI 검토 사용이 허용되지 않았습니다' : e && e.code === 'rate_limited' ? '요청이 많아 잠시 후 다시 시도해 주세요' : 'AI 검토를 하지 못했습니다');
    return false;
  }
}
function aiHtml(a) {
  if (!a.ai) return '';
  const ap = new Set(a.ai.applied || []);
  return `<div class=aibox><div class=lb2><b>AI 검토</b><span class=meta>${esc(new Date(a.ai.at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }))}${a.ai.model ? ` · ${/^claude/.test(a.ai.model) ? 'Claude' : /^gemini/.test(a.ai.model) ? 'Gemini' : 'NVIDIA'} ${esc(a.ai.model)}${a.ai.backup ? ' (예비 모델)' : ''}` : ''}${a.ai.passes === 2 ? ' · 2단계 검토' : ''}${a.ai.recheck ? ' · 재검토' : ''}</span></div>${a.ai.overall ? `<p class=aiov>${esc(a.ai.overall)}</p>` : ''}${a.ai.items.length ? `<ol class=ail>${a.ai.items.map((x, i) => `<li class=i${esc(x.severity)}><div><b>${esc(x.severity)}</b> ${/^[A-F]\d$/.test(x.type) ? `<span class="code c${esc(x.type[0])}">${esc(x.type)}</span>` : `<span class=meta>${esc(x.type)}</span>`}</div>${x.quote ? `<div class=aiq><del>${esc(x.quote)}</del></div>` : ''}${x.suggestion ? `<div class=aiq><ins>${esc(x.suggestion)}</ins></div>` : ''}<div class=air>${esc(x.reason)}</div>${x.suggestion ? `<button class=lnk data-act=aiapply data-a="${esc(a.id)}" data-i="${i}" ${A.canWrite && !ap.has(i) ? '' : 'disabled'}>${ap.has(i) ? '반영함' : '수정안 반영'}</button>` : ''}</li>`).join('')}</ol>` : '<p class=meta>고칠 부분을 찾지 못했습니다.</p>'}${a.ai.auto && a.ai.auto.length ? `<div class=aiauto><b>자동 점검</b> (코드가 찾은 의심 부분, 직접 확인)<ul>${a.ai.auto.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}</div>`;
}
async function aiApply(aid, i) {
  const a = arts[aid], x = a.ai.items[i]; let t = a.final || a.vendorText || a.draft || '';
  if (x.quote && t.includes(x.quote)) t = t.replace(x.quote, x.suggestion);
  else if (!x.quote) t = t.replace(/\s*$/, '') + '\n' + x.suggestion;
  else { A.toast('번역문에서 해당 부분을 찾지 못했습니다. 최종 번역란에서 직접 고쳐 주세요'); return; }
  await write(`updates/${cur}/articles/${aid}`, { final: t, finalTitle: a.finalTitle || a.vendorTitle || '', ai: { ...a.ai, applied: [...(a.ai.applied || []), +i] }, updatedAt: new Date().toISOString(), updatedBy: A.me || null }, true);
}
let aiRunning = null;
// 진행 표시: 몇 번째 조문을 보고 있는지, 경과 시간 (조문당 2~3분)
function aiLabel() {
  const r = aiRunning; if (!r) return '';
  const sec = r.t ? Math.round((Date.now() - r.t) / 1000) : 0;
  return `${r.again ? '재검토' : 'AI 검토'} 중… ${r.n}/${r.total}${r.cur ? ` · ${r.cur} ${Math.floor(sec / 60)}분 ${sec % 60}초` : ''} (중지)`;
}
setInterval(() => { if (aiRunning) { const b = document.querySelector('[data-act=aiall]'); if (b) b.textContent = aiLabel(); } }, 1000);
async function aiAll(uid, again) {
  if (aiRunning) { aiRunning.stop = true; return; }
  const all = caseArts().filter(a => a.vendorText && a.change !== 'deleted');
  const todo = again ? all : all.filter(a => !a.ai);
  const t0 = new Date().toISOString(), okIds = new Set(todo.filter(a => a.review === 'ok').map(a => a.id));
  aiRunning = { stop: false, again: !!again, n: 0, total: todo.length }; render();
  if (again) A.toast(`재검토를 시작했습니다. 조문당 2~3분, ${todo.length}건이면 약 ${Math.round(todo.length * 2.5)}분 걸립니다`);
  let n = 0;
  const lbl = () => { const b = document.querySelector('[data-act=aiall]'); if (b && aiRunning) b.textContent = aiLabel(); };
  for (const a of todo) {
    if (aiRunning.stop) break;
    aiRunning.cur = enLabel(a.id); aiRunning.t = Date.now(); lbl();
    // 재검토는 지금의 최종 번역을 본다 (최종 번역이 없으면 번역본)
    const src = again ? { ...a, vendorText: a.final || a.vendorText, vendorTitle: a.finalTitle || a.vendorTitle, _recheck: true } : a;
    if (!(await aiReview(uid, src))) break;
    n++; aiRunning.n = n; lbl();
  }
  aiRunning = null;
  if (again) {
    await new Promise(r => setTimeout(r, 1500));
    const flagged = [...okIds].filter(id => { const x = arts[id]; return x && x.ai && x.ai.at >= t0 && (x.ai.items || []).length; });
    A.toast(`재검토 ${n}건 완료` + (flagged.length ? ` · 검수 OK였던 ${flagged.map(enLabel).join(', ')}에서 새 지적이 나왔습니다` : ' · 검수 OK한 조문에서 새 지적은 없습니다'));
  } else A.toast(`AI 검토 ${n}건 완료`);
  render();
}

// ---------- 번역 검증 화면 ----------
let vf = { sin: null, sinName: '', sinRes: null, sinView: '', doc: null, docName: '', no: '', busy: false };
// 대비표 분석 결과 패널
function sinPanel() {
  const res = vf.sinRes; if (!res) return '';
  const arts = vf.sin || [], reg = idx.find(x => x.no === vf.no);
  const locs = arts.reduce((n, a) => n + (a.changes || []).length, 0), chk = arts.filter(a => (a.warn || []).length).length;
  const where = (a, c) => `${c.para ? `제${c.para}항` : ''}${c.table ? ` 표 ${c.row + 1}행 ${c.col + 1}열` : ' 본문'}`;
  const warns = res.warnings.map(w => `<div class="${w.lv === 'error' ? 'sinerr' : 'sinwarn'}">⚠ ${esc(w.msg)}</div>`).join('');
  const card = a => {
    const tgt = artLabel(a.id) + (a.paras && a.paras.length === 1 ? `제${a.paras[0]}항` : '');
    const ch = (a.changes || []).filter(c => c.old || c.new);
    return `<div class=sinart><table class=sinkv><tr><th>변경 대상</th><td><b>${esc(tgt)}</b>${a.kt ? ` <span class=meta>(${esc(a.kt)})</span>` : ''}${a.edited ? ' <span class=meta>· 담당자 수정</span>' : ''}</td></tr>
<tr><th>개정 유형</th><td>${esc(a.kind || CH[a.change])}${a.note ? ` <span class=meta>· 비고: ${esc(a.note)}</span>` : ''}</td></tr>
${ch.map(c => `<tr><th>${esc(where(a, c))}</th><td><div class=sinold>🔴 현행　${esc(c.old || '(없음)')}</div><div class=sinnew>🟢 개정　${esc(c.new || '(삭제)')}</div>${c.sure === false ? `<div class=sinwarn>확인 필요: ${esc(c.why || '위치 추정')}</div>` : c.confirmedBy ? `<div class=meta>${esc(c.confirmedBy)}와 같은 변경으로 확인</div>` : ''}</td></tr>`).join('')}
${(a.warn || []).length ? `<tr><th>확인 필요</th><td>${a.warn.map(w => `<div class=sinwarn>${esc(w)}</div>`).join('')}</td></tr>` : ''}</table></div>`;
  };
  const cmp = vf.sinView === 'cmp' ? arts.map(a => `<h4>${esc(artLabel(a.id))}</h4><div class=sint><div class="sinh sin3"><span>현행</span><span>개정안(원문)</span><span>개정 후 전문(복원)</span></div>${a.rows.map(r => `<div class="sinr sin3"><div>${esc(r.o)}</div><div>${esc(r.n)}</div><div>${hlNew(r.r ?? r.n, a)}</div></div>`).join('')}</div>`).join('') : '';
  const edit = vf.sinView === 'edit' ? `<div class=sinedit>${arts.map((a, i) => `<fieldset><legend>${esc(artLabel(a.id))}</legend>
<label>조문 번호 <input class=se data-i=${i} data-f=id value="${esc(a.id)}"></label> <span class=meta>본문은 4, 13-2 · 부칙은 add-제○호-조 (예: add-2342-4)</span>
<label>제목 <input class=se data-i=${i} data-f=kt value="${esc(a.kt || '')}"></label>
<label>구분 <select class=se data-i=${i} data-f=change>${['modified', 'new', 'deleted'].map(k => `<option value=${k} ${a.change === k ? 'selected' : ''}>${CH[k]}</option>`).join('')}</select></label>
<label>개정 후 국문 전문 <textarea class=se data-i=${i} data-f=koNew rows=6>${esc(a.koNew || '')}</textarea></label>
<button class=lnk data-act=sin-del data-i=${i}>이 조문 빼기</button></fieldset>`).join('')}
<div class=wftools><button class="btn primary" data-act=sin-save>수정 내용 적용</button> <button class=btn data-act=sin-add>조문 추가</button></div></div>` : '';
  return `<div class=sinbox><div class=lb2><b>신구조문대비표 분석 결과</b></div>${warns}
<table class=sinkv><tr><th>규정명</th><td>${reg ? esc(reg.regKo) : '<span class=fixc>규정을 선택해 주세요</span>'}</td></tr></table>
${arts.map(card).join('')}
<div class=sinstat><span>변경 사항 <b>${locs}</b>개 위치</span><span>변경 조문 <b>${arts.length}</b>건</span><span class="${chk ? 'fixc' : ''}">확인 필요 <b>${chk}</b>건</span></div>
<div class=wftools><button class="btn${vf.sinView === 'cmp' ? ' on' : ''}" data-act=sin-cmp>원문 비교</button> <button class="btn${vf.sinView === 'edit' ? ' on' : ''}" data-act=sin-edit>인식 결과 수정</button> <button class="btn primary" data-act=verify ${vf.sin && vf.doc && vf.no && A.canWrite && !vf.busy ? '' : 'disabled'} title="${vf.doc ? '' : '3번에서 새 번역본을 올리면 시작할 수 있습니다'}">번역 검증 시작</button>${vf.doc ? '' : ' <span class=meta>3번에서 새 번역본(.docx)을 올리면 시작할 수 있습니다</span>'}</div>
${cmp}${edit}</div>`;
}
function hlNew(text, a) {
  let h = esc(text);
  for (const c of a.changes || []) if (c.new) { const e = esc(c.new); h = h.split(e).join(`<mark class=kchg>${e}</mark>`); }
  return h;
}
function sinApplyEdits() {
  const arts = vf.sin || [];
  document.querySelectorAll('.sinedit .se').forEach(el => { const a = arts[+el.dataset.i]; if (a) a['_' + el.dataset.f] = el.value; });
  for (const a of arts) {
    const id = (a._id ?? a.id).trim(), koNew = a._koNew ?? a.koNew;
    const changed = id !== a.id || (a._kt ?? a.kt) !== a.kt || (a._change ?? a.change) !== a.change || koNew !== a.koNew;
    if (changed) {
      a.id = id; a.kt = a._kt ?? a.kt; a.change = a._change ?? a.change;
      if (koNew !== a.koNew) {
        a.koNew = koNew;
        a.changes = a.change === 'new' ? [{ old: '', new: koNew, sure: true }] : KRXSIN.diffChanges(a.koOld, koNew);
        a.frags = a.changes.filter(c => c.new).map(c => c.new);
        a.paras = [...new Set(a.changes.map(c => c.para).filter(Boolean))];
      }
      a.warn = []; a.edited = true; a.kind = KRXSIN.kindOf(a);
    }
    ['_id', '_kt', '_change', '_koNew'].forEach(k => delete a[k]);
  }
  vf.sin = arts.filter(a => a.id);
  vf.sinRes.warnings = vf.sinRes.warnings.filter(w => w.lv !== 'error' || !vf.sin.length);
  vf.sinView = '';
}
async function verifyHtml() {
  const opts = idx.filter(r => !r.skipContent).map(r => `<option value="${r.no}" ${vf.no === r.no ? 'selected' : ''}>${esc(r.regKo)}</option>`).join('');
  const sinArts = vf.sin || [];
  let match = '';
  if (vf.sin && vf.no) {
    const { arts: base } = await effective(vf.no), bm = Object.fromEntries(base.map(x => [x.id, x]));
    const dm = vf.doc ? Object.fromEntries(vf.doc.arts.map(x => [x.id, x])) : {};
    const other = vf.doc ? vf.doc.arts.filter(x => !sinArts.some(s => s.id === x.id) && bm[x.id] && bm[x.id].en && norm(bm[x.id].en) !== norm(x.text)).map(x => x.id) : [];
    match = `<div class=scroll><table class=vt><thead><tr><th>조문</th><th>구분</th><th>국문 바뀐 부분</th><th>기존 영문</th><th>새 번역본</th></tr></thead><tbody>${sinArts.map(s => `<tr><td><b>${esc(artLabel(s.id))}</b>${s.kt ? `<br><span class=meta>${esc(s.kt)}</span>` : ''}</td><td><span class="chg ${s.change}">${CH[s.change]}</span></td><td>${s.frags.slice(0, 3).map(f => `<mark class=kchg>${esc(f.slice(0, 80))}</mark>`).join(' ')}${s.frags.length > 3 ? ' …' : ''}</td><td>${bm[s.id] && bm[s.id].en ? '있음' : '<span class=fixc>없음</span>'}</td><td>${!vf.doc ? '—' : dm[s.id] ? '✓ 있음' : s.change === 'deleted' ? '—' : '<span class=fixc>없음</span>'}</td></tr>`).join('')}</tbody></table></div>${other.length ? `<p class=fixc>번역본에서 개정되지 않은 조문의 영문도 바뀌었습니다: ${other.map(x => esc(enLabel(x))).join(', ')}</p>` : ''}`;
  }
  return `<div class=dh><button class="btn back" id=back>← 목록</button><h2>번역 검증</h2></div>
<p class=desc>KRX 법무포털 규정 화면의 <b>신구조문</b> 버튼으로 받은 신·구조문대비표와 번역업체가 보낸 새 번역본(.docx)을 올리면, 바뀐 조문마다 국문 개정 내용이 빠짐없이 반영됐는지, 바뀌지 않은 부분을 기존 번역과 다르게 고치지 않았는지, 번역이 정확하고 적절한지 검토해 수정안을 제안합니다.</p>
<div class=vsteps>
<div class=vstep><div class=vn>1</div><div><b>신·구조문대비표</b><div class=meta>.hwp 또는 .hwpx</div><label class="btn up">파일 선택<input type=file id=vf-sin accept=".hwp,.hwpx" hidden></label> <span class=meta>${esc(vf.sinName || '')}</span>${vf.sin ? `<div class=okline>바뀐 조문 ${vf.sin.length}개를 찾았습니다</div>` : vf.sinRes ? '<div class=sinerr>바뀐 조문을 인식하지 못했습니다</div>' : ''}</div></div>
<div class=vstep><div class=vn>2</div><div><b>규정</b><div class=meta>대비표의 조문 제목으로 자동 선택됩니다</div><select id=vf-reg><option value="">규정 선택</option>${opts}</select><div class=wfrow><label>개정(공포)일<input type=date id=vf-date></label><label>시행일<input type=date id=vf-start></label></div></div></div>
<div class=vstep><div class=vn>3</div><div><b>새 번역본</b><div class=meta>.docx · 조문마다 "§번호. 제목" 줄로 시작 (전문이든 개정 조문만이든 가능)</div><label class="btn up">파일 선택<input type=file id=vf-doc accept=".docx" hidden></label> <span class=meta>${esc(vf.docName || '')}</span>${vf.doc ? `<div class=okline>번역본에서 조문 ${vf.doc.arts.length}개를 읽었습니다</div>` : ''}</div></div>
</div>
${sinPanel()}
${match}
<div class=wftools><button class="btn primary big" data-act=verify ${vf.sin && vf.doc && vf.no && A.canWrite && !vf.busy ? '' : 'disabled'}>${vf.busy ? '검증 준비 중…' : '검증 시작'}</button><span class=meta>시작하면 사례가 만들어지고 규칙 검사와 AI 검토가 이어서 진행됩니다.</span></div>
<details class=alt><summary>신·구조문대비표 없이 개정 후 국문 전문을 붙여 넣어 바뀐 조문 찾기</summary>${await newHtml(true)}</details>`;
}
async function onSinFile(f) {
  try {
    const r = await KRXHWP.read(f); const res = KRXSIN.parse(r.blocks);
    vf.sinRes = res; vf.sinName = f.name; vf.sinView = ''; vf.sin = res.arts.length ? res.arts : null;
    vf.no = regFromName(f.name) || (res.arts.length && (await guessReg(res.arts))) || vf.no;
    if (!res.arts.length) A.toast('대비표에서 바뀐 조문을 찾지 못했습니다. 아래 경고를 확인해 주세요');
  }
  catch (e) { vf.sin = null; vf.sinRes = null; vf.sinName = ''; render(); A.toast(e && e.message === 'distribution' ? '배포용(보호된) 한글 문서는 읽을 수 없습니다' : e && e.message === 'password' ? '암호가 걸린 문서입니다' : '한글 문서를 읽지 못했습니다'); return; }
  render();
}
async function onDocFile(f) {
  try { const paras = await KRXDOCX.read(f); const sp = splitVendor(paras); if (!sp.arts.length) { A.toast('번역본에서 "§번호. 제목" 형식의 조문을 찾지 못했습니다'); return; } vf.doc = sp; vf.docName = f.name; }
  catch (e) { A.toast('번역본(.docx)을 읽지 못했습니다'); return; }
  render();
}
async function startVerify() {
  if (vf.busy) return; vf.busy = true; render();
  const byDate = KRXSIN.alignAddenda(vf.doc.arts, vf.sin).filter(m => m.why === 'date').map(m => m.to);
  const r = idx.find(x => x.no === vf.no), { arts: base } = await effective(vf.no), bm = Object.fromEntries(base.map(x => [x.id, x])), dm = Object.fromEntries(vf.doc.arts.map(x => [x.id, x]));
  const now = new Date().toISOString(), uid = 'v-' + vf.no + '-' + Date.now().toString(36);
  const counts = { new: 0, modified: 0, deleted: 0 }; vf.sin.forEach(s => counts[s.change]++);
  const other = vf.doc.arts.filter(x => !vf.sin.some(s => s.id === x.id) && bm[x.id] && bm[x.id].en && norm(bm[x.id].en) !== norm(x.text)).map(x => x.id);
  const ok = await write('updates/' + uid, { no: vf.no, regKo: r.regKo, regEn: r.regEn, bookid: '', koDate: ($('#vf-date') || {}).value || '', startDate: ($('#vf-start') || {}).value || '', prevKoDate: await prevDate(vf.no), vendorAddByDate: byDate, source: 'verify', status: 'review', counts, translator: '', reviewer: null, due: '', note: '', sinFile: vf.sinName, vendorFile: vf.docName, vendorAt: now, vendorMissing: vf.sin.filter(s => s.change !== 'deleted' && !dm[s.id]).map(s => s.id), vendorExtra: [], vendorChangedOther: other, createdAt: now, createdBy: A.me || null });
  if (!ok) { vf.busy = false; render(); return; }
  for (const s of vf.sin) {
    const b = bm[s.id] || {}, d = dm[s.id];
    await write(`updates/${uid}/articles/${s.id}`, { id: s.id, change: s.change, kt: s.kt || b.kt || '', koOld: s.koOld, koNew: s.koNew, sinRows: s.rows.map(x => ({ o: x.o, n: x.n, ...(x.r !== undefined ? { r: x.r } : {}) })), ...(s.add ? { addenda: s.add } : {}), sinChanges: (s.changes || []).map(c => ({ old: c.old, new: c.new, para: c.para || 0, table: !!c.table, sure: c.sure !== false })), kind: s.kind || '', sinNote: s.note || '', koFrag: s.frags, koParas: s.paras, koItems: s.items, enOld: b.en || '', et: b.et || '', draft: '', draftTitle: '', final: '', finalTitle: '', review: null, note: '', vendorText: d ? d.text : '', vendorTitle: d ? d.title : '', vendorHl: d ? d.hl.flat() : [], vendorFile: vf.docName, vendorAt: now, updatedAt: now });
  }
  vf = { sin: null, sinName: '', sinRes: null, sinView: '', doc: null, docName: '', no: '', busy: false };
  openCase(uid);
  setTimeout(() => aiAll(uid), 1500);
}

// ---------- brief .docx ----------
async function exportBriefDocx(uid) {
  const u = updates[uid], list = caseArts();
  const gl = relatedTerms(list, u.regKo).map(g => [g.ko, g.target]);
  const b = [{ h: 1, text: `번역 의뢰서: ${u.regKo}` },
    { p: `영문 명칭: ${u.regEn}\n국문 개정일: ${u.koDate || '-'}${u.startDate ? ` (시행 ${u.startDate})` : ''}\n변경 조문: 신설 ${u.counts.new} · 개정 ${u.counts.modified} · 삭제 ${u.counts.deleted}\n번역 담당: ${u.translator || '-'}\n회신 기한: ${u.due || '-'}` },
    ...((u.byul || []).length ? [{ h: 2, text: '번역할 별표' }, ...u.byul.map(x => ({ li: `${x.label.split('<')[0].trim()} (${CH[x.change] || ''})` })), { note: '별표 원문은 KRX 법무포털의 해당 규정 화면에서 내려받을 수 있습니다.' }] : []),
    { h: 2, text: '요청 사항' },
    { li: '이 문서 끝의 "번역문 작성란 (Translation)"에서 각 조문을 개정 후 국문에 맞게 고쳐 주세요. 개정 조문에는 기존 영문이 들어 있습니다.' },
    { li: [{ t: '기존 영문에서 바꾸거나 새로 쓴 부분은 ' }, { t: '노란색 형광펜', hl: true, b: true }, { t: '으로 표시해 주세요. Word의 변경 내용 추적으로 고쳐도 됩니다.' }] },
    { li: '각 조문은 "§번호. 영문 제목" 줄로 시작합니다. 이 줄은 지우거나 합치지 마세요.' },
    { li: '아래 번역 규칙과 용어집을 따라 주세요. 회신은 이 .docx 파일 그대로 보내 주세요.' },
    { h: 2, text: '번역 규칙' }].concat(KRXDOCX.mdBlocks(cfgRules.replace(/^# .*\n/, '').replace(/^##/gm, '###')))
    .concat([{ h: 2, text: '용어집' }, { table: [['국문', '영문']].concat(gl), head: true }, { pb: true }, { h: 2, text: '조문별 자료' }]);
  for (const a of list) {
    b.push({ h: 3, text: `${artLabel(a.id)}${a.kt ? `(${a.kt})` : ''} · ${CH[a.change]}` });
    b.push({ p: [{ t: '국문 (개정 후)', b: true }] }, { p: a.koNew || '-' });
    if (a.change !== 'new') b.push({ p: [{ t: '국문 (개정 전)', b: true }] }, { p: a.koOld || '-' });
    if (a.enOld) b.push({ p: [{ t: '기존 영문', b: true }] }, { p: (a.et ? `${enLabel(a.id)}. ${a.et}\n` : '') + a.enOld });
    if (a.draft) b.push({ p: [{ t: '참고 가번역 (기계 초안)', b: true }] }, { p: (a.draftTitle ? `${enLabel(a.id)}. ${a.draftTitle}\n` : '') + a.draft });
  }
  b.push({ pb: true }, { h: 1, text: '번역문 작성란 (Translation)' }, { note: '아래 각 조문을 고쳐 주세요. 바꾼 부분은 노란색 형광펜으로 표시해 주세요.' });
  for (const a of list.filter(x => x.change !== 'deleted')) {
    b.push({ p: [{ t: `${enLabel(a.id)}. ${a.change === 'new' ? (a.draftTitle || a.et || 'Title') : (a.et || a.draftTitle || '')}`, b: true }] });
    b.push({ p: a.change === 'new' ? (a.draft || '(Please translate.)') : (a.enOld || a.draft || '(Please translate.)') });
  }
  try { await save(`번역의뢰서_${u.regKo}_${u.koDate || ''}.docx`, await KRXDOCX.build(b)); } catch (e) { A.toast('문서를 만들지 못했습니다'); }
}

// ---------- render ----------
function stepIdx(u) { return STEP_I[u.status] ?? 0; }
function nextIdx(u) { const i = stepIdx(u) + 1; return i === 1 && !Object.keys(arts).length && (u.byul || []).length ? 2 : i; }
async function names(ids) { ids = ids.filter(Boolean); if (!A.user || !ids.length) return {}; return A.user.profiles(ids); }

function listHtml() {
  const us = Object.entries(updates).map(([id, u]) => ({ id, ...u }));
  const groups = STEPS.map(([k, l]) => ({ k, l, items: us.filter(u => (u.status || 'detected') === k).sort((a, b) => String(b.koDate).localeCompare(String(a.koDate))) }));
  const jobLine = job ? `자동 확인 ${new Date(job.lastRun).toLocaleDateString('ko-KR')}${job.period ? ` (${job.period} 개정분)` : ''}: 대상 개정 ${job.checked ?? 0}건, 새 사례 ${job.found || 0}건` : '자동 확인 기록 없음 · 매월 첫 영업일 확인';
  let h = `<div class=lhead><span>${esc(jobLine)}</span></div><div class=wfbtns><button class="btn${view === 'verify' ? ' on' : ''}" data-wf=verify>+ 번역 검증</button><button class="btn${view === 'regs' ? ' on' : ''}" data-wf=regs>규정 현황</button><button class="btn${view === 'mail' ? ' on' : ''}" data-wf=mail>점검 메일</button>${A.canWrite ? `<button class=btn data-act=runjob ${runningJob ? 'disabled' : ''}>${runningJob ? '확인 중…' : '지금 확인'}</button>` : ''}</div>`;
  for (const g of groups) {
    if (!g.items.length && g.k === 'done') continue;
    h += `<div class=wfg><span>${esc(g.l)}</span><b>${g.items.length}</b></div>`;
    h += g.items.map(u => {
      const c = u.counts || {};
      return `<button class="item wfi" data-case="${esc(u.id)}" aria-current="${view === 'case' && cur === u.id}"><span class="dot st${stepIdx(u)}"></span><span><span class=it1>${esc(u.regKo)}</span><span class=it2>국문 ${esc(u.koDate || '-')} · ${c.new ? `신설 ${c.new} ` : ''}${c.modified ? `개정 ${c.modified} ` : ''}${c.deleted ? `삭제 ${c.deleted} ` : ''}${c.byul ? `별표 ${c.byul} ` : ''}· ${esc(SRC[u.source] || '')}${u.translator ? ` · ${esc(u.translator)}` : ''}${u.due ? ` · 기한 ${esc(u.due)}` : ''}</span></span></button>`;
    }).join('') || '<div class=wfe>없음</div>';
  }
  return h;
}

async function caseHtml(uid) {
  const u = updates[uid]; if (!u) return '<div class=empty>사례를 찾을 수 없습니다.</div>';
  const list = caseArts(), si = stepIdx(u);
  const nd = list.filter(a => a.change !== 'deleted');
  const nDraft = nd.filter(a => a.draft).length, nFinal = nd.filter(a => a.final).length, nOk = list.filter(a => a.review === 'ok').length, nFix = list.filter(a => a.review === 'fix').length;
  const ps = await names([u.reviewer]);
  const rv = u.reviewer ? (ps[u.reviewer] ? (ps[u.reviewer].isMe ? '나' : ps[u.reviewer].name || '팀원') : '팀원') : '';
  const cw = A.canWrite;
  let h = `<div class=dh><button class="btn back" id=back>← 목록</button><h2>${esc(u.regKo)}</h2><span class=meta>${esc(SRC[u.source] || '')}</span></div>
<div class=meta>${esc(u.regEn)} · 국문 개정일 ${esc(u.koDate || '-')}${u.startDate ? ` (시행 ${esc(u.startDate)})` : ''}${u.prevKoDate ? ` · 직전 반영 ${esc(u.prevKoDate)}` : ''}</div>
${u.note ? `<p class=desc>${esc(u.note)}</p>` : ''}
<ol class=steps>${STEPS.map(([k, l], i) => `<li><button class="${i < si ? 'past' : i === si ? 'now' : ''}" data-step="${k}" ${cw ? '' : 'disabled'}>${i + 1}. ${l}</button></li>`).join('')}</ol>
<div class=wfrow>
<label>번역 담당 (이름·업체)<input type=text id=wf-tr value="${esc(u.translator || '')}" ${cw ? '' : 'disabled'} placeholder="예: ○○번역 / 홍길동"></label>
<label>검수 담당<span class=pick><input type=text id=wf-rv value="${esc(rv)}" placeholder="이름 검색" autocomplete=off ${cw ? '' : 'disabled'}><span id=wf-rvlist class=picklist></span></span></label>
<label>기한<input type=date id=wf-due value="${esc(u.due || '')}" ${cw ? '' : 'disabled'}></label>
</div>
<div class=wfstat><span>변경 조문 <b>${list.length}</b></span><span>최종 번역 <b>${nFinal}/${nd.length}</b></span><span>검수 OK <b>${nOk}/${list.length}</b></span>${nFix ? `<span class=fixc>수정 필요 <b>${nFix}</b></span>` : ''}${(u.byul || []).length ? `<span>번역할 별표 <b>${u.byul.length}</b></span>` : ''}</div>
${(u.byul || []).length ? `<div class=chk-panel><div class=chk-h><b>번역할 별표</b><span class=meta>${list.length ? '조문 번역과 함께 아래 별표도 번역해 주세요' : '본문 조문 변경 없음 · 별표만 번역하면 됩니다'}</span></div><ul class=iss>${u.byul.map(b => `<li class=i${b.change === 'deleted' ? '하' : '중'}><b>${esc(CH[b.change] || '')}</b>${esc(b.label.split('<')[0].trim())}${b.label.includes('<') ? ` <span class=meta>${esc(b.label.slice(b.label.indexOf('<')))}</span>` : ''}</li>`).join('')}</ul></div>` : ''}
${(() => {
  const hasV = list.some(a => a.vendorText), aiLeft = list.filter(a => a.vendorText && a.change !== 'deleted' && !a.ai).length;
  const now = !hasV ? 1 : (nOk < list.length && si < 4) ? 2 : 3;
  const card = (n, title, sub, body) => `<div class="vstep${now === n ? ' now' : ' dim'}"><div class=vn>${n}</div><div><b>${title}</b><div class=meta>${sub}</div>${body}</div></div>`;
  return `<div class=vsteps>` +
    card(1, '번역본 올리기', hasV ? `✓ ${esc(u.vendorFile || '올린 번역본')}` : '번역업체가 보낸 번역본(.docx)', `<label class="btn up${cw ? '' : ' dis'}">${hasV ? '다시 올리기' : '번역본 올리기 (.docx)'}<input type=file id=wf-up accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" hidden ${cw ? '' : 'disabled'}></label>`) +
    card(2, '검토', hasV ? `검수 OK ${nOk}/${list.length}${nFix ? ` · 수정 필요 ${nFix}` : ''}` : '번역본을 올리면 검토할 수 있습니다', hasV ? `<button class="btn${aiRunning ? ' on' : ''}" data-act=aiall ${cw ? '' : 'disabled'}>${aiRunning ? aiLabel() : aiLeft ? `AI 검토 시작 (${aiLeft}건)` : 'AI 검토 완료'}</button> <button class=btn data-act=adoptall ${cw ? '' : 'disabled'}>번역본 전체 채택</button> <button class=btn data-act=airerun ${cw && !aiRunning ? '' : 'disabled'} title="검수 OK한 조문까지 지금의 최종 번역으로 AI 검토를 다시 합니다">재검토 (전체 ${list.filter(a => a.vendorText && a.change !== 'deleted').length}건)</button>` : '') +
    card(3, '완료', '최종 번역으로 업로드용 영문 전문 만들기', `<button class="btn primary" data-act=full-html>영문 전문 내려받기 (.html)</button> <button class=lnk data-act=full-md>.md</button>`) +
  `</div>`;
})()}`;
  const AN = Object.fromEntries(list.map(a => [a.id, analyzeAny(a, u.regKo)]));
  if (list.some(a => a.vendorText) || (u.vendorMissing || []).length || (u.vendorAddByDate || []).length) {
    const all = list.flatMap(a => AN[a.id].iss), c = sevCount(all);
    h += `<div class=chk-panel><div class=chk-h><b>번역본 정합성 검토</b><span class=meta>${esc(u.vendorFile || '')}${u.vendorAt ? ' · ' + esc(new Date(u.vendorAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })) : ''}</span></div>
<div class=chk-c><span class=c상>상 ${c.상}</span><span class=c중>중 ${c.중}</span><span class=c하>하 ${c.하}</span></div>
${(u.vendorChangedOther || []).length ? `<p class=fixc>개정되지 않은 조문의 영문이 기존 번역과 달라졌습니다: ${u.vendorChangedOther.map(x => esc(enLabel(x))).join(', ')}</p>` : ''}
${(u.vendorMissing || []).length && u.source === 'verify' ? `<p class=fixc>번역본에 없는 개정 조문: ${u.vendorMissing.map(x => esc(enLabel(x))).join(', ')}</p>` : ''}
${(u.vendorAddByDate || []).length ? `<p class=fixc>영문 머리글에 개정번호가 없어 <b>공포일로 짝지은 부칙</b>이 있습니다. 맞는 짝인지 확인해 주세요(부칙 검토 탭에서 나란히 볼 수 있음): ${u.vendorAddByDate.map(x => esc(artLabel(x))).join(', ')}</p>` : ''}
${(u.vendorExtra || []).length ? `<p class=meta>사례에 없는 조문이 번역본에 있습니다: ${u.vendorExtra.map(x => esc(enLabel(x))).join(', ')}</p>` : ''}
<div class=chk-list>${list.filter(a => AN[a.id].iss.length).map(a => { const cc = sevCount(AN[a.id].iss); return `<button class=lnk data-jump="${esc(a.id)}">${esc(enLabel(a.id))} <span class=c상>${cc.상 || ''}</span><span class=c중>${cc.중 || ''}</span><span class=c하>${cc.하 || ''}</span></button>`; }).join('') || '<span class=meta>발견된 문제가 없습니다.</span>'}</div>
<p class=meta><span class=vh>노란색</span> 번역업체가 표시한 변경 · <span class=vnh>빨간 물결 밑줄</span> 하이라이트 없이 기존 영문과 달라진 부분</p></div>`;
  }
  if (!list.length) h += `<div class=empty>${artUnsub ? ((u.byul || []).length ? '본문이 바뀐 조문이 없습니다. 위 별표만 번역하면 됩니다.' : '본문이 바뀐 조문이 없습니다. 부칙이나 시행일만 바뀐 개정일 수 있습니다.') : '불러오는 중…'}</div>`;
  for (const a of list) {
    const dEl = a.change === 'deleted';
    h += `<article class=art id="art-${esc(a.id)}">
<div class=arth><b>${esc(artLabel(a.id))}${a.kt ? `(${esc(a.kt)})` : ''}</b><span class="chg ${a.change}">${CH[a.change]}</span>${a.aiText ? `<span class=chk>${a.aiText === 'koNew' ? '개정 후' : '개정 전'} 국문은 AI 재구성 · 원문 확인</span>` : ''}${a.review === 'ok' ? '<span class=rok>검수 OK</span>' : a.review === 'fix' ? '<span class=rfix>수정 필요</span>' : ''}</div>
<details><summary>이 조문에 적용할 확정 용어</summary><pre>${esc(glossary([a], u.regKo))}</pre></details>
<div class=cols>
<div class=col>${a.sinRows ? `<div class=lb2>국문 신·구조문 (<mark class=kchg>바뀐 부분</mark>)</div>${sinHtml(a.sinRows)}` : `<div class=lb2>국문 변경 (<del>삭제</del> <ins>추가</ins>)</div><div class=dif>${a.change === 'new' ? `<ins>${esc(a.koNew).replace(/\n/g, '<br>')}</ins>` : diff(a.koOld, a.koNew)}</div>`}
${a.enOld ? `<details><summary>기존 영문 ${esc(enLabel(a.id))}${a.et ? '. ' + esc(a.et) : ''}</summary><div class=old>${esc(a.enOld).replace(/\n/g, '<br>')}</div></details>` : '<div class=meta>기존 영문 없음</div>'}</div>
<div class=col>${dEl ? `<div class=lb2>영문 처리</div><div class=old>§${esc(a.id)}. [Deleted on ${esc(u.koDate)}]</div>` : `
<div ${u.source === 'verify' ? 'hidden' : ''}>
<div class=lb2>가번역${a.draftBy ? ` <span class=meta>(${a.draftBy === 'job' ? '자동 작업' : a.draftBy === 'claude' ? 'Claude' : '화면에서 생성'})</span>` : ''}<button class="lnk" data-act=draft data-a="${esc(a.id)}" ${cw ? '' : 'disabled'}>${a.draft ? '다시 생성' : '생성'}</button>${a.draft ? `<button class=lnk data-act=copy data-a="${esc(a.id)}" ${cw ? '' : 'disabled'}>최종본으로 복사</button>` : ''}</div>
<div class=old>${a.draft ? `<b>${esc(enLabel(a.id))}. ${esc(a.draftTitle)}</b><br>${esc(a.draft).replace(/\n/g, '<br>')}` : '<span class=meta>아직 없습니다</span>'}</div>
</div>${a.vendorText !== undefined && a.vendorText !== null && a.vendorText !== '' ? `<div class=lb2>번역업체 번역본 <span class=meta>(${esc(a.vendorFile || '')})</span><button class=lnk data-act=adopt data-a="${esc(a.id)}" ${cw ? '' : 'disabled'}>최종본으로 반영</button></div>
<div class="old vendor"><b>${esc(enLabel(a.id))}. ${esc(a.vendorTitle || '')}</b><br>${vendorHtml(a, AN[a.id])}</div>
${a.change === 'modified' && a.enOld ? `<details><summary>기존 영문 대비 비교</summary><div class=dif>${diff(a.enOld, a.vendorText)}</div></details>` : ''}` : ''}
${AN[a.id].iss.length ? `<ul class=iss>${AN[a.id].iss.map(x => `<li class=i${x.lv}><b>${x.lv}</b> ${x.code ? `<span class="code c${esc(x.code[0])}">${esc(x.code)}</span>` : ''}${esc(x.msg)}</li>`).join('')}</ul>` : ''}
${aiHtml(a)}${a.vendorText && a.change !== 'deleted' ? `<button class=lnk data-act=ai data-a="${esc(a.id)}" ${cw ? '' : 'disabled'}>${a.ai ? 'AI 다시 검토' : 'AI 검토'}</button>` : ''}
<label class=f>최종 번역 조 제목</label><input type=text class=ft data-a="${esc(a.id)}" data-f=finalTitle value="${esc(a.finalTitle || '')}" placeholder="${esc(a.draftTitle || a.et || '')}" ${cw ? '' : 'disabled'}>
<label class=f>최종 번역 본문 (번역 담당이 입력, 저장은 자동)</label><textarea class=ft data-a="${esc(a.id)}" data-f=final rows=6 ${cw ? '' : 'disabled'}>${esc(a.final || '')}</textarea>`}
<label class=f>검수 메모</label><textarea class=ft data-a="${esc(a.id)}" data-f=note rows=2 ${cw ? '' : 'disabled'}>${esc(a.note || '')}</textarea>
<div class=rv><button class="btn rvok${a.review === 'ok' ? ' on' : ''}" data-act=ok data-a="${esc(a.id)}" ${cw ? '' : 'disabled'}>검수 OK</button><button class="btn rvfix${a.review === 'fix' ? ' on' : ''}" data-act=fix data-a="${esc(a.id)}" ${cw ? '' : 'disabled'}>수정 필요</button></div>
</div></div></article>`;
  }
  if (cw && si < 4) h += `<div class=wfnext><button class="btn primary" data-act=next>${STEPS[nextIdx(u)][1]} 단계로 →</button>${si === 3 ? '<span class=meta>업로드 완료로 넘기면 최종 번역이 다음 개정의 비교 기준이 됩니다.</span>' : ''}</div>`;
  return h;
}

async function newHtml(embedded) {
  const opts = idx.map(r => `<option value="${r.no}">${esc(r.regKo)}</option>`).join('');
  return `${embedded ? '' : '<div class=dh><button class="btn back" id=back>← 목록</button><h2>새 개정 등록</h2></div>'}
<p class=desc>KRX 법무포털에서 개정된 규정의 본문을 복사해 붙여 넣으면, 지금까지 반영된 국문과 조문 단위로 대조해 바뀐 조문만 골라 사례를 만듭니다. 매월 자동 확인 작업도 같은 방식으로 사례를 만듭니다.</p>
<div class=wfrow><label>규정<select id=nw-reg>${opts}</select></label><label>개정(공포)일<input type=date id=nw-date></label><label>시행일<input type=date id=nw-start></label></div>
<label class=f for=nw-text>개정 후 국문 전문 (제1조부터 부칙 전까지)</label><textarea id=nw-text rows=12 placeholder="제1조(목적) 이 규정은 …"></textarea>
<div class=wftools><button class="btn primary" data-act=cmp>대조하기</button></div><div id=nw-out></div>`;
}

// 매월 자동 점검이 담당자에게 보낸 메일(개정 목록·실패·복구)을 포털에서 그대로 본다. 개정이 없어 보내지 않은 달도 남는다.
const MAILKIND = { list: '개정 목록', fail: '점검 실패', recovered: '점검 복구' };
async function mailHtml() {
  let ms = [];
  try { const sn = await A.db.collection('meta/inbox/mails').get(); ms = sn.docs.map(d => ({ id: d.id, ...d.data() })); } catch (e) { return '<div class=empty>점검 메일을 불러오지 못했습니다. 다시 시도해 주세요.</div>'; }
  ms.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const head = `<h2 style="margin:0 0 6px">점검 메일</h2><p class=meta>매월 첫 영업일 07:30 자동 점검이 담당자 메일로 보낸 내용입니다. 개정이 없어 메일을 보내지 않은 달도 여기에 남습니다.</p>`;
  if (!ms.length) return `<div class=empty>${head}아직 기록이 없습니다. 다음 정기 점검(2027년 1월 4일 07:30)부터 여기에 쌓입니다.</div>`;
  return `<div class=mailbox>${head}${ms.map(m => `<details class=mailc${ms[0] === m ? ' open' : ''}><summary><span class="mk ${esc(m.kind)}">${esc(MAILKIND[m.kind] || m.kind)}</span><b>${esc(m.subject)}</b><span class=meta>${esc(new Date(m.at).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }))} · ${m.sent ? '메일 발송함' : '메일 보내지 않음'}</span></summary>${m.note ? `<p class=meta>${esc(m.note)}</p>` : ''}<pre class=mailb>${esc(m.body).replace(/(https?:\/\/\S+)/g, '<a href="$1" target=_blank rel=noopener>$1</a>').replace(/\[대상\]/g, '<b class=mt>[대상]</b>')}</pre></details>`).join('')}</div>`;
}
async function regsHtml() {
  const us = Object.values(updates);
  const rows = idx.map(r => {
    const open = us.filter(u => u.no === r.no && u.status !== 'done');
    const done = us.filter(u => u.no === r.no && u.status === 'done').sort((a, b) => String(b.koDate).localeCompare(String(a.koDate)))[0];
    const enD = done ? done.koDate : r.enDate;
    const gap = r.koDate > enD;
    return `<tr><td data-l="규정">${esc(r.regKo)}</td><td data-l="국문">${esc(r.koDate)}</td><td data-l="영문 반영">${esc(enD)}${gap ? ' <span class=fixc>갱신 필요</span>' : ''}</td><td data-l="미번역">${r.untranslated.length ? r.untranslated.map(artLabel).join(', ') : '—'}</td><td data-l="진행 중">${open.length ? open.map(u => `<button class=lnk data-case="${esc(Object.keys(updates).find(k => updates[k] === u))}">${esc(STEPS[stepIdx(u)][1])}</button>`).join(' ') : '—'}${r.untranslated.length && !open.some(u => u.source === 'review') && A.canWrite && !r.skipContent ? ` <button class=lnk data-act=gapcase data-no="${r.no}">미번역 조문 사례 만들기</button>` : ''}${r.skipContent ? ' <span class=meta>전면 재번역 필요</span>' : ''}</td></tr>`;
  }).join('');
  return `<div class=dh><button class="btn back" id=back>← 목록</button><h2>규정 현황</h2></div>
<p class=desc>44개 규정의 국문 최신 개정일과 영문 반영일입니다. 매월 첫 영업일 자동 확인 작업이 법무포털 "최근 제·개정규정" 목록에서 전달 개정분을 찾아 사례를 만듭니다.${job && job.note ? `<br><span class=meta>최근 확인: ${esc(job.note)}</span>` : ''}</p>
<div class=scroll><table class=stack><thead><tr><th>규정</th><th>국문 개정일</th><th>영문 반영</th><th>미번역 조문</th><th>진행 중</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

async function render() {
  if (!A) return;
  $('#list').innerHTML = listHtml();
  const el = $('#detail');
  const top = el.scrollTop;
  if (view === 'case' && cur) el.innerHTML = await caseHtml(cur);
  else if (view === 'new') el.innerHTML = await newHtml();
  else if (view === 'verify') el.innerHTML = await verifyHtml();
  else if (view === 'regs') el.innerHTML = await regsHtml();
  else if (view === 'mail') el.innerHTML = A.db ? await mailHtml() : '<div class=empty>공유 저장소에 연결되어 있을 때만 볼 수 있습니다.</div>';
  else el.innerHTML = `<div class=empty><h2 style="margin:0 0 8px">개정 번역</h2>매월 첫 영업일 오전, 자동 확인 작업이 KRX 법무포털의 <b>최근 제·개정규정</b> 목록에서 전달에 개정된 대상 규정을 찾아 바뀐 조문만 골라 사례를 만들고, 기존 영문 번역과 대조한 가번역을 붙여 둡니다. 사례를 열어 번역을 맡기고(번역 의뢰서 내보내기), 받은 번역을 입력해 검수한 뒤, 업로드용 영문 전문을 내보내면 됩니다.<br><br>번역업체 번역본을 받았으면 <b>+ 번역 검증</b>에서 신·구조문대비표(.hwp)와 번역본(.docx)을 함께 올려 검증하세요.</div>`;
  el.scrollTop = top;
  const pr = $('#progtxt'); if (pr) { const us = Object.values(updates); pr.textContent = `진행 중 ${us.filter(u => u.status !== 'done').length}건 · 완료 ${us.filter(u => u.status === 'done').length}건`; $('#pb').innerHTML = ''; }
}

function openCase(uid) {
  cur = uid; view = 'case'; arts = {}; $('#app').classList.add('open');
  if (artUnsub) { artUnsub(); artUnsub = null; }
  render();
  if (A.db) artUnsub = A.db.collection('updates/' + uid + '/articles').onSnapshot(s => {
    const n = {}; s.docs.forEach(d => n[d.id] = d.data()); arts = n;
    const ae = document.activeElement;
    if (ae && ae.classList && ae.classList.contains('ft')) { renderSoft(); return; }
    render();
  }, () => A.toast('변경 조문을 불러오지 못했습니다'));
}
function renderSoft() { $('#list').innerHTML = listHtml(); } // keep the field being typed in

// ---------- events ----------
let tmr = {}, nwResult = null;
function bind() {
  document.addEventListener('click', async e => {
    if (A.tab() !== 'upd') return;
    const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.case) { e.stopPropagation(); return openCase(t.dataset.case); }
    if (t.dataset.jump) { const el = document.getElementById('art-' + t.dataset.jump); if (el) el.scrollIntoView({ block: 'start', behavior: 'smooth' }); return; }
    if (t.dataset.wf) { view = t.dataset.wf; cur = null; $('#app').classList.add('open'); return render(); }
    if (t.dataset.step) { const u = updates[cur]; if (t.dataset.step === 'done' && u.status !== 'done') return finish(cur); return write('updates/' + cur, { status: t.dataset.step }, true); }
    const act = t.dataset.act, aid = t.dataset.a;
    if (!act) return;
    if (act === 'runjob') {
      if (runningJob || !window.KRXAWS) return;
      runningJob = true; renderSoft(); A.toast('법무포털에서 개정 여부를 확인합니다. 1~3분 걸립니다');
      const before = job ? job.lastRun : null;
      try { const r = await KRXAWS.runJob(); if (!r.ok) throw 0; } catch (e) { runningJob = false; renderSoft(); return A.toast('확인을 시작하지 못했습니다'); }
      const t0 = Date.now();
      const wait = setInterval(() => { if ((job && job.lastRun !== before) || Date.now() - t0 > 360000) { clearInterval(wait); runningJob = false; renderSoft(); A.toast(job && job.lastRun !== before ? `확인 완료: 새 사례 ${job.found || 0}건` : '확인이 오래 걸리고 있습니다. 잠시 후 목록을 확인해 주세요'); } }, 3000);
      return;
    }
    if (act === 'next') { const u = updates[cur], nx = STEPS[nextIdx(u)][0]; return nx === 'done' ? finish(cur) : write('updates/' + cur, { status: nx }, true); }
    if (act === 'draft') { t.disabled = true; t.textContent = '생성 중…'; await draft(cur, arts[aid]); return; }
    if (act === 'copy') { const a = arts[aid]; return write(`updates/${cur}/articles/${aid}`, { final: a.draft, finalTitle: a.draftTitle || a.finalTitle || '', updatedAt: new Date().toISOString(), updatedBy: A.me || null }, true); }
    if (act === 'ok' || act === 'fix') { const a = arts[aid]; const v = a.review === act ? null : act; return write(`updates/${cur}/articles/${aid}`, { review: v, reviewBy: A.me || null, reviewAt: new Date().toISOString() }, true); }
    if (act === 'draftall') {
      if (drafting) { drafting.stop = true; return; }
      drafting = { stop: false }; render();
      const todo = caseArts().filter(a => a.change !== 'deleted' && !a.draft);
      let n = 0; for (const a of todo) { if (drafting.stop) break; const ok = await draft(cur, a); if (!ok) break; n++; }
      drafting = null; A.toast(`가번역 ${n}건 생성`); return render();
    }
    if (act === 'brief') return exportBrief(cur);
    if (act === 'briefdocx') return exportBriefDocx(cur);
    if (act === 'verify') return startVerify();
    if (act === 'sin-cmp' || act === 'sin-edit') { const v = act.slice(4); vf.sinView = vf.sinView === v ? '' : v; return render(); }
    if (act === 'sin-save') { sinApplyEdits(); return render(); }
    if (act === 'sin-del') { sinApplyEdits(); vf.sinView = 'edit'; (vf.sin || []).splice(+t.dataset.i, 1); if (!vf.sin.length) vf.sin = null; return render(); }
    if (act === 'sin-add') { sinApplyEdits(); vf.sinView = 'edit'; vf.sin = vf.sin || []; vf.sin.push({ id: '', kt: '', change: 'modified', rows: [], koOld: '', koNew: '', changes: [], frags: [], paras: [], items: [], warn: ['담당자가 직접 추가한 조문'] }); vf.sinRes = vf.sinRes || { warnings: [], arts: [] }; return render(); }
    if (act === 'ai') { t.disabled = true; t.textContent = 'AI 검토 중…'; await aiReview(cur, arts[aid]); return; }
    if (act === 'aiall') return aiAll(cur);
    if (act === 'airerun') { const n = caseArts().filter(a => a.vendorText && a.change !== 'deleted').length; if (!confirm(`검수 OK한 조문을 포함해 ${n}개 조문을 지금의 최종 번역 기준으로 다시 검토합니다.\n조문당 2~3분 걸리고, 기존 AI 검토 결과는 새 결과로 바뀝니다. 계속할까요?`)) return; return aiAll(cur, true); }
    if (act === 'aiapply') return aiApply(aid, +t.dataset.i);
    if (act === 'adopt') { const a = arts[aid]; return write(`updates/${cur}/articles/${aid}`, { final: a.vendorText, finalTitle: a.vendorTitle || a.finalTitle || '', updatedAt: new Date().toISOString(), updatedBy: A.me || null }, true); }
    if (act === 'adoptall') { let n = 0; for (const a of caseArts().filter(x => x.vendorText)) { await write(`updates/${cur}/articles/${a.id}`, { final: a.vendorText, finalTitle: a.vendorTitle || a.finalTitle || '', updatedAt: new Date().toISOString(), updatedBy: A.me || null }, true); n++; } A.toast(`${n}개 조문을 최종본으로 반영했습니다`); return; }
    if (act === 'full-md') return exportFull(cur, 'md');
    if (act === 'full-html') return exportFull(cur, 'html');
    if (act === 'cmp') return doCompare();
    if (act === 'mk') return doCreate();
    if (act === 'gapcase') return gapCase(t.dataset.no);
    if (act === 'finish-yes') return finish(cur, true);
    if (act === 'finish-no') return render();
  }, true);
  document.addEventListener('change', e => {
    if (A.tab() !== 'upd') return;
    const t = e.target;
    if (t.id === 'wf-up' && t.files[0]) { const f = t.files[0]; t.value = ''; upload(f); }
    if (t.id === 'vf-sin' && t.files[0]) { const f = t.files[0]; t.value = ''; onSinFile(f); }
    if (t.id === 'vf-doc' && t.files[0]) { const f = t.files[0]; t.value = ''; onDocFile(f); }
    if (t.id === 'vf-reg') { vf.no = t.value; render(); }
  });
  document.addEventListener('input', e => {
    if (A.tab() !== 'upd') return;
    const t = e.target;
    if (t.classList.contains('ft')) { const k = t.dataset.a + t.dataset.f; clearTimeout(tmr[k]); tmr[k] = setTimeout(() => write(`updates/${cur}/articles/${t.dataset.a}`, { [t.dataset.f]: t.value, updatedAt: new Date().toISOString(), updatedBy: A.me || null }, true), 700); }
    if (t.id === 'wf-tr' || t.id === 'wf-due') { clearTimeout(tmr[t.id]); tmr[t.id] = setTimeout(() => write('updates/' + cur, t.id === 'wf-tr' ? { translator: t.value } : { due: t.value }, true), 600); }
    if (t.id === 'wf-rv' && A.user) A.user.search(t.value).then(hits => { const l = $('#wf-rvlist'); if (!l) return; l.innerHTML = ''; hits.forEach(h => { const b = document.createElement('button'); b.className = 'pk'; b.textContent = h.name + (h.isMe ? ' (나)' : ''); b.onclick = () => { write('updates/' + cur, { reviewer: h.id }, true); l.innerHTML = ''; }; l.appendChild(b); }); });
  });
  document.addEventListener('focusin', e => { if (A.tab() === 'upd' && e.target.id === 'wf-rv' && A.user) e.target.dispatchEvent(new Event('input', { bubbles: true })); });
  document.addEventListener('focusout', e => { if (A.tab() === 'upd' && e.target.classList && e.target.classList.contains('ft')) setTimeout(() => { if (!document.activeElement || !document.activeElement.classList.contains('ft')) render(); }, 900); });
}

async function doCompare() {
  const no = $('#nw-reg').value, text = $('#nw-text').value, r = idx.find(x => x.no === no);
  const parsed = parseKo(text);
  if (!parsed.length) { $('#nw-out').innerHTML = '<p class=fixc>조문을 찾지 못했습니다. "제1조(목적) …"처럼 조문 제목이 줄 맨 앞에 오도록 붙여 넣어 주세요.</p>'; return; }
  const res = await compare(no, parsed);
  nwResult = { no, r, res };
  const c = { new: 0, modified: 0, deleted: 0 }; res.changes.forEach(x => c[x.change]++);
  $('#nw-out').innerHTML = `<div class=wfstat><span>읽은 조문 <b>${res.parsed}</b></span><span>바뀌지 않음 <b>${res.same}</b></span><span>신설 <b>${c.new}</b></span><span>개정 <b>${c.modified}</b></span><span>삭제 <b>${c.deleted}</b></span></div>
${res.changes.length ? `<ul class=chl>${res.changes.map(x => `<li><span class="chg ${x.change}">${CH[x.change]}</span> ${esc(artLabel(x.id))}${x.kt ? `(${esc(x.kt)})` : ''}</li>`).join('')}</ul><div class=wftools><button class="btn primary" data-act=mk ${A.canWrite ? '' : 'disabled'}>이 ${res.changes.length}개 조문으로 사례 만들기</button></div>` : '<p class=meta>바뀐 조문이 없습니다.</p>'}`;
}
async function doCreate() {
  if (!nwResult) return;
  const { no, r, res } = nwResult, prev = await prevDate(no);
  const uid = await createCase({ no, regKo: r.regKo, regEn: r.regEn, koDate: $('#nw-date').value, startDate: $('#nw-start').value, prevKoDate: prev, source: 'manual', uid: 'u-' + no + '-m' + Date.now().toString(36) }, res.changes);
  if (uid) { A.toast('사례를 만들었습니다'); nwResult = null; openCase(uid); }
}
async function prevDate(no) { const r = idx.find(x => x.no === no); const d = Object.values(updates).filter(u => u.no === no && u.status === 'done').map(u => u.koDate).sort().pop(); return d || r.koDate; }
async function gapCase(no) {
  const r = idx.find(x => x.no === no), { arts: e } = await effective(no);
  const ch = e.filter(a => r.untranslated.includes(a.id) && !a.en).map(a => ({ id: a.id, change: 'new', kt: a.kt, koOld: '', koNew: a.ko, enOld: '', et: '' }));
  const uid = await createCase({ no, regKo: r.regKo, regEn: r.regEn, koDate: r.koDate, prevKoDate: r.enDate, source: 'review', uid: 'u-' + no + '-gap', note: '국문 현행본에는 있으나 영문 번역본에 없는 조문입니다.' }, ch);
  if (uid) openCase(uid);
}
async function finish(uid, confirmed) {
  const u = updates[uid], list = caseArts();
  const incomplete = list.filter(a => a.review !== 'ok' || (a.change !== 'deleted' && !a.final?.trim()));
  if (incomplete.length) {
    A.toast('최종 번역 입력 및 검수 OK 필요: ' + incomplete.map(a=>artLabel(a.id)).join(', ')); return;
  }
  if (!confirmed) {
    const box = document.createElement('div'); box.className = 'confirm';
    box.innerHTML = `<b>업로드 완료로 넘길까요?</b><p>검수 OK한 최종 번역을 다음 개정의 비교 기준으로 저장합니다.</p><button class="btn primary" data-act=finish-yes>업로드 완료</button> <button class=btn data-act=finish-no>취소</button>`;
    const nx = document.querySelector('.wfnext') || document.querySelector('.steps'); nx.after(box); box.scrollIntoView({ block: 'center' }); return;
  }
  for (const a of list) {
    const body = a.change === 'deleted' ? { ko: a.koNew || '삭제', kt: a.kt || '', en: '', et: `[Deleted on ${u.koDate}]`, del: true } : { ko: a.koNew, kt: a.kt || '', en: a.final || a.draft || '', et: a.finalTitle || a.draftTitle || a.et || '', del: false };
    if (!(await write(`current/${u.no}/articles/${a.id}`, { ...body, ...(a.id.startsWith('add-') ? {enOld:a.enOld || '', addenda:a.addenda || null} : {}), koDate: u.koDate, upd: uid, at: new Date().toISOString() }))) return;
  }
  if (u.bookid) await write('current/' + u.no, { bookid: u.bookid, koDate: u.koDate, upd: uid, at: new Date().toISOString() });
  await write('updates/' + uid, { status: 'done', doneAt: new Date().toISOString(), doneBy: A.me || null }, true);
  ovCache[u.no] = null; A.toast('업로드 완료로 기록했습니다');
}

window.KRXWF = {
  async init(api) {
    A = api; bind();
    try { idx = await fetch('baseline/index.json').then(r => r.json()); } catch (e) { idx = []; }
    try { cfgRules = await fetch('tools/translation_rules.md').then(r => r.text()); } catch (e) { cfgRules = ''; }
    if (!A.db) { if (A.tab() === 'upd') render(); return; }
    A.db.collection('updates').onSnapshot(s => { const n = {}; s.docs.forEach(d => n[d.id] = d.data()); updates = n; A.counts(Object.values(n).filter(u => u.status !== 'done').length); if (A.tab() === 'upd') { const ae = document.activeElement; if (view === 'new' || view === 'verify' || (ae && (ae.classList.contains('ft') || ['wf-tr', 'wf-rv', 'wf-due'].includes(ae.id)))) renderSoft(); else render(); } }, () => A.toast('개정 사례를 불러오지 못했습니다'));
    A.db.doc('meta/job').onSnapshot(s => { job = s.exists ? s.data() : null; if (A.tab() === 'upd') renderSoft(); }, () => {});
  },
  render, leave() { if (artUnsub) { artUnsub(); artUnsub = null; } }
};
}
