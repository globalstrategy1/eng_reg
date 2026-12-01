// KRX 법무포털(rule.krx.co.kr) 수집 도구
//   node krx_rule.js tree <out.json>                 현행 규정 트리(규정명, bookid, 제·개정일)
//   node krx_rule.js view <bookid> <out.json>        규정 본문을 조문 단위 JSON으로
//   node krx_rule.js parse <in.html> <out.json>      저장된 본문 HTML을 같은 방식으로 파싱
//   node krx_rule.js recent <out.json>               '최근 제·개정규정' 목록 전체(규정명, bookid, 제·개정일, 시행일, 구분)
// 요청 사이에 간격을 두고 필요한 규정만 받는다.
const { chromium } = require('playwright');
const fs = require('fs');

// 브라우저 안에서 실행: regulationViewPop.do HTML -> {title, revision, articles:[{id,title,ko,deleted}]}
function parseRegHtml(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const clean = t => (t || '').replace(/ /g, ' ').replace(/[ \t\r\n]+/g, ' ').trim();
  const bodies = [...doc.querySelectorAll('#innerbody')];
  const ib = bodies.sort((a, b) => b.querySelectorAll('.Mjo').length - a.querySelectorAll('.Mjo').length)[0];
  const title = clean((doc.querySelector('p.title') || {}).textContent);
  const revision = clean((doc.querySelector('p.jang') || {}).textContent);
  const inline = el => { let s = ''; for (const c of el.childNodes) { if (c.nodeType === 3) s += c.textContent; else if (c.nodeType === 1 && c.tagName !== 'DIV' && c.tagName !== 'TABLE' && !(c.tagName === 'IMG')) s += c.tagName === 'BR' ? ' ' : inline(c); } return s; };
  const table = t => [...t.querySelectorAll('tr')].map(tr => '| ' + [...tr.querySelectorAll('td,th')].map(td => clean(td.textContent)).join(' | ') + ' |').join('\n');
  const walk = (el, out) => {
    for (const c of el.children) {
      if (c.tagName === 'TABLE') { out.push(table(c)); continue; }
      if (c.tagName !== 'DIV') { c.querySelectorAll && c.querySelectorAll('table').forEach(t => out.push(table(t))); continue; }
      const t = clean(inline(c));
      if (t) out.push(t);
      walk(c, out);
    }
  };
  const arts = [];
  for (const k of ib.children) {
    if (k.tagName === 'P' && k.classList.contains('buchik_title')) break; // 부칙부터는 본문 아님
    const mjo = k.tagName === 'DIV' && k.querySelector('div.Mjo');
    if (!mjo) continue;
    const st = mjo.querySelector('strong');
    const head = clean(st ? st.textContent : '');
    const m = head.match(/^제(\d+)조(?:의(\d+))?\s*(?:\((.*)\))?/);
    if (!m) continue;
    if (st) st.remove();
    const lines = [];
    const first = clean(inline(mjo)); if (first) lines.push(first);
    walk(mjo, lines);
    k.querySelectorAll(':scope > div.jotag').forEach(j => lines.push(clean(j.textContent)));
    const ko = lines.join('\n');
    const id = m[1] + (m[2] ? '-' + m[2] : '');
    const t = (m[3] || '').trim();
    arts.push({ id, title: t, ko, deleted: /^삭제/.test(t) || /^삭제\s*</.test(ko) || /^①\s*삭제\s*<[^\n]*$/.test(ko) });
  }
  return { title, revision, articles: arts };
}

async function session() {
  const b = await chromium.launch();
  const p = await b.newPage();
  p.on('dialog', d => d.dismiss());
  await p.goto('https://rule.krx.co.kr/out/index.do', { waitUntil: 'networkidle' });
  return { b, p };
}

