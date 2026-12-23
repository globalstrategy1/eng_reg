"""Offline Chromium regression. python3 tests/word_export.py (Playwright, Chromium)."""
import io
import json
import os
import shutil
import zipfile
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from xml.etree import ElementTree as ET

from playwright.sync_api import sync_playwright

SITE = Path(__file__).resolve().parents[1] / 'site'
data = json.loads((SITE/'corrections-01.json').read_text())
dec = {f'aoi01-{i:03d}': {'status': 'hold'} for i in range(1,120)}
for key, spec in data.items():
    dec[key] = {'status': 'accept', 'final': ''}
dec['aoi01-013']['final'] = data['aoi01-013']['en'].replace('and Settlement ', '')
dec['aoi01-118']['final'] = data['aoi01-118']['fix'].replace('Economy and Finance','Finance and Economy')
if os.environ.get('WORD_DECISIONS'):
    dec = json.loads(Path(os.environ['WORD_DECISIONS']).read_text())
overrides = {}
errors = []
calls = []

def router(route):
    url = urlsplit(route.request.url)
    if url.hostname != 'test.local':
        return route.abort()
    if url.path.startswith('/api/'):
        key = parse_qs(url.query).get('path',[''])[0]
        if url.path == '/api/coll':
            return route.fulfill(json=dec if key == 'decisions' else overrides if key.endswith('/corrections') else {})
        if url.path == '/api/ai':
            calls.append(route.request.post_data_json)
            return route.fulfill(json={'id':'offline'})
        if key == 'jobs/offline' and route.request.method=='GET':
            return route.fulfill(json={'status':'done','text':'{"review":"offline response","changes":[]}'})
        if key.startswith('meta/word-01/corrections/'):
            item = key.split('/')[-1]
            if route.request.method == 'PUT':
                overrides[item] = route.request.post_data_json
                return route.fulfill(json={'ok':True})
            if item in overrides:
                return route.fulfill(json=overrides[item])
        if route.request.method=='DELETE':
            return route.fulfill(json={'ok':True})
        return route.fulfill(status=404,json={})
    path=SITE/(url.path.lstrip('/') or 'index.html')
    if not path.is_file():
        return route.fulfill(status=404,body='')
    return route.fulfill(path=path)

def paragraphs(path):
    with zipfile.ZipFile(io.BytesIO(path.read_bytes())) as doc:
        assert doc.testzip() is None
        body=ET.fromstring(doc.read('word/document.xml'))
        return [''.join(t.text or '' for t in p.findall('.//{*}t')) for p in body.findall('.//{*}p')]

def test_word():
    with sync_playwright() as pw:
        b=pw.chromium.launch(executable_path=shutil.which('chromium'),args=['--no-sandbox'])
        p=b.new_page()
        p.route('**/*',router)
        p.on('pageerror',lambda e: errors.append(str(e)))
        p.on('dialog',lambda d:d.accept())
        p.add_init_script("localStorage.setItem('krxaws:name','offline')")
        p.goto('https://test.local/')
        p.select_option('#fin-reg','01')
        def wait():
            p.wait_for_function("!document.querySelector('#fin-refresh').disabled",timeout=60000)
            msg=p.locator('#fin-stat').inner_text()
            print(msg[:135],flush=True)
            return msg
        assert 'Word 반영 확인 113건' in wait()
        docs=[]
        for mode in ['final','review']:
            p.select_option('#fin-mode',mode)
            with p.expect_download(timeout=60000) as dl:
                p.click('#fin-docx')
            docs.append(paragraphs(dl.value.path()))
            if mode=='final':
                with zipfile.ZipFile(dl.value.path()) as z:
                    assert not any('comment' in f for f in z.namelist())
                    assert b'trackRevisions' not in z.read('word/settings.xml')
                    xml=ET.fromstring(z.read('word/document.xml'))
                    assert not xml.findall('.//{*}ins') and not xml.findall('.//{*}del')
        final,review=docs
        assert final==[s for s in review if not s.startswith('[반영]')]
        assert len(review)-len(final)==113
        assert all(sum(s.startswith('[반영] '+key+' ') for s in review)==1 for key in data)
        txt='\n'.join(final)
        assert not any(s in txt for s in ['3013','BORAD','CHAPER','Market Oversight Committee','..','for market operation for','[수정 대기]','[반영]','Committee Resolutions of','However, shall be excluded','which must represent at least ¼'])
        assert all(s in txt for s in [dec['aoi01-013']['final'],dec['aoi01-118']['final'],'October 3, 2013','(6) The provisions of [§5]','(7) Any member','(8) If any member','9. Business related','10-2. Business related','11. Business related','16. Any other business','10. Other business incidental','February 21, 2018'])
        assert txt.count('10-2. [Deleted on September 5, 2024]')==1
        assert txt.count('Any member of the Clearing and Settlement Committee and any person')==1
        assert not calls
        dec['aoi01-016']['final']='Unmatched new text'
        p.click('#fin-refresh')
        assert '수정 대기 1건' in wait()
        p.locator('details[open] [data-word]').first.click()
        p.click('#wc-ai')
        p.wait_for_function("document.querySelector('#wc-answer').innerText.includes('offline response')")
        assert len(calls)==1
        p.click('#wc-close')
        dec['aoi01-016']['final']=''
        dec['aoi01-001']['final']='…'
        p.click('#fin-refresh')
        assert '수정 대기 1건' in wait()
        p.locator('details[open] [data-word]').first.click()
        p.locator('#wc-fields select').select_option('194')
        p.locator('#wc-fields textarea').first.fill('the Exchange’s acronym shall be the KRX.')
        p.locator('#wc-fields textarea').last.fill('the Exchange shall be abbreviated as "KRX."')
        p.click('#wc-save')
        p.wait_for_selector('#wc-save',state='detached',timeout=60000)
        assert 'Word 반영 확인 113건' in wait()
        assert overrides['aoi01-001']['changes'][0]['p']==194
        assert not errors,errors
        print('Verified exports, pending status, mocked Opus and isolated correction save.')
        print(p.evaluate("""async()=>{
          const blob=await KRXDOCX.build([{p:[{t:'§1. Title'}]},{p:[{t:'The Exchange’s   name.'}]}]);
          const f={id:'a',art:'제1조',en:"The Exchange's name.",fix:'Correct text.'};
          const decisions={a:{status:'accept'},b:{status:'accept'}};
          const trial=async fs=>(await KRXWORD.run(blob,fs,decisions,{}, {},true)).st;
          const single=await trial([f]), conflict=await trial([f,{...f,id:'b',fix:'Different text.'}]);
          if(single.applied!==1||conflict.pending!==2) throw Error(JSON.stringify({single,conflict}));
          return {single,conflict};
        }"""))
        dec['aoi11-339']={'status':'accept','final':''}
        p.select_option('#fin-reg','11')
        assert 'Word 반영 확인 1건' in wait()
        p.select_option('#fin-mode','final')
        with p.expect_download(timeout=60000) as dl:
            p.click('#fin-docx')
        saved=paragraphs(dl.value.path())
        original=paragraphs(SITE/'templates/11.docx')
        changes=[(before,after) for before,after in zip(original,saved) if before!=after]
        assert len(saved)==len(original) and changes==[
            ('Sales amount','Market capitalization'),
            ('From January 1, 2026 to June 31, 2026','From January 1, 2026 to June 30, 2026'),
            ('From July 1, 2027 to June 30, 2027','From July 1, 2026 to June 30, 2027')], changes[:5]
        b.close()

if __name__=='__main__':
    test_word()
