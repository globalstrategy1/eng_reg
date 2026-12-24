/* 신·구조문대비표 분석기.
   KRXSIN.parse(blocks) -> { arts, warnings, stats }
   - 본문 조문(id "4", "13-2")과 부칙 조문(id "add-2342-4")을 구분한다
   - "-----"로 생략된 개정안 문구를 현행 문구로 복원한다(koNew = 복원된 개정 전문)
   - 표 안의 표는 "칸 | 칸" 줄로 받아 행·열 단위로 비교한다
   - 복원이 확실하지 않거나 조문을 찾지 못하면 warnings / a.warn 에 남긴다
   브라우저와 Node 양쪽에서 동작한다(DOM 사용 없음). */
(function (root) {
const CIRC = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳㉑㉒㉓㉔㉕㉖㉗㉘㉙㉚㉛㉜㉝㉞㉟';
const RE_SAME = /\(\s*(?:생\s*략|현\s*행\s*과\s*같\s*음)\s*\)/g, RE_NEW = /<\s*신\s*설\s*>/, RE_DEL = /<\s*삭\s*제\s*>|^\s*삭\s*제\s*$/;
const RE_HEAD = /^\s*제\s*(\d+)\s*조(?:\s*의\s*(\d+))?\s*(?:\(([^)]*)\))?/;
const RE_ADD = /^\s*부\s*칙\s*(?:[<〈(]\s*(?:제\s*)?(\d+)?\s*호?\s*,?\s*(\d{4})?\s*\.?\s*(\d{1,2})?\s*\.?\s*(\d{1,2})?\s*\.?\s*[>〉)])?\s*$/;
const RE_DASH = /-{3,}|―{2,}|─{2,}|ㅡ{3,}/;
const RE_DASH_G = /-{3,}|―{2,}|─{2,}|ㅡ{3,}/g;
const norm = s => String(s || '').replace(/\s+/g, '');
function cleanCell(s) { return String(s || '').replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').trim(); }
const cleanLine = s => String(s || '').replace(/[ \t]+/g, ' ').trim();

function fragsOf(cell) {
  const s = cleanCell(cell); if (!s || RE_NEW.test(s) || RE_DEL.test(s)) return [];
  return s.replace(RE_SAME, ' ').split(/-{2,}|―{2,}|─{2,}/).map(x => x.replace(RE_HEAD, '').replace(new RegExp('^\\s*(?:[' + CIRC + ']\\s*(?:[·ㆍ∼~,]\\s*[' + CIRC + ']\\s*)*|\\d+(?:의\\d+)?\\.\\s*(?:[∼~]\\s*\\d+\\.)?|[가-하]\\.)'), '').replace(/[.,·\s]+$/, '').trim()).filter(x => /[가-힣A-Za-z0-9]/.test(x));
}

// ---- 생략(-----) 복원 ----
// 숫자만 바뀐 문구(날짜·금액·비율)를 현행 문구의 같은 모양 위치에 맞춘다
const shapeRe = lit => new RegExp(lit.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\d+(?:,\d{3})*(?:\\\.\d+)?/g, '\\d+(?:,\\d{3})*(?:\\.\\d+)?').replace(/\s+/g, '\\s*'), 'g');
function restoreLine(oldL, newL) {
  const o = cleanLine(oldL), n = cleanLine(newL);
  const res = { text: n, changes: [], sure: true };
  if (!RE_DASH.test(n)) {
    if (norm(o) !== norm(n) && n && !RE_SAME.test(n)) res.changes.push({ old: o, new: n, whole: true });
    RE_SAME.lastIndex = 0;
    return res;
  }
  if (!n.replace(RE_DASH_G, '').replace(/[\s.,]/g, '')) { res.text = o; return res; } // 전부 생략 → 현행 그대로
  // 토큰: {dash:길이} | {lit:문자열}
  const toks = []; let last = 0;
  n.replace(RE_DASH_G, (m, i) => { if (i > last) toks.push({ lit: n.slice(last, i) }); toks.push({ dash: m.length }); last = i + m.length; return m; });
  if (last < n.length) toks.push({ lit: n.slice(last) });
  let cur = 0, out = '';
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    if (t.dash) continue;
    const lit = t.lit, isLast = !toks.slice(k + 1).some(x => x.lit && x.lit.trim());
    // 1) 현행에 그대로 있는 문구 = 바뀌지 않은 부분(닻)
    let at = -1;
    if (lit.trim()) {
      if (isLast && o.endsWith(lit.trim()) && o.length - lit.trim().length >= cur) at = o.length - lit.trim().length;
      else at = o.indexOf(lit.trim(), cur);
    }
    const prevDash = k > 0 && toks[k - 1].dash;
    if (at >= 0 && (!prevDash || lit.trim().length >= 2 || isLast)) {
      out += (prevDash ? o.slice(cur, at) : '') + lit.trim(); cur = at + lit.trim().length;
      if (/^\s/.test(lit) && out && !/\s$/.test(out.slice(0, -lit.trim().length))) { /* keep spacing as in old */ }
      continue;
    }
    // 2) 바뀐 문구: 다음 닻까지의 현행 구간에서 같은 모양의 문구를 찾는다
    let end = o.length;
    for (let j = k + 1; j < toks.length; j++) if (toks[j].lit && toks[j].lit.trim()) {
      const L = toks[j].lit.trim(), lastJ = !toks.slice(j + 1).some(x => x.lit && x.lit.trim());
      const p = lastJ && o.endsWith(L) ? o.length - L.length : o.indexOf(L, cur);
      if (p >= 0) { end = p; break; }
    }
    const region = o.slice(cur, end);
    const cands = [...region.matchAll(shapeRe(lit))].map(m => ({ s: m.index, e: m.index + m[0].length, t: m[0] }));
    const before = toks.slice(0, k).reverse().findIndex(x => !x.dash); // 바로 앞 닻까지 대시 길이 합
    const dB = toks.slice(before < 0 ? 0 : k - before, k).reduce((a, x) => a + (x.dash || 0), 0);
    let dA = 0; for (let j = k + 1; j < toks.length && !(toks[j].lit && toks[j].lit.trim()); j++) dA += toks[j].dash || 0;
    if (!cands.length) {
      res.sure = false;
      out += (prevDash ? '[…]' : '') + lit.trim() + (toks[k + 1] && toks[k + 1].dash ? '' : '');
      res.changes.push({ old: '', new: lit.trim(), sure: false, why: '현행 문구에서 바뀐 위치를 찾지 못함' });
      continue;
    }
    let pick = cands[0], sure = cands.length === 1;
    if (cands.length > 1) {
      const want = dB / Math.max(1, dB + dA);
      const sc = cands.map(c => ({ c, d: Math.abs(c.s / Math.max(1, region.length - (c.e - c.s)) - want) })).sort((a, b) => a.d - b.d);
      pick = sc[0].c; sure = sc[1].d - sc[0].d > 0.08;
    }
    if (!sure) res.sure = false;
    out += (prevDash || dB ? region.slice(0, pick.s) : '') + lit.trim();
    cur = cur + pick.e;
    if (norm(pick.t) !== norm(lit)) res.changes.push({ old: pick.t, new: lit.trim(), sure, ...(sure ? {} : { why: `같은 모양의 문구가 ${cands.length}곳 있어 위치 추정` }) });
    const next = toks[k + 1];
    if (next && next.dash && !toks.slice(k + 1).some(x => x.lit && x.lit.trim())) { out += o.slice(cur); cur = o.length; }
  }
  if (toks[toks.length - 1].dash && cur < o.length) out += o.slice(cur);
  res.text = out.replace(/\s+/g, ' ').trim();
  return res;
}
const isTableLine = l => / \| /.test(l) || /^\S.*\|\s*\S/.test(l) && l.split('|').length > 1;
function restoreCell(oldC, newC) {
  const O = cleanCell(oldC).split('\n'), N = cleanCell(newC).split('\n');
  const out = [], changes = []; let sure = true;
  const pair = O.length === N.length ? O.map((o, i) => [o, N[i]]) : null;
  if (!pair) {
    // 줄 수가 다르면 줄 단위 대응을 포기하고 통째로 복원
    const r = restoreLine(O.join(' '), N.join(' '));
    return { text: r.text, changes: r.changes.map(c => ({ ...c, line: -1 })), sure: false, why: '현행·개정안 줄 수가 달라 줄 단위로 맞추지 못함' };
  }
  let tr = 0;
  pair.forEach(([o, n], i) => {
    if (isTableLine(o) || isTableLine(n)) {
      const oc = o.split('|').map(cleanLine), nc = n.split('|').map(cleanLine);
      if (oc.length !== nc.length) { sure = false; out.push(n); changes.push({ old: o, new: n, line: i, sure: false, why: '표의 칸 수가 다름' }); tr++; return; }
      const cells = oc.map((x, c) => { const r = restoreLine(x, nc[c]); if (!r.sure) sure = false; r.changes.forEach(ch => changes.push({ ...ch, line: i, row: tr, col: c })); return r.text; });
      out.push(cells.join(' | ')); tr++;
    } else {
      tr = 0;
      const r = restoreLine(o, n); if (!r.sure) sure = false;
      r.changes.forEach(ch => changes.push({ ...ch, line: i })); out.push(r.text);
    }
  });
  return { text: out.join('\n'), changes, sure };
}

