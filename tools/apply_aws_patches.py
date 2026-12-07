"""Apply this session's AWS-site changes on top of a fresh claude.ai artifact build.
Session instructions take precedence over the artifact:
  - site name 「영문규정운영포탈」, AWS runtime shim, first-business-day wording, "지금 확인" button,
    appendix(별표) display + skip-draft for appendix-only cases, AI review model display,
    comparison-table 현행/개정 column detection, keep forms on 10-second refresh,
    NO "대비표로 등록" button, AI draft buttons hidden (CSS in aws-runtime.js),
    final-regulation download dropdown on 홈 (final.js), built on the official English .docx files
    in templates/ (regdocx.js patches only the changed articles) - AWS-only files kept in the site folder.
usage: apply_aws_patches.py <artifact_dir> <out_dir>"""
import sys, os, shutil
SRC, OUT = sys.argv[1], sys.argv[2]

def patch(name, pairs):
    s = open(os.path.join(SRC, name), encoding='utf-8').read()
    for o, n, *cnt in pairs:
        c = cnt[0] if cnt else 1
        assert s.count(o) == c, (name, o[:70], s.count(o))
        s = s.replace(o, n)
    return s

# ---- index.html ----
html = patch('index.html', [
    ('<script src="https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js"></script>',
     '<script src="aws-runtime.js"></script>\n<script src="vendor/jszip.min.js"></script>'),
    ('<script src="docx.js"></script>', '<script src="docx.js"></script>\n<script src="regdocx.js"></script>\n<script src="final.js"></script>'),
])
# 전수조사 지적사항(2026-12, 정관·회원관리규정 시행세칙·회원시스템 접속 지침): 기존 용어·수정 목록(findings.json/glossary.json)은 지우지 않고 화면에서만 숨김.
# SHOW_AOI = false 로 바꾸면 원래 목록이 다시 보임. 개정 번역(검토) 탭과 워크플로는 원래 용어집(G0)을 그대로 씀.
AOI = [
    ('>용어 통일<small id=n-terms>', '>용어 검토<small id=n-terms>'),
    ('>수정 목록<small id=n-finds>', '>오류 검토<small id=n-finds>'),
    ('.code.cE{color:#5e6a7d}', '.code.cE{color:#5e6a7d}\n.sev.불일치{background:var(--acc);color:#fff}\n.sev.부적절{background:#f2b632;color:#2a1d00}\n.sev.신규{background:var(--line)}\n.aoin{display:block;font-size:12px;color:var(--mute);margin-top:2px}'),
    ("let updOpen = 0, F = [], G = [],", "const SHOW_AOI = true; // 정관 지적사항만 표시 (기존 항목은 숨김)\nlet G0 = [];\nlet updOpen = 0, F = [], G = [],"),
    ("    fc.innerHTML = '<option value=\"\">모든 우선순위</option>' + ['상', '중', '하'].map(p => `<option value=\"${p}\">우선순위 ${p}</option>`).join('');",
     "    const pris = ['상', '중', '하', '불일치', '부적절', '신규'].filter(p => G.some(g => g.pri === p));\n    fc.innerHTML = `<option value=\"\">${SHOW_AOI ? '모든 판정' : '모든 우선순위'}</option>` + pris.map(p => `<option value=\"${p}\">${priL(p)} (${G.filter(g => g.pri === p).length})</option>`).join('');"),
    ("function progress() {", "function priL(p) { return (/^[상중하]$/.test(p) ? '우선순위 ' : '판정 ') + p; }\nfunction progress() {"),
    ("<span class=\"sev ${esc(x.pri)}\">우선순위 ${esc(x.pri)}</span>", "<span class=\"sev ${esc(x.pri)}\">${esc(priL(x.pri))}</span>"),
    ("$('#list').innerHTML = `<div class=lhead><span>${v.length}건 표시</span>${bulk}</div>`",
     "$('#list').innerHTML = `<div class=lhead><span>${v.length}건 표시${SHOW_AOI ? `<span class=aoin>전수조사 ${tab === 'terms' ? '용어' : '지적사항'} · ${(R => R.length > 5 ? `${R.length}개 규정` : esc(R.join(' · ')))([...new Set(F.map(f => f.reg))])}</span>` : ''}</span>${bulk}</div>`"),
    ("    F = f; G = g;", "    F = f; G = g; G0 = g;\n    if (SHOW_AOI) { const [af, ag] = await Promise.all([fetch('aoi_findings.json').then(r => r.json()), fetch('aoi_glossary.json').then(r => r.json())]); F = af; G = ag; }"),
    ("const api = () => ({ db, user, me, get canWrite() { return canWrite && !!db; }, G, dec:", "const api = () => ({ db, user, me, get canWrite() { return canWrite && !!db; }, G: G0, HG: G, dec:"),
    ("function priL(p) {", open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'aoi_termcmp.js'), encoding='utf-8').read() + "function priL(p) {"),
    ("<p class=desc>${esc(x.why)}</p>\n<label class=f>통일할 영문 표현</label>", "<p class=desc>${esc(x.why)}</p>\n${SHOW_AOI ? '<div id=tcmp><p class=meta>국문·영문 대조를 불러오는 중…</p></div>' : ''}\n<label class=f>통일할 영문 표현</label>"),
    ("  $('#who').innerHTML = await whoLine(d);\n}", "  if (tab === 'terms' && SHOW_AOI) termCmp(x);\n  $('#who').innerHTML = await whoLine(d);\n}"),
    (".sev.신규{background:var(--line)}", ".sev.신규{background:var(--line)}\n.tpair{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:10px 0}.tpair>div{border:1px solid var(--line);padding:8px 10px}.tpair .lb{display:block;font-size:12px;color:var(--mute)}\n.tcmp{display:grid;grid-template-columns:1fr;border:1px solid var(--line);margin:6px 0}.tch,.tcr{display:grid;grid-template-columns:1fr 1fr}.tch span{font-size:12px;font-weight:700;padding:6px 10px;background:#eef1f6;color:#1f2a44}.tcl{font-size:12px;color:var(--mute);padding:6px 10px 0;border-top:1px solid var(--line)}.tcr p{margin:0;padding:4px 10px 8px;white-space:pre-wrap;line-height:1.55}.tcr p+p{border-left:1px solid var(--line)}\nmark.tk{background:#fde68a;color:inherit}mark.tok{background:#c9f0dc;color:inherit}mark.tbad{background:#fbd0d6;color:inherit}\n@media (max-width:760px){.tpair,.tch,.tcr{grid-template-columns:1fr}.tch span+span{display:none}.tcr p+p{border-left:0;border-top:1px dashed var(--line)}}"),
    # 오류 검토: 중요도 정렬(상→하 / 하→상). 같은 중요도 안에서는 조문 순서 유지
    ('<select id=freg aria-label="규정"></select>', '<select id=freg aria-label="규정"></select>\n<select id=fsort aria-label="정렬" hidden><option value="">조문 순</option><option value="sev">중요도 높은 순 (상→중→하)</option><option value="sevr">중요도 낮은 순 (하→중→상)</option></select>'),
    ("let filt = { q: '', cat: '', reg: '', s: 'all' }", "let filt = { q: '', cat: '', reg: '', s: 'all', sort: LS.get('fsort', '') }"),
    ('fr.hidden = false;', "fr.hidden = false; $('#fsort').hidden = false;"),
    ('fr.hidden = true;', "fr.hidden = true; $('#fsort').hidden = true;"),
    ('fc.value = filt.cat; fr.value = filt.reg;', "fc.value = filt.cat; fr.value = filt.reg; $('#fsort').value = filt.sort;"),
    ('  return items().filter(x => {', '  const SV = { 상: 0, 중: 1, 하: 2 };\n  const out = items().filter(x => {'),
    ('    return true;\n  });\n}', "    return true;\n  });\n  if (tab === 'finds' && filt.sort) out.sort((a, b) => ((SV[a.sev] ?? 3) - (SV[b.sev] ?? 3)) * (filt.sort === 'sev' ? 1 : -1));\n  return out;\n}"),
    ("  if (e.target.id === 'freg')", "  if (e.target.id === 'fsort') { filt.sort = e.target.value; LS.set('fsort', filt.sort); bulkArm = false; renderList(); }\n  if (e.target.id === 'freg')"),
]
for o, n in AOI:
    assert html.count(o) == 1, ('AOI', o[:70], html.count(o))
    html = html.replace(o, n)
