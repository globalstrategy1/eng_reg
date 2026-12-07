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
  const ko = a.sinRows ? a.sinRows.map(r => `현행: ${r.o}\n개정: ${r.n}`).join('\n') : `개정 전: ${a.koOld}\n개정 후: ${a.koNew}`;
  return `## 번역 규칙
${cfgRules}

## 용어집
${glossary()}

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
