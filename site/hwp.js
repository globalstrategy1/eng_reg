/* 한글(.hwp 5.0 / .hwpx) 문서에서 문단과 표를 읽는다.
   KRXHWP.read(arrayBuffer) -> { blocks: [{type:'p', text} | {type:'table', rows: [[cellText,...],...]}] }
   .hwp: OLE(CFB) 컨테이너 → BodyText/SectionN (raw deflate) → 레코드(PARA_TEXT, LIST_HEADER, TABLE)
   .hwpx: zip → Contents/sectionN.xml (hp:p, hp:tbl/hp:tr/hp:tc)
   배포용(암호화) 문서는 읽을 수 없다. */
(function (root) {
const T = { PARA_HEADER: 66, PARA_TEXT: 67, CTRL_HEADER: 71, LIST_HEADER: 72, TABLE: 77 };

function cfb(buf) {
  const dv = new DataView(buf), u8 = new Uint8Array(buf);
  const sig = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
  if (!sig.every((b, i) => u8[i] === b)) throw new Error('not_cfb');
  const ss = 1 << dv.getUint16(0x1E, true), mss = 1 << dv.getUint16(0x20, true);
  const nFat = dv.getUint32(0x2C, true), dirStart = dv.getUint32(0x30, true), cutoff = dv.getUint32(0x38, true);
  const miniFatStart = dv.getUint32(0x3C, true), nMiniFat = dv.getUint32(0x40, true);
  let difatSec = dv.getUint32(0x44, true);
  const off = s => (s + 1) * ss;
  const difat = [];
  for (let i = 0; i < 109; i++) { const v = dv.getUint32(0x4C + i * 4, true); if (v < 0xFFFFFFFA) difat.push(v); }
  while (difatSec < 0xFFFFFFFA && difat.length < nFat) {
    const o = off(difatSec);
    for (let i = 0; i < ss / 4 - 1; i++) { const v = dv.getUint32(o + i * 4, true); if (v < 0xFFFFFFFA) difat.push(v); }
    difatSec = dv.getUint32(o + ss - 4, true);
  }
  const fat = [];
  for (const s of difat.slice(0, nFat)) { const o = off(s); for (let i = 0; i < ss / 4; i++) fat.push(dv.getUint32(o + i * 4, true)); }
  const chain = (start, table) => { const out = []; let s = start, guard = 0; while (s < 0xFFFFFFFA && guard++ < 1e6) { out.push(s); s = table[s]; } return out; };
  const readChain = (start, size) => { const secs = chain(start, fat), o = new Uint8Array(secs.length * ss); secs.forEach((s, i) => o.set(u8.subarray(off(s), off(s) + ss), i * ss)); return size == null ? o : o.subarray(0, size); };
  const dirBytes = readChain(dirStart);
  const ents = [];
  for (let i = 0; i + 128 <= dirBytes.length; i += 128) {
    const d = new DataView(dirBytes.buffer, dirBytes.byteOffset + i, 128);
    const nl = d.getUint16(0x40, true); let name = '';
    for (let j = 0; j < Math.max(0, nl - 2); j += 2) name += String.fromCharCode(d.getUint16(j, true));
    ents.push({ name, type: d.getUint8(0x42), left: d.getUint32(0x44, true), right: d.getUint32(0x48, true), child: d.getUint32(0x4C, true), start: d.getUint32(0x74, true), size: d.getUint32(0x78, true) });
  }
  const rootE = ents[0];
  const miniStream = rootE.start < 0xFFFFFFFA ? readChain(rootE.start, rootE.size) : new Uint8Array(0);
  let miniFat = [];
  if (nMiniFat && miniFatStart < 0xFFFFFFFA) { const mb = readChain(miniFatStart); const md = new DataView(mb.buffer, mb.byteOffset, mb.byteLength); for (let i = 0; i + 4 <= mb.length; i += 4) miniFat.push(md.getUint32(i, true)); }
  const paths = {};
  const walk = (id, prefix) => {
    if (id >= ents.length || id === 0xFFFFFFFF) return;
    const e = ents[id]; walk(e.left, prefix); walk(e.right, prefix);
    const p = prefix + e.name;
    if (e.type === 2) paths[p] = e;
    if (e.type === 1) walk(e.child, p + '/');
  };
  walk(rootE.child, '');
  const read = path => {
    const e = paths[path]; if (!e) return null;
    if (e.size < cutoff) { const secs = chain(e.start, miniFat), o = new Uint8Array(secs.length * mss); secs.forEach((s, i) => o.set(miniStream.subarray(s * mss, s * mss + mss), i * mss)); return o.subarray(0, e.size); }
    return readChain(e.start, e.size);
  };
  return { paths: Object.keys(paths), read };
}

async function inflateRaw(u8) {
  if (typeof DecompressionStream === 'undefined') throw new Error('no_decompress');
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  writer.write(u8).catch(() => {}); writer.close().catch(() => {});
  const reader = ds.readable.getReader(), chunks = []; let n = 0;
  try { for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); n += value.length; } }
  catch (e) { if (!n) throw e; } // HWP 섹션 끝의 여분 바이트(junk)는 무시
  const out = new Uint8Array(n); let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

function records(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), out = [];
  let p = 0;
  while (p + 4 <= u8.length) {
    const h = dv.getUint32(p, true); p += 4;
    const tag = h & 0x3FF, level = (h >>> 10) & 0x3FF; let size = (h >>> 20) & 0xFFF;
    if (size === 0xFFF) { size = dv.getUint32(p, true); p += 4; }
    out.push({ tag, level, data: u8.subarray(p, p + size) }); p += size;
  }
  return out;
}