for old in ('<title>KRX 영문 규정 작업판</title>', '<h1>KRX 영문 규정 작업판</h1>'):
    assert html.count(old) == 1, old
html = html.replace('<title>KRX 영문 규정 작업판</title>', '<title>영문규정운영포탈</title>').replace('<h1>KRX 영문 규정 작업판</h1>', '<h1>영문규정운영포탈</h1>')

# ---- workflow.js ----
wf = open(os.path.join(SRC, 'workflow.js'), encoding='utf-8').read()
wf = wf.replace('매월 첫째 월요일', '매월 첫 영업일').replace('첫째 월요일', '첫 영업일')
open(os.path.join(OUT, '_wf_tmp.js'), 'w', encoding='utf-8').write(wf)
SRC_WF = os.path.join(OUT, '_wf_tmp.js')
s = open(SRC_WF, encoding='utf-8').read()
def rep(o, n, c=1):
    global s
    assert s.count(o) == c, ('workflow.js', o[:70], s.count(o))
    s = s.replace(o, n)
# "지금 확인" button (no 대비표로 등록 button)
rep("""<button class="btn${view === 'regs' ? ' on' : ''}" data-wf=regs>규정 현황</button></div>`;""",
    """<button class="btn${view === 'regs' ? ' on' : ''}" data-wf=regs>규정 현황</button>${A.canWrite ? `<button class=btn data-act=runjob ${runningJob ? 'disabled' : ''}>${runningJob ? '확인 중…' : '지금 확인'}</button>` : ''}</div>`;""")
