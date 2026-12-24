"""Word export finds an English addendum that has only a date heading, e.g. "ADDENDA / (June 18, 2014)".
Run from tests/: python3 word_addenda_date.py"""
import sys, shutil
sys.path.insert(0,'.')
from playwright.sync_api import sync_playwright
from word_export import router
with sync_playwright() as pw:
    b=pw.chromium.launch(executable_path=shutil.which('chromium'),args=['--no-sandbox']); p=b.new_page(); p.route('**/*',router); errs=[]
    p.on('pageerror',lambda e: errs.append(str(e)))
    p.add_init_script("localStorage.setItem('krxaws:name','offline')")
    p.goto('https://test.local/'); p.wait_for_function('window.KRXREGDOCX && window.KRXSIN')
    r=p.evaluate("""async () => {
      const buf = await (await fetch('templates/11.docx')).arrayBuffer();
      const old = ['This Regulation shall become effective on June 30, 2014.'], nw = ['This Regulation shall become effective on July 1, 2014.'];
      const out = {};
      for (const [name, it] of Object.entries({
        byDateId: {id:'add-d20140618-1', kind:'edit', oldLines:old, newLines:nw},
        byAddDate: {id:'add-9999-1', kind:'edit', oldLines:old, newLines:nw, addDate:'2014-06-18'},
        noMatch: {id:'add-9999-1', kind:'edit', oldLines:old, newLines:nw}})) {
        const {blob, stats} = await KRXREGDOCX.patch(buf.slice(0), [it], {review:false, amendDates:[]});
        const x = await (await JSZip.loadAsync(await blob.arrayBuffer())).file('word/document.xml').async('string');
        out[name] = {edited: stats.edited, missing: stats.missing, hasNew: x.includes('July 1, 2014.')};
      }
      return out; }""")
    b.close()
    assert not errs, errs
    assert r["byDateId"] == {"edited": 1, "missing": [], "hasNew": True}, r
    assert r["byAddDate"] == {"edited": 1, "missing": [], "hasNew": True}, r
    assert r["noMatch"]["edited"] == 0 and r["noMatch"]["missing"] == ["add-9999-1"], r
    print("word_addenda_date ok")
