/* 최소한의 .docx 만들기·읽기 (JSZip 필요)
   KRXDOCX.build(blocks) -> Blob
     blocks: {h:1|2|3, text} | {p: text 또는 [{t, b, hl, i, color}]} | {li: text} | {table: [[셀,...],...], head: true} | {note: text} | {pb: true}
   KRXDOCX.read(file) -> [{text, runs:[{t, hl, ins}]}]  (표 안의 문단도 순서대로, 삭제 표시(w:del)는 제외, 추가 표시(w:ins)는 ins) */
{
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const x = s => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const run = r => {
  const p = (r.b ? '<w:b/>' : '') + (r.i ? '<w:i/>' : '') + (r.color ? `<w:color w:val="${r.color}"/>` : '') + (r.sz ? `<w:sz w:val="${r.sz}"/><w:szCs w:val="${r.sz}"/>` : '') + (r.hl ? '<w:highlight w:val="yellow"/>' : '');
  return String(r.t ?? '').split('\t').map((seg, i) => (i ? '<w:r><w:tab/></w:r>' : '') + `<w:r>${p ? `<w:rPr>${p}</w:rPr>` : ''}<w:t xml:space="preserve">${x(seg)}</w:t></w:r>`).join('');
};
const para = (runs, style, extra = '') => `<w:p>${style || extra ? `<w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${extra}</w:pPr>` : ''}${runs.map(run).join('')}</w:p>`;
const lines = (text, style, rp = {}) => String(text ?? '').split('\n').map(l => para([{ t: l, ...rp }], style)).join('');
function body(blocks) {
  let o = '';
  for (const b of blocks) {
    if (b.h) o += lines(b.text, 'Heading' + b.h);
    else if (b.li) o += para(Array.isArray(b.li) ? [{ t: '• ' }].concat(b.li) : [{ t: '• ' + b.li }], null, '<w:ind w:left="360" w:hanging="240"/>');
    else if (b.note) o += lines(b.note, null, { i: true, color: '555555' });
    else if (b.pb) o += '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
    else if (b.table) {
      const nc = Math.max(1, ...b.table.map(r => r.length)), cw = Math.floor(9500 / nc);
      o += '<w:tbl><w:tblPr><w:tblStyle w:val="Grid"/><w:tblW w:w="5000" w:type="pct"/><w:tblLook w:val="04A0"/></w:tblPr><w:tblGrid>' + ('<w:gridCol w:w="' + cw + '"/>').repeat(nc) + '</w:tblGrid>';
      b.table.forEach((row0, ri) => { let row = row0.slice();
        while (row.length < nc) row = row.concat(['']);
        o += '<w:tr>' + row.map(c => `<w:tc><w:tcPr><w:tcW w:w="${cw}" w:type="dxa"/>${ri === 0 && b.head ? '<w:shd w:val="clear" w:color="auto" w:fill="DCE3F2"/>' : ''}</w:tcPr>${String(c ?? '').split('\n').map(l => para([{ t: l, b: ri === 0 && b.head, sz: 19 }])).join('') || '<w:p/>'}</w:tc>`).join('') + '</w:tr>';
      });
      o += '</w:tbl>' + para([{ t: '' }]);
    } else if (b.p !== undefined) o += Array.isArray(b.p) ? para(b.p) : lines(b.p);
  }
  return o;
}
const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="Malgun Gothic" w:cs="Times New Roman"/><w:sz w:val="21"/><w:szCs w:val="21"/><w:lang w:val="en-US" w:eastAsia="ko-KR"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="80" w:line="300" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:color w:val="0B1F4B"/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="220" w:after="80"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:color w:val="1A4FA0"/><w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="160" w:after="60"/><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:style>
<w:style w:type="table" w:styleId="Grid"><w:name w:val="Grid"/><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:color="A6A6A6"/><w:left w:val="single" w:sz="4" w:color="A6A6A6"/><w:bottom w:val="single" w:sz="4" w:color="A6A6A6"/><w:right w:val="single" w:sz="4" w:color="A6A6A6"/><w:insideH w:val="single" w:sz="4" w:color="A6A6A6"/><w:insideV w:val="single" w:sz="4" w:color="A6A6A6"/></w:tblBorders><w:tblCellMar><w:left w:w="80" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style></w:styles>`;

async function build(blocks) {
  if (!window.JSZip) throw new Error('JSZip not loaded');
  const z = new JSZip();
  z.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`);
  z.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`);
  z.file('word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
  z.file('word/styles.xml', STYLES);
  z.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${W}"><w:body>${body(blocks)}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1300" w:right="1200" w:bottom="1300" w:left="1200" w:header="700" w:footer="700" w:gutter="0"/></w:sectPr></w:body></w:document>`);
  return z.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}