rep("let A = null, idx = [],", "let runningJob = false, A = null, idx = [],")
rep("""    if (!act) return;
    if (act === 'next')""", """    if (!act) return;
    if (act === 'runjob') {
      if (runningJob || !window.KRXAWS) return;
      runningJob = true; renderSoft(); A.toast('법무포털에서 개정 여부를 확인합니다. 1~3분 걸립니다');
      const before = job ? job.lastRun : null;
      try { const r = await KRXAWS.runJob(); if (!r.ok) throw 0; } catch (e) { runningJob = false; renderSoft(); return A.toast('확인을 시작하지 못했습니다'); }
      const t0 = Date.now();
      const wait = setInterval(() => { if ((job && job.lastRun !== before) || Date.now() - t0 > 360000) { clearInterval(wait); runningJob = false; renderSoft(); A.toast(job && job.lastRun !== before ? `확인 완료: 새 사례 ${job.found || 0}건` : '확인이 오래 걸리고 있습니다. 잠시 후 목록을 확인해 주세요'); } }, 3000);
      return;
    }
    if (act === 'next')""")
# appendix (별표) support
rep("  const counts = { new: 0, modified: 0, deleted: 0 }; changes.forEach(c => counts[c.change]++);",
    "  const counts = { new: 0, modified: 0, deleted: 0, byul: (meta.byul || []).length }; changes.forEach(c => counts[c.change]++);")
rep("note: meta.note || '', createdAt: new Date().toISOString(), createdBy: A.me || null };",
    "note: meta.note || '', byul: meta.byul || [], aiModel: meta.aiModel || null, createdAt: new Date().toISOString(), createdBy: A.me || null };")
rep("${c.deleted ? `삭제 ${c.deleted} ` : ''}· ${esc(SRC[u.source] || '')}",
    "${c.deleted ? `삭제 ${c.deleted} ` : ''}${c.byul ? `별표 ${c.byul} ` : ''}· ${esc(SRC[u.source] || '')}")
