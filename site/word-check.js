/* Resolve every accepted finding against the unmodified Word paragraphs, then
   re-open the saved package. One finding may require several atomic edits. */
(() => {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const nodes = (p, tag) => [...p.getElementsByTagNameNS(W, tag)];
  const parse = xml => {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    if (doc.querySelector('parsererror') || !nodes(doc, 'body').length) throw Error('Word XML 오류');
    return doc;
  };
  const is = (n, tag) => n.namespaceURI === W && n.localName === tag;
  function visible(p) {
    const out = [];
    function visit(n) {
      for (const c of n.children) {
        if (['pPr','rPr','del','moveFrom','p'].some(tag => is(c,tag))) continue;
        if (is(c,'t') || is(c,'tab') || is(c,'br')) out.push(c);
        else visit(c);
      }
    }
    visit(p);
    return out;
  }
  const value = n => is(n,'tab') ? '\t' : is(n,'br') ? '\n' : n.textContent;
  const read = p => visible(p).map(value).join('');
  const norm = t => t.replace(/[‘’]/g,"'").replace(/[“”]/g,'"').replace(/[‐‑–—]/g,'-')
    .replace(/[\u00ad\u200b]/g,'').replace(/\s+/g,' ').trim();
  const unsafe = s => !s || /[\x00-\x1f가-힣…]|\.\.\.|\s\/\s|→/.test(s);
  const duplicate = s => /[.]{2,}|\b([a-z]+(?: [a-z]+){1,5}) \1\b|\b(the|and|of|shall|to|may) \2\b/i.test(s);
  const fail = msg => { throw Error(msg); };
  function locate(source, old) {
    if (!old || !old.trim()) fail('원문 구절이 비어 있음');
    const key = norm(old), text = norm(source);
    const i = text.indexOf(key);
    if (!key || i < 0 || text.indexOf(key, i+1) >= 0) fail('원문 불일치 또는 동일 구절 여러 곳');
    // Keep original offsets, including non-breaking spaces and punctuation.
    const pos = [];
    let gap = false;
    for (let k=0; k<source.length; k++) {
      if (/[\u00ad\u200b]/.test(source[k])) continue;
      if (/\s/.test(source[k])) { if (pos.length && !gap) pos.push(k); gap=true; }
      else { gap=false; pos.push(k); }
    }
    return [pos[i], pos[i+key.length-1]+1];
  }
  function scopes(lines) {
    let article='', add=false, number='';
    return lines.map(t => {
      if (/\t\s*\d+\s*$/.test(t)) return '목차';
      if (/^\s*(?:ADDEND(?:A|UM)|SUPPLEMENTARY PROVISIONS)\b/i.test(t)) {add=true; number=''; article='';}
      if (add) {
        const reg=t.match(/^\s*\(Regulation No\.\s*(\d+)\s*\//i);
        if (reg) { number=reg[1]; article=''; }
        const h=t.match(/^\s*§\s*(\d+(?:-\d+)?)\s*\./);
        if (h) article=h[1];
        return '부칙/'+number+'/'+article;
      }
      const head=t.match(/^\s*§\s*(\d+(?:-\d+)?)\s*\./);
      if (head) article=head[1];
      else if (/^\s*(CHAPTER|SECTION|PART)\b/i.test(t)) article='';
      return article;
    });
  }
  function candidates(f, lines, scopes) {
    const ids = [...String(f.art).matchAll(/(?:제(\d+)조(?:의(\d+))?|§\s*(\d+(?:-\d+)?))/g)]
      .map(m=>m[3] || m[1]+(m[2]?'-'+m[2]:''));
    if (/^\d+(-\d+)?$/.test(f.art)) ids.push(f.art);
    const add = /^부칙/.test(f.art);
    const number = add && f.art.match(/제\s*(\d+)\s*호/)?.[1];
    return lines.flatMap((s,p)=>s.trim() && (add ? (number ? scopes[p].startsWith('부칙/'+number+'/') && (!ids.length || ids.includes(scopes[p].split('/')[2])) : scopes[p].startsWith('부칙/')) : ids.includes(scopes[p]) ||
      (/목차/.test(f.art) && scopes[p]==='목차') || (/제\d+장/.test(f.art) && /^CHAP/i.test(s))) ? [p] : []);
  }
  function automatic(f, final, lines, ids) {
    if ((/^부칙/.test(f.art) && !/^부칙.*제\s*\d+\s*호.*제\s*\d+\s*조/.test(f.art)) || /제\d+장|목차/.test(f.art) || (f.art.match(/제\d+조/g)||[]).length>1)
      fail('복수 조문·부칙·제목 위치 확인 필요');
    const split = t => String(t||'').split(/\s+\/\s+/).map(x=>x.trim().replace(/^…+|…+$/g,'').trim());
    const old=split(f.en), next=split(final || f.fix);
    const pairs = !final && [...String(f.fix).matchAll(/"([^"]+)"\s*→\s*"([^"]+)"/g)];
    const changes = pairs.length ? pairs.map(m=>[m[1],m[2]]) : old.map((s,i)=>[s,next[i]]);
    if (!pairs.length && old.length!==next.length) fail('복합 수정안 확인 필요');
    return changes.filter(([old,replacement])=>old!==replacement).map(([old, replacement])=>{
      if (unsafe(old) || unsafe(replacement)) fail('생략·지시문을 완전한 영문으로 입력해 주세요');
      const matches = ids.filter(p=>norm(lines[p]).includes(norm(old)));
      if (matches.length!==1) fail(matches.length?'원문 위치가 여러 곳임':'원문 위치 불일치');
      const p=matches[0];
      return {p,source:lines[p],old,new:replacement};
    });
  }
  // Preserve surrounding runs, fields, bookmarks, paragraph layout and hyperlinks.
  function rewrite(p, edits, review) {
    const num = edits.find(c=>c.number!=null);
    if (num) nodes(p,'numPr').forEach(n=>n.remove());
    const spans = edits.filter(c=>c.old).sort((a,b)=>b.start-a.start);
    for (const c of spans) {
      let pos=0;
      for (const n of visible(p)) {
        const s=value(n), from=pos; pos+=s.length;
        if (pos<=c.start || from>=c.stop) continue;
        if (!is(n,'t')) { n.remove(); continue; }
        const first=from<=c.start;
        n.textContent=s.slice(0,Math.max(0,c.start-from))+(first?c.new:'')+s.slice(Math.max(0,c.stop-from));
        n.setAttributeNS('http://www.w3.org/XML/1998/namespace','xml:space','preserve');
        if (review && first) {
          const r=n.parentElement;
          let rp=nodes(r,'rPr')[0];
          if (!rp) {rp=p.ownerDocument.createElementNS(W,'w:rPr'); r.prepend(rp);}
          nodes(rp,'color').forEach(t=>t.remove());
          const col=p.ownerDocument.createElementNS(W,'w:color');
          col.setAttributeNS(W,'w:val','0B6E3A');rp.append(col);
        }
      }
    }
    if (num?.number) {
      const first=visible(p)[0];
      first.textContent=num.number+first.textContent;
    }
  }
  function note(doc,p,s,pending) {
    const el=tag=>doc.createElementNS(W,'w:'+tag);
    const q=el('p'),r=el('r'),rp=el('rPr'),color=el('color'),t=el('t');
    color.setAttributeNS(W,'w:val',pending?'9B4100':'0B6E3A');
    rp.append(color);r.append(rp);t.textContent=s;r.append(t);q.append(r);
    p.after(q); return q;
  }
  function resolve(row, changes, lines, paras) {
    if (!changes.length) fail('수정할 위치가 없습니다');
    return changes.map(change=>{
      const c={...change};
      if (lines[c.p]!==c.source) {
        const found=lines.flatMap((s,p)=>s===c.source?[p]:[]);
        if (found.length!==1) fail('기준 문단 변경 또는 위치 중복');
        c.p=found[0];
      }
      if (!c.source || !paras[c.p]) fail('문단을 찾지 못함');
      if (c.remove && is(paras[c.p].parentNode,'tc') && nodes(paras[c.p].parentNode,'p').length===1)
        fail('표 셀의 마지막 문단은 삭제할 수 없습니다');
      if (c.manual) c.new=row.final;
      if (c.old) {
        if (unsafe(c.new) || c.old===c.new) fail('수정안 확인 필요');
        if (c.source.includes(c.old) && c.source.indexOf(c.old)===c.source.lastIndexOf(c.old)) {
          c.start=c.source.indexOf(c.old); c.stop=c.start+c.old.length;
        } else [c.start,c.stop]=locate(c.source,c.old);
        if (c.start===0 && c.stop===c.source.length && /\t\d+$/.test(c.source)) fail('목차 페이지 번호 보호');
      } else if (!c.remove && c.number==null && !c.check) fail('수정문 없음');
      if (c.number!=null && !nodes(paras[c.p],'numPr').length) fail('자동 번호가 변경됨');
      return c;
    });
  }
  const same = (a,b)=>a.old && a.start===b.start && a.stop===b.stop && a.new===b.new;
  const conflict = (a,b)=>a.remove || b.remove || (a.number!=null && b.number!=null) ||
    (a.old && b.old && !same(a,b) && a.start<b.stop && b.start<a.stop);
  function combine(s, edits) {
    for (const c of edits.filter(c=>c.old).sort((a,b)=>b.start-a.start))
      s=s.slice(0,c.start)+c.new+s.slice(c.stop);
    return (edits.find(c=>c.number)?.number||'')+s;
  }
  // The AOI source itself contains historical Word markup. Only the exported
  // clean copy should lose it. The subsequent paragraph comparison also checks
  // that accepting visible text did not change any non-edited paragraph.
  async function cleanAOI(doc,zip) {
    for (const tag of ['del','rPrChange','pPrChange','commentRangeStart','commentRangeEnd','commentReference'])
      for (const n of nodes(doc,tag)) n.remove();
    for (const ins of nodes(doc,'ins')) ins.replaceWith(...ins.childNodes);
    const discard=new Set(['comments.xml','commentsExtended.xml','commentsIds.xml','people.xml']);
    for (const name of discard) zip.remove('word/'+name);
    for (const file of ['word/_rels/document.xml.rels','[Content_Types].xml','word/settings.xml']) {
      if (!zip.file(file)) continue;
      const xml=new DOMParser().parseFromString(await zip.file(file).async('string'),'application/xml');
      if (xml.querySelector('parsererror')) fail('Word 부속 파일 검사 오류');
      for (const el of [...xml.documentElement.children]) {
        const target=el.getAttribute('Target')||el.getAttribute('PartName')||'';
        if (discard.has(target.split('/').at(-1)) || is(el,'trackRevisions')) el.remove();
      }
      zip.file(file,new XMLSerializer().serializeToString(xml));
    }
  }
  async function run(blob, findings, dec, catalog, overrides, review, no) {
    const zip=await JSZip.loadAsync(blob), path='word/document.xml';
    const doc=parse(await zip.file(path).async('string'));
    const paras=nodes(doc,'p'), lines=paras.map(read), scope=scopes(lines);
    const rows=[], byP=new Map();
    const st={applied:0,pending:0,other:0,open:0};
    for (const f of findings) {
      const d=dec[f.id];
      if (!d) {st.open++;continue;}
      if (d.status!=='accept') {st.other++;continue;}
      const final=String(d.final||'').trim(), spec=catalog[f.id], saved=overrides[f.id];
      const row={f,final,stamp:JSON.stringify([f.art,f.en,f.fix,final,d.at]),ids:candidates(f,lines,scope),saved};
      rows.push(row);
      try {
        let changes;
        if (saved) {
          if (saved.stamp!==row.stamp) fail('검토 결정 변경 · 직접 수정안 재확인 필요');
          if (saved.changes.some(c=>!c.old || !c.new || !c.source)) fail('직접 수정안 형식 오류');
          changes=saved.changes.map(({p,source,old,new:t})=>({p,source,old,new:t}));
        } else if (spec && (!final || spec.changes.some(c=>c.manual))) {
          if (spec.en!==f.en || spec.fix!==f.fix || spec.art!==f.art) fail('검토 기준 변경');
          changes=spec.changes;
        } else changes=automatic(f,final,lines,row.ids);
        row.ops=resolve(row,changes,lines,paras);
        if (spec) row.ids=[...new Set([...row.ids,...spec.changes.map(c=>c.p).filter(p=>lines[p]===spec.changes.find(c=>c.p===p).source)])];
        if (saved && row.ops.some(c=>!row.ids.includes(c.p))) fail('직접 수정 대상 조문 불일치');
        if (!row.ops.some(c=>c.old || c.remove || c.number!=null)) fail('실제 변경 없음');
        for (const c of row.ops) {
          const prev=byP.get(c.p)||[];
          for (const a of prev) if (conflict(a.c,c)) a.row.reason=row.reason='같은 원문에 수정 범위가 겹침';
          prev.push({c,row}); byP.set(c.p,prev);
        }
      } catch(e) {row.reason=e.message;}
    }
    function active(list) {
      const edits=[];
      for (const {row,c} of list) if (!row.reason && !edits.some(a=>same(a,c))) edits.push(c);
      return edits;
    }
    for (const [p,list] of byP) {
      const s=combine(lines[p],active(list));
      if (!duplicate(lines[p]) && duplicate(s)) for (const {row} of list) row.reason='수정 후 표현·문장 부호 중복';
    }
    const expected=lines.slice(), removed=new Set(), unnumbered=new Set();
    for (const [p,list] of byP) {
      const edits=active(list);
      if (!edits.length) continue;
      if (edits.some(c=>c.remove)) {removed.add(p);paras[p].remove();continue;}
      if (edits.some(c=>c.number!=null)) unnumbered.add(paras[p]);
      expected[p]=combine(lines[p],edits);
      rewrite(paras[p],edits,review);
      if (read(paras[p])!==expected[p]) fail('Word 원문 보존 검사 실패 · '+p);
    }
    const wanted=new Map(paras.map((p,i)=>[p,expected[i]]));
    const tails=new Map();
    for (const row of rows) {
      const {f,reason,ops}=row;
      st[reason?'pending':'applied']++;
      row.changes=reason?[]:[...new Set(ops.map(c=>c.p))].map(p=>({p,before:lines[p],after:removed.has(p)?'':expected[p]}));
      if (!review) continue;
      const target=ops?.map(c=>c.p).filter(p=>!removed.has(p) && scope[p]!=='목차').at(-1)
        ?? row.ids.at(-1) ?? paras.length-1;
      const anchor=paras[target].isConnected?paras[target]:nodes(doc,'p').at(-1);
      const msg=(reason?'[수정 대기] ':'[반영] ')+f.id+' · '+f.art+' · '+f.type+
        (reason?' — '+reason+' / '+(row.final||f.fix||''):'');
      const q=note(doc,tails.get(anchor)||anchor,msg,!!reason);
      tails.set(anchor,q);wanted.set(q,msg);
    }
    if (!review && no==='01') await cleanAOI(doc,zip);
    const shape = tree => nodes(tree,'tbl').map(t => Array.from(t.children).filter(n=>is(n,'tr')).map(r =>
      Array.from(r.children).filter(n=>is(n,'tc')).map(c => nodes(c,'p').length)));
    const layout=JSON.stringify(shape(doc));
    const order=nodes(doc,'p'), content=order.map(p=>wanted.get(p));
    if (order.length!==wanted.size-removed.size) fail('Word 문단 수 검증 실패');
    zip.file(path,new XMLSerializer().serializeToString(doc));
    const output=await zip.generateAsync({type:'blob',mimeType:blob.type,compression:'DEFLATE'});
    const check=await JSZip.loadAsync(output), savedDoc=parse(await check.file(path).async('string')), saved=nodes(savedDoc,'p');
    if (layout!==JSON.stringify(shape(savedDoc))) fail('저장 후 표 행·셀·문단 구조 불일치');
    if (saved.length!==content.length || saved.some((p,i)=>read(p)!==content[i] ||
      (unnumbered.has(order[i]) && nodes(p,'numPr').length))) fail('Word 저장 후 본문 검증에 실패했습니다');
    return {blob:output,st,rows,lines,expected,removed};
  }
  window.KRXWORD={run};
})();
