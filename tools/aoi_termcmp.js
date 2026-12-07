// 용어 검토: 국문·영문 대조 (baseline/{no}.json 의 현행 조문에서 해당 용어가 나오는 문장을 나란히)
const BL = {};
let REGNO = null; // 규정명 -> 번호 (오류 검토 데이터에서)
const regNo = r => { if (!REGNO) { REGNO = {}; F.forEach(f => { REGNO[f.reg] = f.no; }); } return REGNO[r]; };
const blLoad = no => BL[no] || (BL[no] = fetch('baseline/' + no + '.json').then(r => r.json()).catch(() => null));
const CIRC = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';
function tParas(t, ko) { const out = []; for (const l of String(t || '').split('\n')) { const s = l.trim(); const st = ko ? CIRC.includes(s[0]) : /^\(\d+\)/.test(s); if (st || !out.length) out.push([l]); else out[out.length - 1].push(l); } return out; }
function tPairs(a) { const k = tParas(a.ko, 1), e = tParas(a.en, 0); if (k.length !== e.length) return [[a.ko, a.en]]; const r = []; k.forEach((kp, i) => { const ep = e[i]; if (kp.length === ep.length) kp.forEach((l, j) => r.push([l, ep[j]])); else r.push([kp.join('\n'), ep.join('\n')]); }); return r; }
const tRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function koKeys(x) { return x.ko.split(/\s*\/\s*/).map(s => s.replace(/\(.*?\)/g, '').trim()).filter(Boolean); }
function koRegex(x) { const ks = koKeys(x).sort((a, b) => b.length - a.length); return ks.length ? new RegExp(ks.map(k => k.length === 1 ? `(?<![가-힣])${tRe(k)}(?![가-힣])` : tRe(k)).join('|'), 'g') : null; }
function enWords(x) {
  const clean = s => s.replace(/[가-힣]+/g, '').replace(/\(\s*\)/g, '').trim();
  const rec = x.rec.replace(/\)/g, '').split(/\s*\(\s*|\s*\/\s*/).map(clean).filter(s => s.length > 1);
  const avoid = x.vars.flatMap(v => v.v.replace(/\(.*?\)/g, '').split(/\s*\/\s*|·/)).map(clean).filter(s => s.length > 1);
  return { rec, avoid };
}
function markKo(t, re) { const h = esc(t); if (!re) return h; return h.replace(new RegExp(re.source.replace(/&/g, '&amp;'), 'g'), m => `<mark class=tk>${m}</mark>`); }
function markEn(t, w) {
  const h = esc(t), all = w.rec.concat(w.avoid).map(s => esc(s)).sort((a, b) => b.length - a.length);
  if (!all.length) return h;
  const av = new Set(w.avoid.map(s => esc(s).toLowerCase()));
  return h.replace(new RegExp(all.map(tRe).join('|'), 'gi'), m => `<mark class="${av.has(m.toLowerCase()) ? 'tbad' : 'tok'}">${m}</mark>`);
}
async function termCmp(x) {
  const el = document.getElementById('tcmp'); if (!el) return;
  const re = koRegex(x), w = enWords(x);
  const cited = new Set([...x.why.matchAll(/제(\d+)조(?:의(\d+))?/g)].map(m => m[2] ? m[1] + '-' + m[2] : m[1]));
  const regs = String(x.regs || '').split(/\s*,\s*/).filter(r => regNo(r));
  const rows = []; let total = 0;
  for (const rg of regs) {
    const d = await blLoad(regNo(rg)); if (!d || !re) continue;
    const hits = d.articles.filter(a => !a.del && (re.lastIndex = 0, re.test(a.ko)));
    total += hits.length;
    hits.sort((a, b) => (cited.has(b.id) ? 1 : 0) - (cited.has(a.id) ? 1 : 0));
    let n = 0;
    for (const a of hits) {
      if (n >= 4) break;
      const p = tPairs(a).find(([k]) => (re.lastIndex = 0, re.test(k))); if (!p) continue;
      rows.push({ loc: `${rg} 제${a.id.replace('-', '조의').replace(/^(\d+)$/, '$1')}${a.id.includes('-') ? '' : '조'}`, ko: p[0], en: p[1] }); n++;
    }
  }
  if (cur.terms !== x.id) return;
  const head = `<div class=tpair><div><span class=lb>국문 용어</span><b>${esc(x.ko)}</b></div><div><span class=lb>권고 영문</span><b>${esc(x.rec)}</b></div></div>`;
  el.innerHTML = head + (rows.length ? `<div class=tcmp><div class=tch><span>국문 (현행)</span><span>영문 (현행)</span></div>${rows.map(r => `<div class=tcl>${esc(r.loc)}</div><div class=tcr><p>${markKo(r.ko, re)}</p><p>${markEn(r.en, w)}</p></div>`).join('')}</div><p class=meta>현행 조문 ${total}곳에 나옴${total > rows.length ? ` · ${rows.length}곳 표시` : ''} · <mark class=tok>권고 표현</mark> <mark class=tbad>바꿔야 할 표현</mark></p>` : '<p class=meta>현행 조문에서 대조할 문장을 찾지 못했습니다.</p>');
}