rep("${nFix ? `<span class=fixc>수정 필요 <b>${nFix}</b></span>` : ''}</div>",
    "${nFix ? `<span class=fixc>수정 필요 <b>${nFix}</b></span>` : ''}${(u.byul || []).length ? `<span>번역할 별표 <b>${u.byul.length}</b></span>` : ''}</div>\n${(u.byul || []).length ? `<div class=chk-panel><div class=chk-h><b>번역할 별표</b><span class=meta>${list.length ? '조문 번역과 함께 아래 별표도 번역해 주세요' : '본문 조문 변경 없음 · 별표만 번역하면 됩니다'}</span></div><ul class=iss>${u.byul.map(b => `<li class=i${b.change === 'deleted' ? '하' : '중'}><b>${esc(CH[b.change] || '')}</b>${esc(b.label.split('<')[0].trim())}${b.label.includes('<') ? ` <span class=meta>${esc(b.label.slice(b.label.indexOf('<')))}</span>` : ''}</li>`).join('')}</ul></div>` : ''}")
rep("if (!list.length) h += `<div class=empty>${artUnsub ? '본문이 바뀐 조문이 없습니다. 부칙이나 시행일만 바뀐 개정일 수 있습니다.' : '불러오는 중…'}</div>`;",
    "if (!list.length) h += `<div class=empty>${artUnsub ? ((u.byul || []).length ? '본문이 바뀐 조문이 없습니다. 위 별표만 번역하면 됩니다.' : '본문이 바뀐 조문이 없습니다. 부칙이나 시행일만 바뀐 개정일 수 있습니다.') : '불러오는 중…'}</div>`;")
rep("<span class=\"chg ${a.change}\">${CH[a.change]}</span>${a.review === 'ok'",
    "<span class=\"chg ${a.change}\">${CH[a.change]}</span>${a.aiText ? `<span class=chk>${a.aiText === 'koNew' ? '개정 후' : '개정 전'} 국문은 AI 재구성 · 원문 확인</span>` : ''}${a.review === 'ok'")
rep("function stepIdx(u) { return STEP_I[u.status] ?? 0; }",
    "function stepIdx(u) { return STEP_I[u.status] ?? 0; }\nfunction nextIdx(u) { const i = stepIdx(u) + 1; return i === 1 && !Object.keys(arts).length && (u.byul || []).length ? 2 : i; }")
rep("  if (cw && si < 4) h += `<div class=wfnext><button class=\"btn primary\" data-act=next>${STEPS[si + 1][1]} 단계로 →</button>",
    "  if (cw && si < 4) h += `<div class=wfnext><button class=\"btn primary\" data-act=next>${STEPS[nextIdx(u)][1]} 단계로 →</button>")
rep("    if (act === 'next') { const u = updates[cur], nx = STEPS[stepIdx(u) + 1][0];",
    "    if (act === 'next') { const u = updates[cur], nx = STEPS[nextIdx(u)][0];")
rep("    { h: 2, text: '요청 사항' },\n",
    "    ...((u.byul || []).length ? [{ h: 2, text: '번역할 별표' }, ...u.byul.map(x => ({ li: `${x.label.split('<')[0].trim()} (${CH[x.change] || ''})` })), { note: '별표 원문은 KRX 법무포털의 해당 규정 화면에서 내려받을 수 있습니다.' }] : []),\n    { h: 2, text: '요청 사항' },\n")
rep("\\n\\n## 번역 규칙\\n\\n${cfgRules",
    "${(u.byul || []).length ? `\\n\\n## 번역할 별표\\n\\n${u.byul.map(x => `- ${x.label.split('<')[0].trim()} (${CH[x.change] || ''})`).join('\\n')}` : ''}\\n\\n## 번역 규칙\\n\\n${cfgRules")
