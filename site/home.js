/* 홈: 번역 규칙·용어집 확인, 검색, .docx/.md 내려받기 */
{
let A = null, rules = '', q = '';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function hl(text) {
  const e = esc(text);
  if (!q) return e;
  return e.replace(new RegExp(reEsc(esc(q)), 'gi'), m => `<mark>${m}</mark>`);
}
function inline(s) { return hl(s.replace(/\*\*(.+?)\*\*/g, '\u0001$1\u0002').replace(/`([^`]+)`/g, '$1')).replace(/\u0001/g, '<b>').replace(/\u0002/g, '</b>'); }

function sections() {
  const out = []; let cur = { title: '', lines: [] };
  for (const l of rules.split('\n')) {
    if (/^#\s/.test(l)) continue;
    if (/^##\s/.test(l)) { if (cur.lines.length || cur.title) out.push(cur); cur = { title: l.replace(/^##\s+/, ''), lines: [] }; continue; }
    cur.lines.push(l);
  }
  out.push(cur);
  return out.filter(s => s.title || s.lines.some(x => x.trim()));
}
function mdHtml(lines) {
  let h = '', inTbl = false, inUl = false;
  const close = () => { if (inTbl) { h += '</tbody></table></div>'; inTbl = false; } if (inUl) { h += '</ul>'; inUl = false; } };
  for (const l of lines) {
    if (/^\|/.test(l)) {
      if (/^\|[\s\-:|]+\|$/.test(l)) continue;
      const cells = l.replace(/^\||\|$/g, '').split('|').map(c => c.trim());
      if (!inTbl) { close(); h += `<div class=scroll><table class=rt><thead><tr>${cells.map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>`; inTbl = true; continue; }
      h += `<tr>${cells.map(c => `<td>${inline(c)}</td>`).join('')}</tr>`; continue;
    }
    if (inTbl) close();
    const li = l.match(/^\s*(?:[-*]|\d+\.)\s+(.*)$/);
    if (li) { if (!inUl) { h += '<ul class=rl>'; inUl = true; } h += `<li>${inline(li[1])}</li>`; continue; }
    if (inUl) close();
    if (l.trim()) h += `<p>${inline(l)}</p>`;
  }
  close(); return h;
}
function terms() {
  const dec = A.dec();
  return (A.HG || A.G).map(g => {
    const d = dec[g.id], ok = d && d.status === 'accept' && d.choice;
    return { ko: g.ko, en: ok ? d.choice : g.rec, state: ok ? '확정' : d && d.status === 'hold' ? '보류' : '권고', pri: g.pri, avoid: g.vars.filter(v => v.avoid).map(v => v.v), why: g.why };
  });
}
const match = s => !q || String(s).toLowerCase().includes(q.toLowerCase());

function render() {
  if (!A) return;
  const secs = sections().filter(s => match(s.title + '\n' + s.lines.join('\n')));
  const ts = terms().filter(t => match([t.ko, t.en, t.avoid.join(' '), t.why].join(' ')));
  const st = A.stats();
  const el = document.getElementById('detail');
  if (document.activeElement && document.activeElement.id === 'hq') render.focus = true;
  el.innerHTML = `<div class=hwrap>
<div class=hhead><div><h2>번역 기준</h2><p class=meta>번역 규칙과 용어집은 가번역 생성, 번역 의뢰서, 번역본 정합성 검토에 그대로 쓰입니다. 용어집은 "용어 검토" 탭에서 확정한 표현을 반영합니다(확정 전이면 권고 표현). 용어집은 오른쪽 버튼으로 내려받으세요.</p></div>
<div class=hstats><div><b>${st.termsDone}/${st.terms}</b><span>용어 확정</span></div><div><b>${st.findsDone}/${st.finds}</b><span>수정 결정</span></div><div><b>${st.upd}</b><span>진행 중 개정</span></div></div></div>
<div class=hbar><input type=search id=hq placeholder="규칙·용어 검색 (예: 주주총회, preferred shares, 이상)" value="${esc(q)}" autocomplete=off><button class="btn primary" id=hdocx>번역 기준 내려받기 (.docx)</button><button class=btn id=hmd>.md</button><button class=btn id=hgl>용어집 내려받기 (.docx)</button></div>
${window.KRXFINAL ? KRXFINAL.html() : ''}
${q ? `<p class=meta>"${esc(q)}" 검색 결과: 규칙 ${secs.length}개 항목, 용어 ${ts.length}개</p>` : ''}
${q ? `<section class=hsec><h3>용어 검색 결과 <span class=meta>(${ts.length}개)</span></h3>
<div class=scroll><table class="rt stack"><thead><tr><th>국문</th><th>영문</th><th>상태</th><th>쓰지 않을 표현</th></tr></thead><tbody>
${ts.map(t => `<tr><td data-l="국문"><b>${hl(t.ko)}</b></td><td data-l="영문" class=ten>${hl(t.en)}</td><td data-l="상태"><span class="tst ${t.state === '확정' ? 'ok' : ''}">${t.state}</span></td><td data-l="쓰지 않을 표현">${t.avoid.length ? t.avoid.map(a => `<s>${hl(a)}</s>`).join(', ') : '—'}</td></tr>`).join('') || '<tr><td colspan=4 class=meta>일치하는 용어가 없습니다.</td></tr>'}
</tbody></table></div></section>` : `<p class=meta>검색창에 국문이나 영문을 입력하면 용어 검토의 용어(${(A.HG || A.G).length}개)도 함께 찾아 보여 줍니다. 전체 목록은 「용어집 내려받기」로 받을 수 있습니다.</p>`}
<section class=hsec><h3>번역 규칙</h3>${secs.length ? secs.map(s => `<div class=rsec>${s.title ? `<h4>${hl(s.title)}</h4>` : ''}${mdHtml(s.lines)}</div>`).join('') : '<p class=meta>일치하는 규칙이 없습니다.</p>'}</section>
<section class=hsec><h3>작업 순서</h3><ol class=rl>
<li><b>용어 검토</b> 탭에서 용어를 확정하면 이 용어집과 가번역에 반영됩니다.</li>
<li><b>개정 번역</b> 탭: 매월 첫 영업일 오전 법무포털 "최근 제·개정규정"에서 전달 개정분이 자동으로 감지됩니다(직접 붙여 넣어 등록도 가능). 개정이 감지되면 가번역을 확인하고 <b>번역 의뢰서(.docx)</b>를 번역업체에 보냅니다. 의뢰서 끝의 "번역문 작성란"에 기존 영문이 들어 있으니, 바꾼 부분을 노란색 형광펜으로 표시해 달라고 요청합니다.</li>
<li>받은 .docx를 사례의 <b>번역본 업로드</b>로 올리면 조문별로 나뉘어 들어가고, 하이라이트 누락·경계값·인용 조문·개정일·용어를 자동으로 검토합니다.</li>
<li>검수 OK 후 <b>업로드용 영문 전문</b>을 내려받아 KRX 홈페이지에 올리고, 사례를 업로드 완료로 넘깁니다.</li></ol></section>
</div>`;
  const inp = document.getElementById('hq');
  if (render.focus) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); render.focus = false; }
}

async function save(name, data) {
  const dl = await claude.use('downloads');
  if (!dl) { A.toast('이 화면에서는 파일을 저장할 수 없습니다'); return; }
  try { await dl.save({ filename: name, data }); } catch (e) { if (e && e.code !== 'declined') A.toast('파일을 저장하지 못했습니다'); }
}
function termTable() { return [['국문', '영문', '상태', '쓰지 않을 표현']].concat(terms().map(t => [t.ko, t.en, t.state, t.avoid.join(', ') || '-'])); }
async function downloadDocx() {
  const today = new Date().toISOString().slice(0, 10);
  const blocks = [{ h: 1, text: 'KRX 영문 규정 번역 기준' }, { note: `작성일 ${today}. 용어집은 작업판 "용어 통일"에서 확정한 표현(확정 전이면 권고 표현)입니다.` }]
    .concat(KRXDOCX.mdBlocks(rules.replace(/^# .*\n/, '')))
    .concat([{ h: 2, text: '용어집' }, { table: termTable(), head: true }]);
  try { await save(`KRX_번역기준_${today}.docx`, await KRXDOCX.build(blocks)); } catch (e) { A.toast('문서를 만들지 못했습니다'); }
}
async function downloadGlossary() {
  const today = new Date().toISOString().slice(0, 10), ts = terms();
  const n = s => ts.filter(t => t.state === s).length;
  const blocks = [{ h: 1, text: 'KRX 영문 규정 용어집' }, { note: `작성일 ${today}. 총 ${ts.length}개(확정 ${n('확정')} · 보류 ${n('보류')} · 권고 ${n('권고')}). "용어 검토" 탭에서 확정한 표현, 확정 전이면 권고 표현입니다.` }, { table: termTable(), head: true }];
  try { await save(`KRX_용어집_${today}.docx`, await KRXDOCX.build(blocks)); } catch (e) { A.toast('문서를 만들지 못했습니다'); }
}
async function downloadMd() {
  const today = new Date().toISOString().slice(0, 10);
  const md = rules + '\n\n## 용어집\n\n| 국문 | 영문 | 상태 | 쓰지 않을 표현 |\n|---|---|---|---|\n' + terms().map(t => `| ${t.ko} | ${t.en} | ${t.state} | ${t.avoid.join(', ') || '-'} |`).join('\n') + '\n';
  await save(`KRX_번역기준_${today}.md`, md);
}

let qt;
document.addEventListener('input', e => { if (e.target.id === 'hq') { clearTimeout(qt); qt = setTimeout(() => { q = e.target.value.trim(); render.focus = true; render(); }, 200); } });
document.addEventListener('click', e => { if (A && A.tab() === 'home') { if (e.target.id === 'hdocx') downloadDocx(); if (e.target.id === 'hmd') downloadMd(); if (e.target.id === 'hgl') downloadGlossary(); } });

window.KRXHOME = {
  async init(api) { A = api; try { rules = await fetch('tools/translation_rules.md').then(r => r.text()); } catch (e) { rules = '번역 규칙을 불러오지 못했습니다.'; } if (A.tab() === 'home') render(); },
  render
};
}