// ---- 표 → 행 ----
function tableRows(blocks) {
  const rows = [];
  for (const b of blocks) if (b.type === 'table' && b.rows.length && b.rows.some(r => r.length >= 2)) {
    const hi = b.rows.findIndex(r => r.some(c => /^현행(규정|조문)?$/.test(norm(c))));
    const head = hi >= 0 ? b.rows[hi].map(norm) : [];
    let oc = head.findIndex(c => /^현행/.test(c)), nc = head.findIndex(c => /^개정/.test(c)), bc = head.findIndex(c => /^비고/.test(c));
    if (oc < 0) oc = 0; if (nc < 0) nc = Math.min(1, b.rows[0].length - 1);
    b.rows.forEach((r, i) => { if (i > hi) rows.push({ o: cleanCell(r[oc]), n: cleanCell(r[nc]), note: bc >= 0 ? cleanCell(r[bc]) : '' }); });
  }
  return rows.filter(r => r.o || r.n);
}
// 한 칸에 부칙 제목·여러 조문이 함께 들어 있으면 나눈다
function splitSections(cell) {
  const secs = []; let cur = { add: null, lines: [] };
  // "부칙 <제○호, 날짜> 제1조…"처럼 제목 뒤에 본문이 이어 붙은 경우 줄을 나눈다
  for (const l of cleanCell(cell).replace(/^(\s*부\s*칙\s*[<〈(][^>〉)\n]*[>〉)])[ \t]*(?=\S)/gm, '$1\n').split('\n')) {
    const ma = l.match(RE_ADD);
    if (ma) { if (cur.lines.length || cur.add) secs.push(cur); cur = { add: { no: ma[1] || '', date: ma[2] ? `${ma[2]}-${String(ma[3] || '').padStart(2, '0')}-${String(ma[4] || '').padStart(2, '0')}` : '', head: l.trim() }, lines: [] }; continue; }
    if (RE_HEAD.test(l) && cur.lines.length) { secs.push(cur); cur = { add: null, lines: [] }; }
    cur.lines.push(l);
  }
  if (cur.lines.length || cur.add) secs.push(cur);
  return secs;
}
// 줄 수가 같으면 바뀐 줄만(표 안의 그대로인 줄은 하이라이트에서 제외)
function changedLines(row) {
  const old = row.o.split('\n'), revised = row.n.split('\n');
  if (old.length !== revised.length) return row.n;
  return revised.filter((line, i) => line.trim() !== old[i].trim()).join('\n');
}
const addKey = a => a.no ? a.no : a.date ? 'd' + a.date.replace(/-/g, '') : 'x';