# case toolbar: three step cards (upload → review → finish), no translation-request brief, no AI draft
i0 = s.index("<div class=wftools>\n<button class=btn data-act=draftall")
i1 = s.index("<button class=btn data-act=full-html>업로드용 영문 전문 (.html)</button>\n</div>`;", i0)
i1 = s.index("</div>`;", i1) + len("</div>`;")
s = s[:i0] + """${(() => {
  const hasV = list.some(a => a.vendorText), aiLeft = list.filter(a => a.vendorText && a.change !== 'deleted' && !a.ai).length;
  const now = !hasV ? 1 : (nOk < list.length && si < 4) ? 2 : 3;
  const card = (n, title, sub, body) => `<div class="vstep${now === n ? ' now' : ' dim'}"><div class=vn>${n}</div><div><b>${title}</b><div class=meta>${sub}</div>${body}</div></div>`;
  return `<div class=vsteps>` +
    card(1, '번역본 올리기', hasV ? `✓ ${esc(u.vendorFile || '올린 번역본')}` : '번역업체가 보낸 번역본(.docx)', `<label class="btn up${cw ? '' : ' dis'}">${hasV ? '다시 올리기' : '번역본 올리기 (.docx)'}<input type=file id=wf-up accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" hidden ${cw ? '' : 'disabled'}></label>`) +
    card(2, '검토', hasV ? `검수 OK ${nOk}/${list.length}${nFix ? ` · 수정 필요 ${nFix}` : ''}` : '번역본을 올리면 검토할 수 있습니다', hasV ? `<button class="btn${aiRunning ? ' on' : ''}" data-act=aiall ${cw ? '' : 'disabled'}>${aiRunning ? 'AI 검토 중… (중지)' : aiLeft ? `AI 검토 시작 (${aiLeft}건)` : 'AI 검토 완료'}</button> <button class=btn data-act=adoptall ${cw ? '' : 'disabled'}>번역본 전체 채택</button>` : '') +
    card(3, '완료', '최종 번역으로 업로드용 영문 전문 만들기', `<button class="btn primary" data-act=full-html>영문 전문 내려받기 (.html)</button> <button class=lnk data-act=full-md>.md</button>`) +
  `</div>`;
})()}`;""" + s[i1:]
# status line: no AI-draft counter (drafting is not used on this site)
rep("<span>가번역 <b>${nDraft}/${nd.length}</b></span>", "")
# keep forms during the 10-second refresh
rep("if (ae && (ae.classList.contains('ft') || ['wf-tr', 'wf-rv', 'wf-due'].includes(ae.id))) renderSoft(); else render(); }",
    "if (view === 'new' || view === 'verify' || (ae && (ae.classList.contains('ft') || ['wf-tr', 'wf-rv', 'wf-due'].includes(ae.id)))) renderSoft(); else render(); }")
# AI review: record + show the model that answered
rep("{ ai: { overall: String((r && r.overall) || ''), items, at: new Date().toISOString(), applied: [] } }",
    "{ ai: { overall: String((r && r.overall) || ''), items, at: new Date().toISOString(), applied: [], model: (r && r._model) || '', backup: !!(r && r._backup) } }")
rep("<div class=aibox><div class=lb2><b>AI 검토</b><span class=meta>${esc(new Date(a.ai.at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }))}",
    "<div class=aibox><div class=lb2><b>AI 검토</b><span class=meta>${esc(new Date(a.ai.at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }))}${a.ai.model ? ` · ${/^claude/.test(a.ai.model) ? 'Claude' : /^gemini/.test(a.ai.model) ? 'Gemini' : 'NVIDIA'} ${esc(a.ai.model)}${a.ai.backup ? ' (예비 모델)' : ''}` : ''}")
# comparison table: find 현행/개정 columns from the header (some tables add 비고)
rep("  for (const b of blocks) if (b.type === 'table' && b.rows.length && b.rows[0].length >= 2) for (const r of b.rows) rows.push([cleanCell(r[0]), cleanCell(r[r.length - 1])]);",
    """  for (const b of blocks) if (b.type === 'table' && b.rows.length && b.rows[0].length >= 2) {
    // find the 현행 / 개정 columns from the header (some tables add a 비고 column on the right)
    const hi = b.rows.findIndex(r => r.some(c => /^현행$/.test(String(c).replace(/\\s/g, ''))));
    const head = hi >= 0 ? b.rows[hi].map(c => String(c).replace(/\\s/g, '')) : [];
    let oc = head.findIndex(c => c === '현행'), nc = head.findIndex(c => /^개정/.test(c));
    if (oc < 0) oc = 0; if (nc < 0) nc = Math.min(1, b.rows[0].length - 1);
    for (const r of b.rows) rows.push([cleanCell(r[oc]), cleanCell(r[nc])]);
  }""")
