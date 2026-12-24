/* 부칙 검토: 규정별 국문 부칙과 영문 ADDENDA를 나란히 보고 담당자가 짝과 상태를 정한다.
   프로그램은 짝 후보(번호·날짜 일치)와 날짜가 다른 곳을 참고로 표시만 하고, 확정은 사람이 한다.
   데이터: addenda/index.json, addenda/NN.json (tools/addenda_build.py)
   판단 저장: addenda/{규정번호}/pairs/{부칙키} = {en, status, memo, by, at} */
{
let A = null, idx = null, reg = '', data = {}, pairs = {}, unsub = null, onlyOpen = false, openKey = '';
const STATUS = { ok: '맞음', fix: '영문 수정 필요', none: '영문 없음(번역 필요)', hold: '보류' };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = s => document.querySelector(s);
const MON = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const koDates = t => [...String(t).matchAll(/(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일/g)].map(m => [+m[1], +m[2], +m[3]]);
const enHas = (en, [y, m, d]) => new RegExp(MON[m - 1] + '\\s*0?' + d + '\\s*,\\s*' + y, 'i').test(en);
const isoKo = s => s ? s.replace(/^(\d{4})-(\d{2})-(\d{2})$/, (_, y, m, d) => `${y}. ${+m}. ${+d}.`) : '';

// 참고 표시: 국문에 있는 날짜가 영문에 같은 날짜로 없으면 알려 준다 (판단은 사람)
function dateHints(ko, en) {
  if (!en) return [];
  const seen = new Set(), out = [];
  for (const d of koDates(ko)) { const k = d.join('-'); if (seen.has(k)) continue; seen.add(k); if (!enHas(en, d)) out.push(`${d[0]}년 ${d[1]}월 ${d[2]}일`); }
  return out;
}
function artsHtml(g, en) {
  if (!g) return '<div class=meta>영문 없음</div>';
  return g.arts.map(a => {
    const h = a.n === '0' ? '' : (en ? `§${a.n}.${a.title ? ' ' + a.title : ''}` : `제${a.n.replace('-', '조의')}조${a.title ? `(${a.title})` : ''}`);
    return `${h ? `<div class=adh>${esc(h)}</div>` : ''}<div class=adt>${esc(a.text)}</div>`;
  }).join('');
}

function chosen(no, key) {
  const d = data[no], p = pairs[key];
  if (p && p.en !== undefined) return p.en === null ? null : d.en[p.en] || null;
  const c = (d.cand[key] || [])[0];
  return c ? d.en[c.i] : null;
}
function status(key) { return (pairs[key] || {}).status || ''; }

function listHtml() {
  if (!idx) return '<div class=empty>불러오는 중…</div>';
  const head = `<div class=lhead><span>부칙 검토 · 법무포털 ${esc(idx.collected || '')} 수집본</span></div>`;
  return head + idx.regs.map(r => `<button class="item" data-addreg="${esc(r.no)}" aria-current="${reg === r.no}"><span class="dot"></span><span><span class=it1>${esc(r.no)} ${esc(r.regKo)}</span><span class=it2>국문 부칙 ${r.ko} · 영문 ${r.hasEnglish ? r.en : '없음'}${reg === r.no ? ` · 확인 ${Object.values(pairs).filter(p => p.status).length}` : ''}</span></span></button>`).join('');
}

function cardHtml(d, g) {
  const st = status(g.key), p = pairs[g.key] || {}, e = chosen(d.no, g.key), cands = d.cand[g.key] || [];
  const auto = !(p && p.en !== undefined);
  const why = auto ? (cands[0] ? `후보: ${cands[0].why}${cands.length > 1 ? ` (후보 ${cands.length}개)` : ''}` : '후보 없음') : (p.en === null ? '담당자: 영문 없음' : '담당자가 고른 영문');
  const hints = e ? dateHints(g.arts.map(a => a.text).join('\n'), e.arts.map(a => a.title + '\n' + a.text).join('\n')) : [];
  const open = openKey === g.key;
  const sum = `<button class=adsum data-addopen="${esc(g.key)}" aria-expanded="${open}"><b>${esc(g.head)}</b><span class=meta>${esc(e ? e.head : '영문 짝 없음')}</span><span class="adst ${st}">${st ? STATUS[st] : '확인 필요'}</span>${hints.length ? '<span class=adwarn>날짜 다름</span>' : ''}</button>`;
  if (!open) return `<div class=adcard>${sum}</div>`;
  const opts = d.en.map(x => `<option value="${x.i}"${e && e.i === x.i ? ' selected' : ''}>${esc(x.head)}${cands.some(c => c.i === x.i) ? ' ★' : ''}</option>`).join('');
  const can = A && A.canWrite;
  return `<div class="adcard open">${sum}
<div class=adgrid><div><div class=adcol>국문</div>${artsHtml(g, false)}</div><div><div class=adcol>영문 ${e ? `<span class=meta>${esc(e.head)}</span>` : ''}</div>${artsHtml(e, true)}</div></div>
${hints.length ? `<div class=adhint>참고: 국문의 다음 날짜가 영문에 같은 날짜로 보이지 않습니다 — ${hints.map(esc).join(', ')}. 오역인지 담당자가 확인해 주세요.</div>` : ''}
<div class=adctl><span class=meta>${esc(why)}</span>
<label>영문 고르기 <select data-adden="${esc(g.key)}" ${can ? '' : 'disabled'}><option value="">— 짝 없음 —</option>${opts}</select></label></div>
<div class=adctl role=group aria-label="판단">${Object.entries(STATUS).map(([k, l]) => `<button class="btn${st === k ? ' on' : ''}" data-adst="${k}" data-key="${esc(g.key)}" ${can ? '' : 'disabled'}>${l}</button>`).join('')}
<input class=admemo data-admemo="${esc(g.key)}" placeholder="메모" value="${esc(p.memo || '')}" ${can ? '' : 'disabled'}></div>
${p.at ? `<div class=meta>마지막 판단 ${esc(new Date(p.at).toLocaleString('ko-KR'))}</div>` : ''}</div>`;
}

function detailHtml() {
  if (!reg) return `<div class=empty><h2 style="margin:0 0 8px">부칙 검토</h2>왼쪽에서 규정을 고르면 국문 부칙과 영문 ADDENDA를 나란히 볼 수 있습니다.<br>프로그램은 번호·날짜가 같은 영문을 <b>후보</b>로 띄우고 날짜가 다른 곳을 참고로 표시만 합니다. 짝이 맞는지, 영문을 고쳐야 하는지는 담당자가 정합니다.</div>`;
  const d = data[reg]; if (!d) return '<div class=empty>불러오는 중…</div>';
  if (!d.hasEnglish) return `<div class=empty><h2 style="margin:0 0 8px">${esc(d.regKo)}</h2>이 규정은 영문 기준본이 없습니다. 국문 부칙 ${d.ko.length}개.</div>`;
  const done = d.ko.filter(g => status(g.key)).length;
  const used = new Set(d.ko.map(g => chosen(d.no, g.key)).filter(Boolean).map(e => e.i));
  const enOnly = d.en.filter(e => !used.has(e.i));
  const list = d.ko.slice().reverse().filter(g => !onlyOpen || !status(g.key));
  return `<div class=adtop><h2>${esc(d.no)} ${esc(d.regKo)}</h2><span class=meta>국문 부칙 ${d.ko.length} · 영문 ADDENDA ${d.en.length} · 확인 ${done}/${d.ko.length}</span>
<label class=meta><input type=checkbox id=adonly ${onlyOpen ? 'checked' : ''}> 확인 필요만 보기</label></div>
<p class=meta>최근 부칙부터 보입니다. 줄을 눌러 펼치면 국문·영문을 나란히 볼 수 있습니다.</p>
${list.map(g => cardHtml(d, g)).join('') || '<div class=empty>모두 확인했습니다.</div>'}
${enOnly.length ? `<details class=adonly><summary>국문 부칙과 짝지어지지 않은 영문 ADDENDA ${enOnly.length}개</summary>${enOnly.map(e => `<div class=adcard><div class=adsum><b>${esc(e.head)}</b></div><div class=adgrid1>${artsHtml(e, true)}</div></div>`).join('')}</details>` : ''}`;
}

function render() {
  if (!A) return;
  $('#list').innerHTML = listHtml();
  const el = $('#detail'), top = el.scrollTop;
  el.innerHTML = detailHtml(); el.scrollTop = top;
  const pr = $('#progtxt'); if (pr) { pr.textContent = reg && data[reg] ? `부칙 확인 ${data[reg].ko.filter(g => status(g.key)).length}/${data[reg].ko.length}` : '부칙 검토'; $('#pb').innerHTML = ''; }
}

async function openReg(no) {
  reg = no; openKey = ''; pairs = {}; $('#app').classList.add('open');
  if (unsub) { unsub(); unsub = null; }
  render();
  if (!data[no]) { try { data[no] = await fetch(`addenda/${no}.json`, { cache: 'no-cache' }).then(r => r.json()); } catch (e) { A.toast('부칙 데이터를 불러오지 못했습니다'); return; } }
  if (A.db) unsub = A.db.collection(`addenda/${no}/pairs`).onSnapshot(s => { const n = {}; s.docs.forEach(x => n[x.id] = x.data()); pairs = n; if (A.tab() === 'add') render(); }, () => {});
  render();
}

async function save(key, patch) {
  if (!A.db || !A.canWrite) { A.toast('저장할 권한이 없습니다'); return; }
  const p = { ...(pairs[key] || {}), ...patch, by: A.me || null, at: new Date().toISOString() };
  if (p.en === undefined) { const c = (data[reg].cand[key] || [])[0]; p.en = c ? c.i : null; }
  pairs[key] = p; render();
  try { await A.db.doc(`addenda/${reg}/pairs/${key}`).set(p); } catch (e) { A.toast('저장하지 못했습니다. 다시 시도해 주세요'); }
}

function bind() {
  document.addEventListener('click', e => {
    if (!A || A.tab() !== 'add') return;
    const t = e.target.closest('[data-addreg],[data-addopen],[data-adst],#back'); if (!t) return;
    if (t.id === 'back') { $('#app').classList.remove('open'); return; }
    if (t.dataset.addreg) return openReg(t.dataset.addreg);
    if (t.dataset.addopen) { openKey = openKey === t.dataset.addopen ? '' : t.dataset.addopen; return render(); }
    if (t.dataset.adst) return save(t.dataset.key, { status: t.dataset.adst });
  });
  document.addEventListener('change', e => {
    if (!A || A.tab() !== 'add') return;
    const t = e.target;
    if (t.id === 'adonly') { onlyOpen = t.checked; return render(); }
    if (t.dataset.adden !== undefined) return save(t.dataset.adden, { en: t.value === '' ? null : +t.value });
    if (t.dataset.admemo !== undefined) return save(t.dataset.admemo, { memo: t.value.slice(0, 500) });
  });
}

window.KRXADD = {
  async init(api) {
    A = api; bind();
    try { idx = await fetch('addenda/index.json', { cache: 'no-cache' }).then(r => r.json()); } catch (e) { idx = { collected: '', regs: [] }; }
    if (A.tab() === 'add') render();
  },
  render,
  leave() { if (unsub) { unsub(); unsub = null; } },
  _t: { dateHints }
};
}