function parse(blocks) {
  const warnings = [];
  const rows = tableRows(blocks);
  if (!blocks.some(b => b.type === 'table')) warnings.push({ lv: 'error', msg: '문서에서 표를 찾지 못했습니다. 신·구조문대비표가 맞는지 확인해 주세요.' });
  const units = []; // {o, n, note, add, addHead}
  let ctxAdd = null;
  for (const r of rows) {
    const so = splitSections(r.o), sn = splitSections(r.n);
    const k = Math.max(so.length, sn.length);
    for (let i = 0; i < k; i++) {
      const a = so[i] || { lines: [] }, b = sn[i] || { lines: [] };
      const add = b.add || a.add; if (add) ctxAdd = add;
      const o = a.lines.join('\n').trim(), n = b.lines.join('\n').trim();
      if (o || n) units.push({ o, n, note: i === 0 ? r.note : '', add: ctxAdd });
    }
  }
  const arts = []; let cur = null, orphan = 0;
  for (const u of units) {
    const { o, n } = u;
    const mh = n.match(RE_HEAD) || o.match(RE_HEAD);
    if (mh) {
      const base = mh[1] + (mh[2] ? '-' + mh[2] : '');
      const id = u.add ? `add-${addKey(u.add)}-${base}` : base;
      if (!cur || cur.id !== id) { cur = { id, kt: (mh[3] || '').trim(), change: 'modified', rows: [], ...(u.add ? { add: { ...u.add } } : {}), note: '' }; arts.push(cur); }
      if (/^<\s*신\s*설\s*>$/.test(o)) cur.change = 'new';
      if (/^(?:<\s*삭\s*제\s*>|삭제)$/.test(n.replace(RE_HEAD, '').trim())) cur.change = 'deleted';
    }
    if (!cur) { if (norm(o + n)) orphan++; continue; }
    if (u.note) cur.note = (cur.note ? cur.note + ' ' : '') + u.note;
    cur.rows.push({ o, n });
  }
  if (orphan) warnings.push({ lv: 'warn', msg: `조문 번호 앞에 있는 내용 ${orphan}칸을 어느 조문인지 알 수 없어 건너뛰었습니다.` });
  for (const a of arts) {
    const frags = [], paras = new Set(), items = [];
    let p = 0;
    a.warn = []; a.changes = [];
    const restored = [];
    for (const r of a.rows) {
      const lead = (r.n.replace(RE_HEAD, '').trim() || r.o.replace(RE_HEAD, '').trim());
      const mc = lead.match(new RegExp('^([' + CIRC + '])')); if (mc) p = CIRC.indexOf(mc[1]) + 1;
      const mi = lead.match(/^(\d+)(?:의(\d+))?\.\s/);
      // 복원
      let rr;
      if (RE_NEW.test(r.o)) rr = { text: r.n, changes: [{ old: '', new: r.n, sure: true, kind: 'new' }], sure: true };
      else if (RE_DEL.test(r.n.replace(RE_HEAD, '').trim()) || RE_DEL.test(r.n)) rr = { text: r.n, changes: [{ old: r.o, new: '', sure: true, kind: 'del' }], sure: true };
      else if (RE_SAME.test(r.n) || RE_SAME.test(r.o)) { RE_SAME.lastIndex = 0; rr = { text: r.o, changes: [], sure: true, same: true }; }
      else rr = restoreCell(r.o, r.n);
      RE_SAME.lastIndex = 0;
      r.r = rr.text; r.same = !!rr.same;
      restored.push(rr.text);
      // 항(①) 위치
      let pp = p;
      const lines = rr.text.split('\n');
      rr.changes.forEach(c => {
        let q = pp;
        if (c.line >= 0) for (let i = 0; i <= c.line && i < lines.length; i++) { const m = lines[i].replace(RE_HEAD, '').trim().match(new RegExp('^([' + CIRC + '])')); if (m) q = CIRC.indexOf(m[1]) + 1; }
        a.changes.push({ ...c, para: q, table: c.row !== undefined });
      });
      if (!rr.sure) a.warn.push(rr.why || '생략된 문구를 복원할 위치가 확실하지 않습니다');
      // 바뀐 조각(AI 검토·하이라이트에 쓰임)
      let f;
      if (/^[①-⑳ㆍ·~∼\s]*\(\s*현\s*행\s*과\s*같\s*음\s*\)$/.test(r.n)) f = [];
      else if (a.add && rr.changes.some(c => c.new)) f = rr.changes.filter(c => c.new).map(c => c.new);
      else f = a.change === 'new' ? [r.n.replace(RE_HEAD, '').trim()].filter(Boolean) : RE_NEW.test(r.o) ? [r.n.replace(new RegExp('^\\s*[' + CIRC + ']\\s*'), '').trim()] : fragsOf(changedLines(r));
      if (f.length) { frags.push(...f); if (p) paras.add(p); if (mi) items.push((p || 0) + ':' + mi[1] + (mi[2] ? '-' + mi[2] : '')); if (RE_NEW.test(r.o) && mc) r.newPara = p; }
    }
    // 교차 확인: 위치를 추정한 변경이 같은 조문에서 확실히 확인된 변경(예: 표 칸)과 같은 값이면 확정
    for (const c of a.changes.filter(x => x.sure === false && x.old)) {
      const twin = a.changes.find(x => x !== c && x.sure !== false && x.old && x.old.includes(c.old) && x.new.includes(c.new));
      if (twin) { c.sure = true; c.why = ''; c.confirmedBy = twin.table ? '같은 조문의 표' : '같은 조문의 다른 문구'; }
    }
    if (a.changes.every(c => c.sure !== false)) a.warn = a.warn.filter(w => !/복원할 위치|위치 추정/.test(w));
    a.changes.forEach(c => { if (c.para) paras.add(c.para); });
    a.frags = frags; a.paras = [...paras].sort((x, y) => x - y); a.items = items;
    a.koOld = a.rows.map(r => r.o).join('\n'); a.koNewRaw = a.rows.map(r => r.n).join('\n');
    a.koNew = a.add ? restored.join('\n') : a.koNewRaw;
    a.kind = kindOf(a);
    if (a.add && !a.add.no) a.warn.push('부칙 번호(제○호)가 없어 공포일로 구분했습니다. 이 부칙은 Word 자동 반영이 되지 않으니 직접 확인해 주세요');
    if (a.change === 'modified' && !a.frags.length && !a.changes.length) a.warn.push('바뀐 문구를 찾지 못했습니다');
  }
  const out = arts.filter(a => a.frags.length || a.changes.length || a.change !== 'modified');
  if (rows.length && !out.length) warnings.push({ lv: 'error', msg: '표는 읽었지만 바뀐 조문을 하나도 인식하지 못했습니다. 이대로 진행하면 "변경 없음"으로 처리될 수 있으니 원문을 확인해 주세요.' });
  const stats = { arts: out.length, locs: out.reduce((s, a) => s + a.changes.length, 0), check: out.filter(a => a.warn.length).length };
  return { arts: out, warnings, stats };
}
// 개정 유형(자동 추정)
function kindOf(a) {
  if (a.change === 'new') return '신설'; if (a.change === 'deleted') return '삭제';
  const cs = a.changes.filter(c => c.old && c.new);
  const d = s => { const m = String(s).match(/(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일/); return m ? +m[1] * 1e4 + +m[2] * 100 + +m[3] : null; };
  const amt = s => /\d\s*(?:억|만|천)?\s*원|%|퍼센트/.test(s);
  if (cs.length && cs.every(c => d(c.old) && d(c.new))) {
    const up = cs.every(c => d(c.new) > d(c.old)), dn = cs.every(c => d(c.new) < d(c.old));
    return up ? '적용기간 연장' : dn ? '적용기간 단축' : '날짜 변경';
  }
  if (cs.length && cs.every(c => amt(c.old) && amt(c.new))) return '금액·비율 변경';
  return '문구 개정';
}
// 담당자가 고친 개정 전문으로 바뀐 조각을 다시 계산(단어 단위 비교)
function diffChanges(oldT, newT) {
  const tok = s => String(s || '').match(/[가-힣A-Za-z0-9.,%]+|\s+|./g) || [];
  const A = tok(oldT), B = tok(newT), n = A.length, m = B.length;
  if (n * m > 4e6) return [{ old: oldT, new: newT, sure: true }];
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = []; let i = 0, j = 0, co = '', cn = '', pos = 0, at = 0;
  const paraAt = k => { let q = 0; const t = String(newT).slice(0, k); for (let x = 0; x < t.length; x++) { const c = CIRC.indexOf(t[x]); if (c >= 0) q = c + 1; } return q; };
  const flush = () => { if (co.trim() || cn.trim()) out.push({ old: co.trim(), new: cn.trim(), sure: true, para: paraAt(at) }); co = cn = ''; };
  while (i < n || j < m) {
    if (i < n && j < m && A[i] === B[j]) { if (/^\s+$/.test(A[i]) && (co || cn)) { co += A[i]; cn += B[j]; } else flush(); pos += B[j].length; i++; j++; }
    else if (j < m && (i >= n || L[i][j + 1] >= L[i + 1][j])) { if (!co && !cn) at = pos; cn += B[j]; pos += B[j++].length; }
    else { if (!co && !cn) at = pos; co += A[i++]; }
  }
  flush();
  return out;
}
function label(id) {
  const m = String(id).match(/^add-([^-]+)-(\d+)(?:-(\d+))?$/);
  if (m) return `부칙 ${/^\d+$/.test(m[1]) ? `제${m[1]}호` : /^d\d{8}$/.test(m[1]) ? `(${m[1].slice(1, 5)}.${+m[1].slice(5, 7)}.${+m[1].slice(7, 9)}.)` : ''}${m[2] === '0' ? '' : ` 제${m[2]}조${m[3] ? '의' + m[3] : ''}`}`;
  return '제' + id.replace('-', '조의') + (id.includes('-') ? '' : '조');
}
function enLabel(id) {
  const m = String(id).match(/^add-([^-]+)-(\d+)(?:-(\d+))?$/);
  if (m) return `Addenda${/^\d+$/.test(m[1]) ? ` (Regulation No. ${m[1]})` : ''}${m[2] === '0' ? '' : `, §${m[2]}${m[3] ? '-' + m[3] : ''}`}`;
  return '§' + id;
}

// 영문 ADDENDA 머리글에서 개정번호·날짜 읽기: "(Regulation No. 2342 / July 9, 2025)", "(July22, 2005)", "ADDENDA (No. 932, may 30, 2025)" 등
const EN_MON = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
function enAddHead(text) {
  const t = String(text || '');
  const no = (t.match(/No\.\s*(\d+)/i) || [])[1] || '';
  const d = t.match(new RegExp('(' + EN_MON.join('|') + ')\\s*(\\d{1,2})\\s*,\\s*(\\d{4})', 'i'));
  const date = d ? `${d[3]}-${String(EN_MON.indexOf(d[1].toLowerCase()) + 1).padStart(2, '0')}-${d[2].padStart(2, '0')}` : '';
  return { no, date, key: no || (date ? 'd' + date.replace(/-/g, '') : '') };
}
// 번역본 부칙 조문(v.add = {no,date})의 id를 국문 부칙 조문 id에 맞춘다: 번호가 같거나, 번호가 없으면 날짜가 같은 부칙의 같은 조.
// 날짜로 맞춘 것은 후보일 뿐이라 화면에 '날짜로 짝지음 — 확인 필요'로 표시한다 (판단은 담당자, 부칙 검토 탭)
function alignAddenda(va, targets) {
  const ids = new Set(targets.map(t => t.id)), info = t => t.addenda || t.add || {};
  const art = id => String(id).split('-').slice(2).join('-');
  const moved = [];
  for (const v of va) {
    if (!v.add || ids.has(v.id) || !/^add-/.test(v.id)) continue;
    const same = targets.filter(t => /^add-/.test(t.id) && art(t.id) === art(v.id));
    const byNo = v.add.no ? same.filter(t => info(t).no === v.add.no || t.id.split('-')[1] === v.add.no) : [];
    const byDate = v.add.date ? same.filter(t => info(t).date === v.add.date || t.id.split('-')[1] === 'd' + v.add.date.replace(/-/g, '')) : [];
    const hit = byNo.length === 1 ? byNo[0] : !byNo.length && byDate.length === 1 ? byDate[0] : null;
    if (hit && !va.some(o => o !== v && o.id === hit.id)) { moved.push({ from: v.id, to: hit.id, why: byNo.length ? 'no' : 'date' }); v.id = hit.id; }
  }
  return moved;
}

root.KRXSIN = { enAddHead, alignAddenda, parse, restoreLine, restoreCell, diffChanges, fragsOf, label, enLabel, kindOf, CIRC, RE_HEAD, RE_SAME, RE_NEW, RE_DEL };
})(typeof window !== 'undefined' ? window : globalThis);