# ---- AI review: document context + 2-pass self-review (session instruction 2026-12-03; code in aireview.js) ----
import re as _re
_here = os.path.dirname(os.path.abspath(__file__))
_ar = open(os.path.join(_here, 'aireview.js'), encoding='utf-8').read()
_m = _re.search(r'// ---------- AI review ----------\nasync function aiReview\(uid, a\) \{.*?\n\}\n(?=function aiHtml)', s, _re.S)
assert _m, 'workflow.js aiReview block'
s = s[:_m.start()] + _ar + s[_m.end():]
_o = "${a.ai.backup ? ' (예비 모델)' : ''}` : ''}"
assert s.count(_o) == 1, 'aiHtml model label'
s = s.replace(_o, _o + "${a.ai.passes === 2 ? ' · 2단계 검토' : ''}${a.ai.recheck ? ' · 재검토' : ''}")
_o2 = "'<p class=meta>고칠 부분을 찾지 못했습니다.</p>'}</div>`;"
assert s.count(_o2) == 1, 'aiHtml tail'
s = s.replace(_o2, "'<p class=meta>고칠 부분을 찾지 못했습니다.</p>'}${a.ai.auto && a.ai.auto.length ? `<div class=aiauto><b>자동 점검</b> (코드가 찾은 의심 부분, 직접 확인)<ul>${a.ai.auto.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}</div>`;")
_rules = os.path.join(SRC, 'tools', 'translation_rules.md')
if os.path.exists(_rules):
    _rt = open(_rules, encoding='utf-8').read()
    if '정의어·지시어·수식 관계' not in _rt:
        os.makedirs(os.path.join(OUT, 'tools'), exist_ok=True)
        open(os.path.join(OUT, 'tools', 'translation_rules.md'), 'w', encoding='utf-8').write(_rt + open(os.path.join(_here, 'rules_addendum.md'), encoding='utf-8').read())
# ---- 재검토: 검수 OK한 조문까지 현재 최종 번역(없으면 번역본)으로 AI 검토를 다시 함 (2026-12-07) ----
rep("""async function aiAll(uid) {
  if (aiRunning) { aiRunning.stop = true; return; }
  aiRunning = { stop: false }; render();
  const todo = caseArts().filter(a => a.vendorText && a.change !== 'deleted' && !a.ai);
  let n = 0; for (const a of todo) { if (aiRunning.stop) break; if (!(await aiReview(uid, a))) break; n++; }
  aiRunning = null; A.toast(`AI 검토 ${n}건 완료`); render();
}""", """// 진행 표시: 몇 번째 조문을 보고 있는지, 경과 시간 (조문당 2~3분)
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
}""")
rep("""${aiRunning ? 'AI 검토 중… (중지)' : aiLeft ? `AI 검토 시작 (${aiLeft}건)` : 'AI 검토 완료'}</button> <button class=btn data-act=adoptall ${cw ? '' : 'disabled'}>번역본 전체 채택</button>""",
    """${aiRunning ? aiLabel() : aiLeft ? `AI 검토 시작 (${aiLeft}건)` : 'AI 검토 완료'}</button> <button class=btn data-act=adoptall ${cw ? '' : 'disabled'}>번역본 전체 채택</button> <button class=btn data-act=airerun ${cw && !aiRunning ? '' : 'disabled'} title="검수 OK한 조문까지 지금의 최종 번역으로 AI 검토를 다시 합니다">재검토 (전체 ${list.filter(a => a.vendorText && a.change !== 'deleted').length}건)</button>""")
rep("    if (act === 'aiall') return aiAll(cur);",
    "    if (act === 'aiall') return aiAll(cur);\n    if (act === 'airerun') { const n = caseArts().filter(a => a.vendorText && a.change !== 'deleted').length; if (!confirm(`검수 OK한 조문을 포함해 ${n}개 조문을 지금의 최종 번역 기준으로 다시 검토합니다.\\n조문당 2~3분 걸리고, 기존 AI 검토 결과는 새 결과로 바뀝니다. 계속할까요?`)) return; return aiAll(cur, true); }")
os.remove(SRC_WF)
open(os.path.join(OUT, 'workflow.js'), 'w', encoding='utf-8').write(s)

