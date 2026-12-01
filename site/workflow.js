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
const SRC = { auto: '자동 감지', manual: '직접 등록', review: '검토 결과', verify: '번역 검증', sin: '신구조문 업로드' };
let runningJob = false, A = null, idx = [], updates = {}, cur = null, view = 'list', arts = {}, artUnsub = null, baseCache = {}, ovCache = {}, cfgRules = '', job = null, building = null, drafting = null;
const chain = {};
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sid = x => String(x).split('-').map(Number);
const cmpId = (a, b) => { const x = sid(a), y = sid(b); return x[0] - y[0] || (x[1] || 0) - (y[1] || 0); };
const norm = s => String(s || '').replace(/\s+/g, '');
const TOK = s => (s || '').match(/[가-힣A-Za-z0-9.,%]+|\s+|[^\s가-힣A-Za-z0-9]/g) || [];
const artLabel = id => '제' + id.replace('-', '조의') + (id.includes('-') ? '' : '조');
const enLabel = id => '§' + id;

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
function glossary() {
  const dec = A.dec();
  return A.G.map(g => { const d = dec[g.id]; const en = d && d.status === 'accept' && d.choice ? d.choice : g.rec; return `- ${g.ko} → ${en}`; }).join('\n');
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
  const prompt = `${cfgRules}\n\n## 용어집\n${glossary()}\n\n## 작업\n규정: ${u.regKo} (${u.regEn})\n조문: ${artLabel(a.id)} (${enLabel(a.id)}), 변경 구분: ${CH[a.change]}\n\n### 국문 (개정 전)\n${a.koOld || '(없음: 신설 조문)'}\n\n### 국문 (개정 후)\n${a.koNew}\n\n### 기존 영문 번역\n${a.et ? enLabel(a.id) + '. ' + a.et + '\n' : ''}${a.enOld || '(없음)'}\n\n위 규칙에 따라 개정 후 국문의 영문 번역을 만들어라. 기존 영문 번역에서 국문이 바뀌지 않은 부분은 그대로 유지한다. JSON 하나로만 답하라: {"title": "영문 조 제목(§ 번호 제외)", "text": "영문 본문"}`;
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
  let md = `# 번역 의뢰서: ${u.regKo}\n\n- 영문 명칭: ${u.regEn}\n- 국문 개정일: ${u.koDate || '-'}${u.startDate ? ` (시행 ${u.startDate})` : ''}\n- 변경 조문: 신설 ${u.counts.new} · 개정 ${u.counts.modified} · 삭제 ${u.counts.deleted}\n- 번역 담당: ${u.translator || '-'}\n- 기한: ${u.due || '-'}${(u.byul || []).length ? `\n\n## 번역할 별표\n\n${u.byul.map(x => `- ${x.label.split('<')[0].trim()} (${CH[x.change] || ''})`).join('\n')}` : ''}\n\n## 번역 규칙\n\n${cfgRules.replace(/^# .*\n/, '')}\n\n## 용어집\n\n${glossary()}\n\n## 조문\n`;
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
    return { id: a.id, title: a.title, text: t, hl: m };
  };
  for (const p of ps) {
    const mm = p.text.match(/^\s*§\s?(\d+)(?:-(\d+))?(?:\.\s*|\s+)(?=[A-Z\[(]|$)(.*)$/);
    if (mm && p.text.trim().length < 220) { c = { id: mm[1] + (mm[2] ? '-' + mm[2] : ''), title: mm[3].trim(), paras: [] }; out.push(c); continue; }
    if (c) c.paras.push(p);
  }
  return { arts: out.map(pack), whole: pack({ id: '', title: '', paras: ps.filter(p => p.text.trim()) }) };
}
async function upload(file) {
  if (!/\.docx$/i.test(file.name)) { A.toast('.docx 파일만 올릴 수 있습니다'); return; }
  let paras; try { paras = await KRXDOCX.read(file); } catch (e) { A.toast('문서를 읽지 못했습니다. Word(.docx) 파일인지 확인해 주세요'); return; }
  const { arts: va, whole } = splitVendor(paras), list = caseArts(), need = list.filter(a => a.change !== 'deleted');
  if (!va.length && need.length === 1 && whole.text) va.push({ ...whole, id: need[0].id });
  const ids = new Set(list.map(a => a.id)), now = new Date().toISOString();
  let n = 0;
  for (const v of va) if (ids.has(v.id)) { await write(`updates/${cur}/articles/${v.id}`, { vendorText: v.text, vendorTitle: v.title, vendorHl: v.hl.flat(), vendorFile: file.name, vendorAt: now, vendorBy: A.me || null }, true); n++; }
  const missing = need.filter(a => !va.some(v => v.id === a.id)).map(a => a.id), extra = va.filter(v => !ids.has(v.id)).map(v => v.id);
  const patch = { vendorFile: file.name, vendorAt: now, vendorMissing: missing, vendorExtra: extra };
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
function kw(g) { return g.ko.replace(/\s*\(.*$/, '').replace(/\(.*$/, '').trim(); }

function analyze(a) {
  const iss = [], v = a.vendorText || '', ko = a.koNew || '', base = a.change === 'modified' ? (a.enOld || '') : '';
  const add = (lv, msg) => iss.push({ lv, msg });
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
  const dec = A.dec();
  for (const g of A.G) {
    const w = kw(g); if (!w || !ko.includes(w)) continue;
    const d = dec[g.id], target = d && d.status === 'accept' && d.choice ? d.choice : g.rec;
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
function parseSin(blocks) {
  const rows = [];
  for (const b of blocks) if (b.type === 'table' && b.rows.length && b.rows[0].length >= 2) {
    // find the 현행 / 개정 columns from the header (some tables add a 비고 column on the right)
    const hi = b.rows.findIndex(r => r.some(c => /^현행$/.test(String(c).replace(/\s/g, ''))));
    const head = hi >= 0 ? b.rows[hi].map(c => String(c).replace(/\s/g, '')) : [];
    let oc = head.findIndex(c => c === '현행'), nc = head.findIndex(c => /^개정/.test(c));
    if (oc < 0) oc = 0; if (nc < 0) nc = Math.min(1, b.rows[0].length - 1);
    for (const r of b.rows) rows.push([cleanCell(r[oc]), cleanCell(r[nc])]);
  }
  const body = rows.filter(([o, n]) => (o || n) && !(/^현행$/.test(o.replace(/\s/g, '')) && /^개정/.test(n.replace(/\s/g, ''))));
  const arts = []; let cur = null;
  for (const [o, n] of body) {
    const mh = n.match(RE_HEAD) || o.match(RE_HEAD);
    if (mh && (RE_HEAD.test(n) || RE_HEAD.test(o))) {
      const id = mh[1] + (mh[2] ? '-' + mh[2] : '');
      if (!cur || cur.id !== id) { cur = { id, kt: (mh[3] || '').trim(), change: 'modified', rows: [], para: 0 }; arts.push(cur); }
      if (RE_NEW.test(o)) cur.change = 'new';
      if (RE_DEL.test(n.replace(RE_HEAD, '').trim()) || RE_DEL.test(n)) cur.change = 'deleted';
    }
    if (!cur) continue;
    cur.rows.push({ o, n });
  }
  for (const a of arts) {
    const frags = [], paras = new Set(), items = [];
    let p = 0;
    for (const r of a.rows) {
      const lead = (r.n.replace(RE_HEAD, '').trim() || r.o.replace(RE_HEAD, '').trim());
      const mc = lead.match(new RegExp('^([' + CIRC + '])')); if (mc) p = CIRC.indexOf(mc[1]) + 1;
      const mi = lead.match(/^(\d+)(?:의(\d+))?\.\s/);
      const f = a.change === 'new' ? [r.n.replace(RE_HEAD, '').trim()].filter(Boolean) : RE_NEW.test(r.o) ? [r.n.replace(new RegExp('^\\s*[' + CIRC + ']\\s*'), '').trim()] : fragsOf(r.n);
      if (f.length) { frags.push(...f); if (p) paras.add(p); if (mi) items.push((p || 0) + ':' + mi[1] + (mi[2] ? '-' + mi[2] : '')); if (RE_NEW.test(r.o) && mc) r.newPara = p; }
    }
    a.frags = frags; a.paras = [...paras]; a.items = items;
    a.koOld = a.rows.map(r => r.o).join('\n'); a.koNew = a.rows.map(r => r.n).join('\n');
  }
  return arts.filter(a => a.frags.length || a.change !== 'modified');
}
function sinHtml(rows) {
  const fmt = s => esc(s).replace(/(-{2,}|―{2,})/g, '<span class=same>$1</span>').replace(/(\(\s*(?:생\s*략|현\s*행\s*과\s*같\s*음)\s*\)|&lt;\s*신\s*설\s*&gt;|&lt;\s*삭\s*제\s*&gt;)/g, '<span class=same>$1</span>');
  const nfmt = s => { if (RE_NEW.test(s) || RE_DEL.test(s)) return fmt(s); const e = esc(s); return e.split(/(-{2,}|―{2,}|\(\s*(?:생\s*략|현\s*행\s*과\s*같\s*음)\s*\))/).map((x, i) => i % 2 ? `<span class=same>${x}</span>` : (x.replace(RE_HEAD, '').trim() && /[가-힣A-Za-z0-9]/.test(x.replace(new RegExp('^\\s*[' + CIRC + ']'), '').replace(/^\s*\d+\.\s*/, '')) && !RE_HEAD.test(x) ? `<mark class=kchg>${x}</mark>` : x)).join(''); };
  return `<div class=sint><div class=sinh><span>현행</span><span>개정</span></div>${rows.map(r => `<div class=sinr><div>${fmt(r.o)}</div><div>${RE_NEW.test(r.o) ? `<mark class=kchg>${esc(r.n)}</mark>` : nfmt(r.n)}</div></div>`).join('')}</div>`;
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

function analyzeSin(a) {
  const iss = [], add = (lv, msg) => iss.push({ lv, msg }), res = { iss, ins: null };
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
  const dec = A.dec();
  for (const g of A.G) {
    const w = kw(g); if (!w || !F.includes(w)) continue;
    const d = dec[g.id], target = d && d.status === 'accept' && d.choice ? d.choice : g.rec;
    for (const x of g.vars.filter(z => z.avoid && !/\(단독\)/.test(z.v))) { const term = x.v.replace(/\s*\(.*\)$/, ''); if (target.toLowerCase().includes(term.toLowerCase())) continue; if (new RegExp('\\b' + term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(changed)) add(g.pri === '상' ? '상' : '중', `용어: "${g.ko}"는 "${target}"로 통일합니다 (번역본: "${term}")`); }
  }
  for (const m of v.matchAll(/\ba (ETNs?|ELWs?|ETFs?|(?!one\b|once\b)[aeio][a-z]{3,})\b/g)) add('하', `관사: "a ${m[1]}" → "an ${m[1]}"`);
  for (const m of v.matchAll(/\ban ((?!hour|honest|honou?r|heir)[b-df-gj-np-tv-z][a-z]{2,})\b/g)) add('하', `관사: "an ${m[1]}" → "a ${m[1]}"`);
  if (/\bit deems difficult|\bExchange deems difficult/.test(v)) add('하', '"deems difficult" → "it is deemed difficult" / "deems it difficult"');
  if (/\[\$\s?\d/.test(v)) add('하', '"$" 기호를 "§"로 고쳐야 합니다');
  return res;
}
const analyzeAny = a => a.koFrag ? analyzeSin(a) : analyze(a);

// ---------- AI review ----------
async function aiReview(uid, a) {
  const s = await claude.use('sample');
  if (!s) { A.toast('이 화면에서는 AI 검토를 쓸 수 없습니다'); return false; }
  const u = updates[uid];
  const ko = a.sinRows ? a.sinRows.map(r => `현행: ${r.o}\n개정: ${r.n}`).join('\n') : `개정 전: ${a.koOld}\n개정 후: ${a.koNew}`;
  const prompt = `너는 한국거래소(KRX) 규정의 공식 영문 번역을 검수하는 전문가다. 아래 조문의 국문이 개정되어 번역업체가 새 영문을 보냈다. 새 영문을 검토해 고칠 부분을 제안하라.

검토 기준
1. 국문 개정 내용이 새 영문에 빠짐없이 정확하게 반영되었는가 (신·구조문대비표의 "개정" 칸에서 "-----"는 현행과 같은 부분, 글자로 적힌 부분이 바뀐 부분이다)
2. 국문이 바뀌지 않은 부분의 영문을 기존 번역과 다르게 바꾸지 않았는가 (불필요한 변경)
3. 번역의 정확성과 적절성: 경계값(이상/이하/초과/미만), 수치, 조문 인용 표기(제N조의M → §N-M), 개정일 표기, 용어집, 문법·관사, 법령 영문 문체

## 번역 규칙
${cfgRules}

## 용어집
${glossary()}

## 대상
규정: ${u.regKo} (${u.regEn}) ${artLabel(a.id)}${a.kt ? `(${a.kt})` : ''} · ${CH[a.change]}

### 국문 신·구조문
${ko}

### 국문 바뀐 부분
${(a.koFrag || []).map(f => '- ' + f).join('\n') || '(대비표 참조)'}

### 기존 영문 (현행 공식 번역)
${a.et ? enLabel(a.id) + '. ' + a.et + '\n' : ''}${a.enOld || '(없음)'}

### 새 영문 (번역업체)
${a.vendorTitle ? enLabel(a.id) + '. ' + a.vendorTitle + '\n' : ''}${a.vendorText}

JSON 하나로만 답하라:
{"overall": "한 줄 총평(한국어)", "items": [{"severity": "상|중|하", "type": "반영 누락|오역|불필요한 변경|용어|형식|문법·문체", "quote": "새 영문에서 고칠 부분을 원문 그대로 짧게 (없으면 빈 문자열)", "suggestion": "quote를 대신할 영문 (quote가 비면 추가할 영문)", "reason": "이유 (한국어, 국문 근거 포함)"}]}
고칠 것이 없으면 items는 빈 배열로 둔다. 기존 번역의 문체를 존중하고, 사소한 취향 차이는 제안하지 않는다.`;
  try {
    const r = await s.json(prompt, { modelTier: 'default', cache: false });
    const items = Array.isArray(r && r.items) ? r.items.filter(x => x && (x.reason || x.suggestion)).slice(0, 20).map(x => ({ severity: ['상', '중', '하'].includes(x.severity) ? x.severity : '중', type: String(x.type || ''), quote: String(x.quote || ''), suggestion: String(x.suggestion || ''), reason: String(x.reason || '') })) : [];
    await write(`updates/${uid}/articles/${a.id}`, { ai: { overall: String((r && r.overall) || ''), items, at: new Date().toISOString(), applied: [], model: (r && r._model) || '', backup: !!(r && r._backup) } }, true);
    return true;
  } catch (e) {
    A.toast(e && e.code === 'not_granted' ? 'AI 검토 사용이 허용되지 않았습니다' : e && e.code === 'rate_limited' ? '요청이 많아 잠시 후 다시 시도해 주세요' : 'AI 검토를 하지 못했습니다');
    return false;
  }
}
function aiHtml(a) {
  if (!a.ai) return '';
  const ap = new Set(a.ai.applied || []);
  return `<div class=aibox><div class=lb2><b>AI 검토</b><span class=meta>${esc(new Date(a.ai.at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }))}${a.ai.model ? ` · Gemini ${esc(a.ai.model)}${a.ai.backup ? ' (예비 모델)' : ''}` : ''}</span></div>${a.ai.overall ? `<p class=aiov>${esc(a.ai.overall)}</p>` : ''}${a.ai.items.length ? `<ol class=ail>${a.ai.items.map((x, i) => `<li class=i${esc(x.severity)}><div><b>${esc(x.severity)}</b> <span class=meta>${esc(x.type)}</span></div>${x.quote ? `<div class=aiq><del>${esc(x.quote)}</del></div>` : ''}${x.suggestion ? `<div class=aiq><ins>${esc(x.suggestion)}</ins></div>` : ''}<div class=air>${esc(x.reason)}</div>${x.suggestion ? `<button class=lnk data-act=aiapply data-a="${esc(a.id)}" data-i="${i}" ${A.canWrite && !ap.has(i) ? '' : 'disabled'}>${ap.has(i) ? '반영함' : '수정안 반영'}</button>` : ''}</li>`).join('')}</ol>` : '<p class=meta>고칠 부분을 찾지 못했습니다.</p>'}</div>`;
}
async function aiApply(aid, i) {
  const a = arts[aid], x = a.ai.items[i]; let t = a.final || a.vendorText || a.draft || '';
  if (x.quote && t.includes(x.quote)) t = t.replace(x.quote, x.suggestion);
  else if (!x.quote) t = t.replace(/\s*$/, '') + '\n' + x.suggestion;
  else { A.toast('번역문에서 해당 부분을 찾지 못했습니다. 최종 번역란에서 직접 고쳐 주세요'); return; }
  await write(`updates/${cur}/articles/${aid}`, { final: t, finalTitle: a.finalTitle || a.vendorTitle || '', ai: { ...a.ai, applied: [...(a.ai.applied || []), +i] }, updatedAt: new Date().toISOString(), updatedBy: A.me || null }, true);
}
let aiRunning = null;
async function aiAll(uid) {
  if (aiRunning) { aiRunning.stop = true; return; }
  aiRunning = { stop: false }; render();
  const todo = caseArts().filter(a => a.vendorText && a.change !== 'deleted' && !a.ai);
  let n = 0; for (const a of todo) { if (aiRunning.stop) break; if (!(await aiReview(uid, a))) break; n++; }
  aiRunning = null; A.toast(`AI 검토 ${n}건 완료`); render();
}

// ---------- 번역 검증 화면 ----------
let vf = { sin: null, sinName: '', doc: null, docName: '', no: '', busy: false };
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
<div class=vstep><div class=vn>1</div><div><b>신·구조문대비표</b><div class=meta>.hwp 또는 .hwpx</div><label class="btn up">파일 선택<input type=file id=vf-sin accept=".hwp,.hwpx" hidden></label> <span class=meta>${esc(vf.sinName || '')}</span>${vf.sin ? `<div class=okline>바뀐 조문 ${vf.sin.length}개를 찾았습니다</div>` : ''}</div></div>
<div class=vstep><div class=vn>2</div><div><b>규정</b><div class=meta>대비표의 조문 제목으로 자동 선택됩니다</div><select id=vf-reg><option value="">규정 선택</option>${opts}</select><div class=wfrow><label>개정(공포)일<input type=date id=vf-date></label><label>시행일<input type=date id=vf-start></label></div></div></div>
<div class=vstep><div class=vn>3</div><div><b>새 번역본</b><div class=meta>.docx · 조문마다 "§번호. 제목" 줄로 시작 (전문이든 개정 조문만이든 가능)</div><label class="btn up">파일 선택<input type=file id=vf-doc accept=".docx" hidden></label> <span class=meta>${esc(vf.docName || '')}</span>${vf.doc ? `<div class=okline>번역본에서 조문 ${vf.doc.arts.length}개를 읽었습니다</div>` : ''}</div></div>
</div>
${match}
<div class=wftools><button class="btn primary big" data-act=verify ${vf.sin && vf.doc && vf.no && A.canWrite && !vf.busy ? '' : 'disabled'}>${vf.busy ? '검증 준비 중…' : '검증 시작'}</button><span class=meta>시작하면 사례가 만들어지고 규칙 검사와 AI 검토가 이어서 진행됩니다.</span></div>
<details class=alt><summary>신·구조문대비표 없이 개정 후 국문 전문을 붙여 넣어 바뀐 조문 찾기</summary>${await newHtml(true)}</details>`;
}
async function onSinFile(f) {
  try { const r = await KRXHWP.read(f); const arts = parseSin(r.blocks); if (!arts.length) { A.toast('대비표에서 바뀐 조문을 찾지 못했습니다'); return; } vf.sin = arts; vf.sinName = f.name; vf.no = (await guessReg(arts)) || vf.no; }
  catch (e) { A.toast(e && e.message === 'distribution' ? '배포용(보호된) 한글 문서는 읽을 수 없습니다' : e && e.message === 'password' ? '암호가 걸린 문서입니다' : '한글 문서를 읽지 못했습니다'); return; }
  render();
}
async function onDocFile(f) {
  try { const paras = await KRXDOCX.read(f); const sp = splitVendor(paras); if (!sp.arts.length) { A.toast('번역본에서 "§번호. 제목" 형식의 조문을 찾지 못했습니다'); return; } vf.doc = sp; vf.docName = f.name; }
  catch (e) { A.toast('번역본(.docx)을 읽지 못했습니다'); return; }
  render();
}
async function startVerify() {
  if (vf.busy) return; vf.busy = true; render();
  const r = idx.find(x => x.no === vf.no), { arts: base } = await effective(vf.no), bm = Object.fromEntries(base.map(x => [x.id, x])), dm = Object.fromEntries(vf.doc.arts.map(x => [x.id, x]));
  const now = new Date().toISOString(), uid = 'v-' + vf.no + '-' + Date.now().toString(36);
  const counts = { new: 0, modified: 0, deleted: 0 }; vf.sin.forEach(s => counts[s.change]++);
  const other = vf.doc.arts.filter(x => !vf.sin.some(s => s.id === x.id) && bm[x.id] && bm[x.id].en && norm(bm[x.id].en) !== norm(x.text)).map(x => x.id);
  const ok = await write('updates/' + uid, { no: vf.no, regKo: r.regKo, regEn: r.regEn, bookid: '', koDate: ($('#vf-date') || {}).value || '', startDate: ($('#vf-start') || {}).value || '', prevKoDate: await prevDate(vf.no), source: 'verify', status: 'review', counts, translator: '', reviewer: null, due: '', note: '', sinFile: vf.sinName, vendorFile: vf.docName, vendorAt: now, vendorMissing: vf.sin.filter(s => s.change !== 'deleted' && !dm[s.id]).map(s => s.id), vendorExtra: [], vendorChangedOther: other, createdAt: now, createdBy: A.me || null });
  if (!ok) { vf.busy = false; render(); return; }
  for (const s of vf.sin) {
    const b = bm[s.id] || {}, d = dm[s.id];
    await write(`updates/${uid}/articles/${s.id}`, { id: s.id, change: s.change, kt: s.kt || b.kt || '', koOld: s.koOld, koNew: s.koNew, sinRows: s.rows.map(x => ({ o: x.o, n: x.n })), koFrag: s.frags, koParas: s.paras, koItems: s.items, enOld: b.en || '', et: b.et || '', draft: '', draftTitle: '', final: '', finalTitle: '', review: null, note: '', vendorText: d ? d.text : '', vendorTitle: d ? d.title : '', vendorHl: d ? d.hl.flat() : [], vendorFile: vf.docName, vendorAt: now, updatedAt: now });
  }
  vf = { sin: null, sinName: '', doc: null, docName: '', no: '', busy: false };
  openCase(uid);
  setTimeout(() => aiAll(uid), 1500);
}

// ---------- brief .docx ----------
async function exportBriefDocx(uid) {
  const u = updates[uid], list = caseArts();
  const gl = glossary().split('\n').map(l => l.replace(/^- /, '').split(' → '));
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
  let h = `<div class=lhead><span>${esc(jobLine)}</span></div><div class=wfbtns><button class="btn${view === 'verify' ? ' on' : ''}" data-wf=verify>+ 번역 검증</button><button class="btn${view === 'regs' ? ' on' : ''}" data-wf=regs>규정 현황</button>${A.canWrite ? `<button class=btn data-act=runjob ${runningJob ? 'disabled' : ''}>${runningJob ? '확인 중…' : '지금 확인'}</button>` : ''}</div>`;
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
<div class=wfstat><span>변경 조문 <b>${list.length}</b></span><span>가번역 <b>${nDraft}/${nd.length}</b></span><span>최종 번역 <b>${nFinal}/${nd.length}</b></span><span>검수 OK <b>${nOk}/${list.length}</b></span>${nFix ? `<span class=fixc>수정 필요 <b>${nFix}</b></span>` : ''}${(u.byul || []).length ? `<span>번역할 별표 <b>${u.byul.length}</b></span>` : ''}</div>
${(u.byul || []).length ? `<div class=chk-panel><div class=chk-h><b>번역할 별표</b><span class=meta>${list.length ? '조문 번역과 함께 아래 별표도 번역해 주세요' : '본문 조문 변경 없음 · 별표만 번역하면 됩니다'}</span></div><ul class=iss>${u.byul.map(b => `<li class=i${b.change === 'deleted' ? '하' : '중'}><b>${esc(CH[b.change] || '')}</b>${esc(b.label.split('<')[0].trim())}${b.label.includes('<') ? ` <span class=meta>${esc(b.label.slice(b.label.indexOf('<')))}</span>` : ''}</li>`).join('')}</ul></div>` : ''}
<div class=wftools>
<button class=btn data-act=draftall ${cw && nd.length ? '' : 'disabled'}>${drafting ? '가번역 생성 중… (중지)' : `가번역 생성 (${nd.length - nDraft}건 남음)`}</button>
${list.some(a => a.vendorText) ? `<button class="btn${aiRunning ? ' on' : ''}" data-act=aiall ${cw ? '' : 'disabled'}>${aiRunning ? 'AI 검토 중… (중지)' : `AI 검토 (${list.filter(a => a.vendorText && a.change !== 'deleted' && !a.ai).length}건 남음)`}</button>` : ''}
<button class=btn data-act=briefdocx>번역 의뢰서 (.docx)</button>
<label class="btn up${cw ? '' : ' dis'}">번역본 업로드 (.docx)<input type=file id=wf-up accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" hidden ${cw ? '' : 'disabled'}></label>
${list.some(a => a.vendorText) ? `<button class=btn data-act=adoptall ${cw ? '' : 'disabled'}>번역본을 모두 최종본으로</button>` : ''}
<button class=btn data-act=brief>의뢰서 (.md)</button>
<button class=btn data-act=full-md>업로드용 영문 전문 (.md)</button>
<button class=btn data-act=full-html>업로드용 영문 전문 (.html)</button>
</div>`;
  const AN = Object.fromEntries(list.map(a => [a.id, analyzeAny(a)]));
  if (list.some(a => a.vendorText) || (u.vendorMissing || []).length) {
    const all = list.flatMap(a => AN[a.id].iss), c = sevCount(all);
    h += `<div class=chk-panel><div class=chk-h><b>번역본 정합성 검토</b><span class=meta>${esc(u.vendorFile || '')}${u.vendorAt ? ' · ' + esc(new Date(u.vendorAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })) : ''}</span></div>
<div class=chk-c><span class=c상>상 ${c.상}</span><span class=c중>중 ${c.중}</span><span class=c하>하 ${c.하}</span></div>
${(u.vendorChangedOther || []).length ? `<p class=fixc>개정되지 않은 조문의 영문이 기존 번역과 달라졌습니다: ${u.vendorChangedOther.map(x => esc(enLabel(x))).join(', ')}</p>` : ''}
${(u.vendorMissing || []).length && u.source === 'verify' ? `<p class=fixc>번역본에 없는 개정 조문: ${u.vendorMissing.map(x => esc(enLabel(x))).join(', ')}</p>` : ''}
${(u.vendorExtra || []).length ? `<p class=meta>사례에 없는 조문이 번역본에 있습니다: ${u.vendorExtra.map(x => esc(enLabel(x))).join(', ')}</p>` : ''}
<div class=chk-list>${list.filter(a => AN[a.id].iss.length).map(a => { const cc = sevCount(AN[a.id].iss); return `<button class=lnk data-jump="${esc(a.id)}">${esc(enLabel(a.id))} <span class=c상>${cc.상 || ''}</span><span class=c중>${cc.중 || ''}</span><span class=c하>${cc.하 || ''}</span></button>`; }).join('') || '<span class=meta>발견된 문제가 없습니다.</span>'}</div>
<p class=meta><span class=vh>노란색</span> 번역업체가 표시한 변경 · <span class=vnh>빨간 물결 밑줄</span> 하이라이트 없이 기존 영문과 달라진 부분</p></div>`;
  }
  if (!list.length) h += `<div class=empty>${artUnsub ? ((u.byul || []).length ? '본문이 바뀐 조문이 없습니다. 위 별표만 번역하면 됩니다.' : '본문이 바뀐 조문이 없습니다. 부칙이나 시행일만 바뀐 개정일 수 있습니다.') : '불러오는 중…'}</div>`;
  for (const a of list) {
    const dEl = a.change === 'deleted';
    h += `<article class=art id="art-${esc(a.id)}">
<div class=arth><b>${esc(artLabel(a.id))}${a.kt ? `(${esc(a.kt)})` : ''}</b><span class="chg ${a.change}">${CH[a.change]}</span>${a.aiText ? `<span class=chk>${a.aiText === 'koNew' ? '개정 후' : '개정 전'} 국문은 AI 재구성 · 원문 확인</span>` : ''}${a.review === 'ok' ? '<span class=rok>검수 OK</span>' : a.review === 'fix' ? '<span class=rfix>수정 필요</span>' : ''}</div>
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
${AN[a.id].iss.length ? `<ul class=iss>${AN[a.id].iss.map(x => `<li class=i${x.lv}><b>${x.lv}</b> ${esc(x.msg)}</li>`).join('')}</ul>` : ''}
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

async function sinRegHtml() {
  const opts = idx.map(r => `<option value="${r.no}">${esc(r.regKo)}</option>`).join('');
  return `<div class=dh><button class="btn back" id=back>← 목록</button><h2>새 개정 등록</h2></div>
<p class=desc>KRX 법무포털 규정 화면 오른쪽 위 <b>신구조문</b> 버튼으로 받은 신·구조문대비표(.hwp)를 올리면 AI(Gemini)가 읽고 바뀐 조문과 별표를 정리합니다. 조문 전문은 법무포털·기준본 원문을 우선 쓰고, 원문이 없을 때만 AI가 대비표를 반영해 재구성합니다.</p>
<div class=wfrow><label>규정<select id=nw-reg>${opts}</select></label><label>개정(공포)일<input type=date id=nw-date></label><label>시행일<input type=date id=nw-start></label></div>
<label class=f for=nw-file>신·구조문대비표 파일 (.hwp, .hwpx)</label><input type=file id=nw-file accept=".hwp,.hwpx">
<div class=wftools><button class="btn primary" data-act=sin ${sinBusy ? 'disabled' : ''}>${sinBusy ? 'AI가 읽는 중…' : 'AI로 읽기'}</button></div>
<details><summary>직접 붙여 넣기 (개정 후 국문 전문)</summary><textarea id=nw-text rows=10 placeholder="제1조(목적) 이 규정은 …"></textarea><div class=wftools><button class=btn data-act=cmp>대조하기</button></div></details>
<div id=nw-out></div>`;
}

let sinBusy = false;
async function doSin() {
  const f = $('#nw-file').files[0], no = $('#nw-reg').value, r = idx.find(x => x.no === no), date = $('#nw-date').value, start = $('#nw-start').value;
  const out = $('#nw-out');
  if (!f) { out.innerHTML = '<p class=fixc>신·구조문대비표 파일을 골라 주세요.</p>'; return; }
  if (!/\.hwpx?$/i.test(f.name)) { out.innerHTML = '<p class=fixc>.hwp 또는 .hwpx 파일만 읽을 수 있습니다.</p>'; return; }
  if (f.size > 4e6) { out.innerHTML = '<p class=fixc>파일이 너무 큽니다 (4MB 이하).</p>'; return; }
  if (!date) { out.innerHTML = '<p class=fixc>개정(공포)일을 입력해 주세요. 법무포털 규정 제목 아래 [일부개정 날짜]에 있습니다.</p>'; return; }
  sinBusy = true; $('[data-act=sin]').disabled = true; $('[data-act=sin]').textContent = 'AI가 읽는 중…';
  out.innerHTML = '<p class=meta>파일을 올리고 있습니다…</p>';
  const done = () => { sinBusy = false; const b = $('[data-act=sin]'); if (b) { b.disabled = false; b.textContent = 'AI로 읽기'; } };
  try {
    const b64 = await new Promise((ok, no2) => { const fr = new FileReader(); fr.onload = () => ok(String(fr.result).split(',')[1]); fr.onerror = no2; fr.readAsDataURL(f); });
    const res = await KRXAWS.postSin({ no, date, startDate: start, filename: f.name, data: b64 });
    if (!res.ok) throw new Error(res.status === 413 ? '파일이 너무 큽니다' : '업로드하지 못했습니다');
    const { id } = await res.json();
    const t0 = Date.now(); let job = null;
    while (Date.now() - t0 < 300000) {
      await new Promise(ok => setTimeout(ok, 3000));
      job = await KRXAWS.getJob(id).catch(() => null);
      if (job && (job.status === 'done' || job.status === 'error')) break;
      const o2 = $('#nw-out'); if (o2) o2.innerHTML = `<p class=meta>AI가 대비표를 읽고 있습니다… ${Math.round((Date.now() - t0) / 1000)}초 (보통 20~90초)</p>`;
    }
    if (!job || job.status !== 'done') throw new Error(job && job.error ? job.error : '시간 안에 끝나지 않았습니다. 잠시 후 다시 시도해 주세요');
    showSin(no, r, date, start, job);
  } catch (e) { const o2 = $('#nw-out'); if (o2) o2.innerHTML = `<p class=fixc>${esc(e.message || '실패했습니다')}</p>`; }
  done();
}
function showSin(no, r, date, start, job) {
  const ch = job.changes || [], by = job.byul || [];
  const c = { new: 0, modified: 0, deleted: 0 }; ch.forEach(x => c[x.change]++);
  const backup = job.model && job.defaultModel && job.model !== job.defaultModel;
  const head = `AI 요약 (Gemini ${job.model}${backup ? ` · 예비 모델 사용 (기본 ${job.defaultModel} 혼잡)` : ''} · 자동 생성, 원문과 대조해 확인하세요)`;
  const byLines = by.map(b => `- ${b.label.split('<')[0].trim()} (${CH[b.change] || ''})`).join('\n');
  const note = ch.length ? `${head}\n${job.summary || ''}${by.length ? `\n\n번역할 별표:\n${byLines}` : ''}` : `본문 조문 변경 없음 · 별표만 개정되었습니다.\n번역할 별표:\n${byLines}`;
  nwResult = { no, r, res: { changes: ch }, sin: { note, byul: by, aiModel: job.model, date, start } };
  const srcTxt = job.source === 'portal' ? '개정 후 전문: 법무포털 원문' : job.source === 'baseline' ? '개정 후 전문: 작업판 기준본(이미 개정 반영)' : '개정 후 전문: AI 재구성(원문 확인 필요)';
  $('#nw-out').innerHTML = `<div class=wfstat><span>대비표 행 <b>${job.rows}</b></span><span>신설 <b>${c.new}</b></span><span>개정 <b>${c.modified}</b></span><span>삭제 <b>${c.deleted}</b></span><span>별표 <b>${by.length}</b></span><span class=meta>${esc(srcTxt)}</span></div>
${ch.length ? `<p class="desc">${esc(head)}\n${esc(job.summary || '')}</p><ul class=chl>${ch.map(x => `<li><span class="chg ${x.change}">${CH[x.change]}</span> ${esc(artLabel(x.id))}${x.kt ? `(${esc(x.kt)})` : ''}${x.aiText ? ` <span class=chk>${x.aiText === 'koNew' ? '개정 후' : '개정 전'} 국문 AI 재구성</span>` : ''}</li>`).join('')}</ul>${ch.some(x => x.aiText) ? '<p class=meta>AI 재구성 표시는 원문이 없어 대비표를 반영해 AI가 만든 국문입니다. 사례의 국문 대조 화면에서 확인해 주세요.</p>' : ''}` : '<p class=meta>본문 조문 변경이 없습니다.</p>'}
${by.length ? `<div class=chk-panel><b>번역할 별표</b><ul class=iss>${by.map(b => `<li class=i중><b>${esc(CH[b.change] || '')}</b>${esc(b.label)}${b.aiLabel ? ` <span class=meta>(대비표 표기: ${esc(b.aiLabel)})</span>` : ''}</li>`).join('')}</ul></div>` : ''}
${ch.length || by.length ? `<div class=wftools><button class="btn primary" data-act=mk ${A.canWrite ? '' : 'disabled'}>이 내용으로 사례 만들기</button></div>` : '<p class=meta>바뀐 조문도 별표도 찾지 못했습니다. 파일과 규정 선택을 확인해 주세요.</p>'}`;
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
  else if (view === 'new') el.innerHTML = await sinRegHtml();
  else if (view === 'verify') el.innerHTML = await verifyHtml();
  else if (view === 'regs') el.innerHTML = await regsHtml();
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
    if (act === 'sin') return doSin();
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
    if (act === 'ai') { t.disabled = true; t.textContent = 'AI 검토 중…'; await aiReview(cur, arts[aid]); return; }
    if (act === 'aiall') return aiAll(cur);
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
  const sin = nwResult.sin;
  const uid = await createCase({ no, regKo: r.regKo, regEn: r.regEn, koDate: sin ? sin.date : $('#nw-date').value, startDate: sin ? sin.start : $('#nw-start').value, prevKoDate: prev, source: sin ? 'sin' : 'manual', note: sin ? sin.note : '', byul: sin ? sin.byul : [], aiModel: sin ? sin.aiModel : null, uid: 'u-' + no + '-m' + Date.now().toString(36) }, res.changes);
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
  const missing = list.filter(a => a.change !== 'deleted' && !a.final && !a.draft).length, unrev = list.filter(a => a.review !== 'ok').length;
  if (!confirmed) {
    const box = document.createElement('div'); box.className = 'confirm';
    box.innerHTML = `<b>업로드 완료로 넘길까요?</b><p>${missing ? `번역이 없는 조문 ${missing}개, ` : ''}${unrev ? `검수 OK가 아닌 조문 ${unrev}개가 있습니다. ` : '모든 조문이 검수 OK입니다. '}완료하면 이 사례의 최종 번역(없으면 가번역)이 다음 개정 비교의 기준이 됩니다.</p><button class="btn primary" data-act=finish-yes>업로드 완료</button> <button class=btn data-act=finish-no>취소</button>`;
    const nx = document.querySelector('.wfnext') || document.querySelector('.steps'); nx.after(box); box.scrollIntoView({ block: 'center' }); return;
  }
  for (const a of list) {
    const body = a.change === 'deleted' ? { ko: a.koNew || '삭제', kt: a.kt || '', en: '', et: `[Deleted on ${u.koDate}]`, del: true } : { ko: a.koNew, kt: a.kt || '', en: a.final || a.draft || '', et: a.finalTitle || a.draftTitle || a.et || '', del: false };
    if (!(await write(`current/${u.no}/articles/${a.id}`, { ...body, koDate: u.koDate, upd: uid, at: new Date().toISOString() }))) return;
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