async function tree(out) {
  const { b, p } = await session();
  await Promise.all([p.waitForNavigation({ waitUntil: 'networkidle' }), p.click('li[vo2="BYLAW"]:not([vo1]) a')]);
  await p.waitForTimeout(2000);
  const fetchNode = node => p.evaluate(async node => {
    const token = document.querySelector("meta[name='_csrf']").content;
    const body = new URLSearchParams({ statecd: '현행', mtype: 'htree', Menucd: 'BYLAW', webgbn: 'OUT', gbnid: '0', gbn2: 'out', node: String(node), csrf: '_csrf' });
    const r = await fetch('/out/regulation/getTreeNode.do', { method: 'POST', headers: { 'X-CSRF-Token': token, 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' }, body });
    return await r.json();
  }, node);
  const docs = [];
  async function walk(node, path) {
    await p.waitForTimeout(700);
    for (const k of await fetchNode(node)) {
      if (k.catcd === 'folder') await walk(k.id, path.concat(k.text));
      else docs.push({ path: path.join(' > '), title: k.title || k.qtip || k.text, catid: String(k.catid), bookid: String(k.bookid), promuldt: k.promuldt, startdt: k.startdt, revcd: k.revcd, revcha: k.revcha });
    }
  }
  await walk(0, []);
  fs.writeFileSync(out, JSON.stringify(docs, null, 1));
  console.log('tree', docs.length);
  await b.close();
}

async function recent(out) {
  const { b, p } = await session();
  await Promise.all([p.waitForNavigation({ waitUntil: 'networkidle' }), p.click('li[vo1="recent"] a')]);
  await p.waitForTimeout(2000);
  const rows = [];
  for (let start = 0, total = 1; start < total; start += 100) {
    const r = await p.evaluate(async start => {
      const tok = document.querySelector("meta[name='_csrf']").content;
      const body = new URLSearchParams({ start: String(start), limit: '100', mtype: 'recent', Menucd: 'BYLAW', stit: '규정', gbnid: '0', webgbn: 'OUT', gbn2: 'out', pagesize: '100', Menuid: '', Schtxt: '', stitle: 'Y', scontent: 'N', csrf: 'X-CSRF-TOKEN' });
      const res = await fetch('/web/regulation/regulationListData.do', { method: 'POST', headers: { 'X-CSRF-Token': tok, 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' }, body });
      return await res.json();
    }, start);
    total = r.total || 0;
    rows.push(...(r.result || []));
    await p.waitForTimeout(700);
  }
  const d = s => { const m = String(s || '').match(/(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})/); return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : ''; };
  const list = rows.map(x => ({ title: x.TITLE, bookid: String(x.BOOKID), obookid: String(x.OBOOKID), catid: String(x.CATID), promuldt: d(x.PROMULDT), startdt: d(x.STARTDT), revcd: x.REVCD, promulno: x.PROMULNO, revcha: x.REVCHA, kind: x.BOOKCD }));
  fs.writeFileSync(out, JSON.stringify(list, null, 1));
  console.log('recent', list.length);
  await b.close();
}

async function view(bookid, out) {
  const { b, p } = await session();
  const html = await p.evaluate(async bookid => {
    const tok = document.querySelector("meta[name='_csrf']").content;
    const r = await fetch('/out/regulation/regulationViewPop.do', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ bookid, noformyn: 'N', _csrf: tok }) });
    return await r.text();
  }, bookid);
  const res = await p.evaluate(parseRegHtml, html);
  res.bookid = bookid;
  fs.writeFileSync(out, JSON.stringify(res, null, 1));
  console.log('view', bookid, res.title, res.articles.length);
  await b.close();
}

async function parse(inp, out) {
  const b = await chromium.launch();
  const p = await b.newPage();
  const res = await p.evaluate(parseRegHtml, fs.readFileSync(inp, 'utf8'));
  fs.writeFileSync(out, JSON.stringify(res, null, 1));
  console.log('parse', res.title, res.articles.length);
  await b.close();
}

const [cmd, a, c] = process.argv.slice(2);
(cmd === 'tree' ? tree(a) : cmd === 'recent' ? recent(a) : cmd === 'view' ? view(a, c) : cmd === 'parse' ? parse(a, c) : Promise.reject(new Error('usage: tree|recent|view|parse'))).catch(e => { console.error(e); process.exit(1); });