async function read(file) {
  if (!window.JSZip) throw new Error('JSZip not loaded');
  const z = await JSZip.loadAsync(file);
  const f = z.file('word/document.xml');
  if (!f) throw new Error('not_docx');
  const doc = new DOMParser().parseFromString(await f.async('string'), 'application/xml');
  const out = [];
  const isHl = rPr => {
    if (!rPr) return false;
    const h = rPr.getElementsByTagNameNS(W, 'highlight')[0];
    if (h && (h.getAttributeNS(W, 'val') || h.getAttribute('w:val')) !== 'none') return true;
    const s = rPr.getElementsByTagNameNS(W, 'shd')[0];
    const fill = s && (s.getAttributeNS(W, 'fill') || s.getAttribute('w:fill') || '').toUpperCase();
    return !!fill && fill !== 'AUTO' && fill !== 'FFFFFF' && fill !== '000000';
  };
  function walkP(node, ins, runs) {
    for (const c of node.childNodes) {
      if (c.nodeType !== 1) continue;
      const n = c.localName;
      if (n === 'del' || n === 'moveFrom') continue;
      if (n === 'ins' || n === 'moveTo') { walkP(c, true, runs); continue; }
      if (n === 'r') {
        const rPr = [...c.childNodes].find(k => k.localName === 'rPr');
        const hl = isHl(rPr);
        let t = '';
        for (const k of c.childNodes) { if (k.localName === 't') t += k.textContent; else if (k.localName === 'tab') t += '\t'; else if (k.localName === 'br' || k.localName === 'cr') t += '\n'; }
        if (t) runs.push({ t, hl, ins });
        continue;
      }
      if (n === 'pPr') continue;
      walkP(c, ins, runs);
    }
  }
  function walkBody(node) {
    for (const c of node.childNodes) {
      if (c.nodeType !== 1) continue;
      if (c.localName === 'p') { const runs = []; walkP(c, false, runs); out.push({ text: runs.map(r => r.t).join(''), runs }); }
      else if (c.localName === 'tbl' || c.localName === 'tr' || c.localName === 'tc' || c.localName === 'sdt' || c.localName === 'sdtContent') walkBody(c);
    }
  }
  walkBody(doc.getElementsByTagNameNS(W, 'body')[0]);
  return out;
}

// markdown(번역 규칙) -> blocks
function mdBlocks(md) {
  const bl = []; let tbl = null;
  const strip = s => s.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1');
  for (const raw of String(md || '').split('\n')) {
    const l = raw.trimEnd();
    if (/^\|/.test(l)) { if (/^\|[\s\-:|]+\|$/.test(l)) continue; const cells = l.replace(/^\||\|$/g, '').split('|').map(c => strip(c.trim())); if (!tbl) { tbl = { table: [], head: true }; bl.push(tbl); } tbl.table.push(cells); continue; }
    tbl = null;
    if (!l.trim()) continue;
    const h = l.match(/^(#{1,3})\s+(.*)$/);
    if (h) { bl.push({ h: h[1].length, text: strip(h[2]) }); continue; }
    const li = l.match(/^\s*(?:[-*]|\d+\.)\s+(.*)$/);
    if (li) { bl.push({ li: strip(li[1]) }); continue; }
    bl.push({ p: strip(l) });
  }
  return bl;
}

window.KRXDOCX = { build, read, mdBlocks };
}