const EXT = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
function paraText(d) {
  let s = '';
  for (let i = 0; i + 1 < d.length; i += 2) {
    const c = d[i] | (d[i + 1] << 8);
    if (c >= 32) { s += String.fromCharCode(c); continue; }
    if (c === 13) break;
    if (c === 10) s += '\n';
    else if (c === 9) s += '\t';
    else if (c === 30 || c === 31) s += ' ';
    else if (c === 24) s += '-';
    if (EXT.has(c)) i += 14;
  }
  return s;
}

function sectionBlocks(recs) {
  const blocks = [];
  const tstack = []; // {lvl, nRows, nCols, cells:Map, cur}
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    while (tstack.length && r.level <= tstack[tstack.length - 1].lvl) {
      const t = tstack.pop(), tb = finishTable(t);
      if (tstack.length) addText(tstack[tstack.length - 1], tableText(tb)); else blocks.push(tb);
    }
    if (r.tag === T.CTRL_HEADER && r.data.length >= 4) {
      const id = String.fromCharCode(r.data[3], r.data[2], r.data[1], r.data[0]);
      if (id === 'tbl ') tstack.push({ lvl: r.level, nRows: 0, nCols: 0, cells: [], cur: null });
      continue;
    }
    const top = tstack[tstack.length - 1];
    if (top && r.tag === T.TABLE && r.level === top.lvl + 1 && r.data.length >= 8) { const d = new DataView(r.data.buffer, r.data.byteOffset, r.data.byteLength); top.nRows = d.getUint16(4, true); top.nCols = d.getUint16(6, true); continue; }
    if (top && r.tag === T.LIST_HEADER && r.level === top.lvl + 1) {
      const d = new DataView(r.data.buffer, r.data.byteOffset, r.data.byteLength);
      let col = 0, row = 0;
      if (r.data.length >= 12) { col = d.getUint16(8, true); row = d.getUint16(10, true); }
      top.cur = { row, col, parts: [] }; top.cells.push(top.cur); continue;
    }
    if (r.tag === T.PARA_TEXT) {
      const t = paraText(r.data);
      if (top) addText(top, t); else blocks.push({ type: 'p', text: t });
    } else if (r.tag === T.PARA_HEADER && !top) {
      // empty paragraph (no PARA_TEXT follows)
      const nx = recs[i + 1];
      if (!nx || nx.tag !== T.PARA_TEXT || nx.level <= r.level) blocks.push({ type: 'p', text: '' });
    }
  }
  while (tstack.length) { const t = tstack.pop(), tb = finishTable(t); if (tstack.length) addText(tstack[tstack.length - 1], tableText(tb)); else blocks.push(tb); }
  return blocks;
}
function addText(t, s) { if (!t.cur) { t.cur = { row: 0, col: 0, parts: [] }; t.cells.push(t.cur); } t.cur.parts.push(s); }
function finishTable(t) {
  const nR = Math.max(t.nRows, ...t.cells.map(c => c.row + 1), 0), nC = Math.max(t.nCols, ...t.cells.map(c => c.col + 1), 0);
  const rows = Array.from({ length: nR }, () => Array(nC).fill(''));
  for (const c of t.cells) if (c.row < nR && c.col < nC) rows[c.row][c.col] = c.parts.join('\n').replace(/\n+$/, '');
  return { type: 'table', rows };
}
// 표 안의 표: 행마다 한 줄, 칸은 ' | ' 로 구분(칸 안의 줄바꿈은 띄어쓰기로) → 행·열 구조 유지
function tableText(tb) { return tb.rows.map(r => r.map(c => String(c).replace(/\s*\n\s*/g, ' ').trim()).join(' | ')).join('\n'); }