# ---- home.js ----
hs = open(os.path.join(SRC, 'home.js'), encoding='utf-8').read().replace('매월 첫째 월요일', '매월 첫 영업일').replace('첫째 월요일', '첫 영업일')
anchor = '<button class=btn id=hmd>.md</button></div>'
assert hs.count(anchor) == 1, 'home.js toolbar anchor'
hs = hs.replace(anchor, anchor + "\n${window.KRXFINAL ? KRXFINAL.html() : ''}")
# 홈 용어집 = 용어 검토 탭의 용어(전수조사). 워크플로(개정 번역)는 기존 용어집 A.G 를 그대로 씀
assert hs.count('return A.G.map(g => {') == 1, 'home terms'
hs = hs.replace('return A.G.map(g => {', 'return (A.HG || A.G).map(g => {')
# 홈: 용어집 표는 길어서 빼고, 용어집만 따로 내려받는 버튼(.docx)
_gl_s = hs.index('<section class=hsec><h3>용어집 ')
_gl_e = hs.index('</tbody></table></div></section>\n', _gl_s) + len('</tbody></table></div></section>\n')
_gl = hs[_gl_s:_gl_e].replace('<h3>용어집 <span class=meta>(${ts.length}개)</span></h3>', '<h3>용어 검색 결과 <span class=meta>(${ts.length}개)</span></h3>')
_glb = '${q ? `' + _gl.rstrip('\n') + '` : `<p class=meta>검색창에 국문이나 영문을 입력하면 용어 검토의 용어(${(A.HG || A.G).length}개)도 함께 찾아 보여 줍니다. 전체 목록은 「용어집 내려받기」로 받을 수 있습니다.</p>`}\n'
hs = hs[:_gl_s] + hs[_gl_e:]
assert hs.count('<section class=hsec><h3>번역 규칙</h3>') == 1
hs = hs.replace('<section class=hsec><h3>번역 규칙</h3>', _glb + '<section class=hsec><h3>번역 규칙</h3>')
for _o, _n in [
    ('placeholder="규칙·용어 검색 (예: 이상, customer margin, §)"', 'placeholder="규칙·용어 검색 (예: 주주총회, preferred shares, 이상)"'),
    ('<button class=btn id=hmd>.md</button>', '<button class=btn id=hmd>.md</button><button class=btn id=hgl>용어집 내려받기 (.docx)</button>'),
    ('"용어 통일" 탭에서 확정한 표현을 반영합니다.', '"용어 검토" 탭에서 확정한 표현을 반영합니다(확정 전이면 권고 표현). 용어집은 오른쪽 버튼으로 내려받으세요.'),
    ('<li><b>용어 통일</b> 탭에서', '<li><b>용어 검토</b> 탭에서'),
    ("if (e.target.id === 'hmd') downloadMd(); }", "if (e.target.id === 'hmd') downloadMd(); if (e.target.id === 'hgl') downloadGlossary(); }"),
    ('async function downloadMd() {', """async function downloadGlossary() {
  const today = new Date().toISOString().slice(0, 10), ts = terms();
  const n = s => ts.filter(t => t.state === s).length;
  const blocks = [{ h: 1, text: 'KRX 영문 규정 용어집' }, { note: `작성일 ${today}. 총 ${ts.length}개(확정 ${n('확정')} · 보류 ${n('보류')} · 권고 ${n('권고')}). "용어 검토" 탭에서 확정한 표현, 확정 전이면 권고 표현입니다.` }, { table: termTable(), head: true }];
  try { await save(`KRX_용어집_${today}.docx`, await KRXDOCX.build(blocks)); } catch (e) { A.toast('문서를 만들지 못했습니다'); }
}
async function downloadMd() {"""),
]:
    assert hs.count(_o) == 1, ('home', _o[:50], hs.count(_o))
    hs = hs.replace(_o, _n)
open(os.path.join(OUT, 'home.js'), 'w', encoding='utf-8').write(hs)
open(os.path.join(OUT, 'index.html'), 'w', encoding='utf-8').write(html)
print('patched index.html, workflow.js, home.js ->', OUT)