async function readHwp(buf) {
  const c = cfb(buf);
  const fh = c.read('FileHeader');
  if (!fh) throw new Error('not_hwp');
  const sig = String.fromCharCode(...fh.subarray(0, 17));
  if (sig !== 'HWP Document File') throw new Error('not_hwp');
  const props = new DataView(fh.buffer, fh.byteOffset, fh.byteLength).getUint32(36, true);
  if (props & 2) throw new Error('password');
  if (props & 4) throw new Error('distribution');
  const compressed = !!(props & 1);
  const secs = c.paths.filter(p => /^BodyText\/Section\d+$/.test(p)).sort((a, b) => +a.match(/\d+$/)[0] - +b.match(/\d+$/)[0]);
  const blocks = [];
  for (const s of secs) { let d = c.read(s); if (compressed) d = await inflateRaw(d); blocks.push(...sectionBlocks(records(d))); }
  return { blocks };
}

async function readHwpx(buf) {
  if (!root.JSZip) throw new Error('JSZip not loaded');
  const z = await root.JSZip.loadAsync(buf);
  const names = Object.keys(z.files).filter(n => /^Contents\/section\d+\.xml$/i.test(n)).sort((a, b) => +a.match(/(\d+)\.xml/i)[1] - +b.match(/(\d+)\.xml/i)[1]);
  if (!names.length) throw new Error('not_hwpx');
  const blocks = [];
  const local = n => n.localName || n.nodeName.split(':').pop();
  const ptext = p => { let s = ''; p.querySelectorAll('*').forEach(n => { const ln = local(n); if (ln === 't') s += n.textContent; else if (ln === 'lineBreak') s += '\n'; else if (ln === 'tab') s += '\t'; }); return s; };
  // 문단 글자(안쪽 표 제외) + 안쪽 표는 tableText 줄로
  const ptextOwn = p => { let s = ''; const rec = n => { for (const c of n.children) { const ln = local(c); if (ln === 'tbl') continue; if (ln === 't') s += c.textContent; else if (ln === 'lineBreak') s += '\n'; else if (ln === 'tab') s += '\t'; else if (c.children.length) rec(c); } }; rec(p); return s; };
  const subTables = n => { const out = []; const rec = x => { for (const c of x.children) { if (local(c) === 'tbl') out.push(c); else if (c.children.length) rec(c); } }; rec(n); return out; };
  const cellText = tc => { const parts = []; const rec = n => { for (const c of n.children) { const ln = local(c); if (ln === 'p') { const t = ptextOwn(c); if (t) parts.push(t); for (const st of subTables(c)) parts.push(tableText({ rows: tblRows(st) })); } else if (ln === 'tbl') parts.push(tableText({ rows: tblRows(c) })); else if (c.children.length) rec(c); } }; rec(tc); return parts.join('\n'); };
  const tblRows = t => { const rows = []; const rec = n => { for (const c of n.children) { const ln = local(c); if (ln === 'tr') rows.push([...c.children].filter(x => local(x) === 'tc').map(cellText)); else if (ln !== 'tbl' && c.children.length) rec(c); } }; rec(t); return rows; };
  const walk = (node, out) => {
    for (const c of node.children) {
      const ln = local(c);
      if (ln === 'tbl') {
        const rows = [];
        out.push({ type: 'table', rows: tblRows(c) });
      } else if (ln === 'p') {
        const tbls = subTables(c); // 바깥 표만(안쪽 표는 칸 내용으로 읽힘)
        if (tbls.length) walk({ children: tbls }, out); else out.push({ type: 'p', text: ptext(c) });
      } else if (c.children && c.children.length) walk(c, out);
    }
  };
  for (const n of names) { const doc = new DOMParser().parseFromString(await z.file(n).async('string'), 'application/xml'); walk(doc.documentElement, blocks); }
  return { blocks };
}

async function read(input) {
  const buf = input instanceof ArrayBuffer ? input : await input.arrayBuffer();
  const u8 = new Uint8Array(buf);
  if (u8[0] === 0x50 && u8[1] === 0x4B) return readHwpx(buf);
  return readHwp(buf);
}

root.KRXHWP = { read, _internal: { cfb, records, paraText, sectionBlocks } };
})(typeof window !== 'undefined' ? window : globalThis);
