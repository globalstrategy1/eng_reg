"""Offline browser regression for the term comparison pane. Run python3 tests/term_compare.py."""
import shutil
from urllib.parse import urlsplit, parse_qs

from playwright.sync_api import sync_playwright
from word_export import SITE, router

def test_comparison():
    html = (SITE/'index.html').read_text()
    for source in ['aoi_termcmp.js', 'aoi_termcmp.css']:
        assert (SITE.parent/'tools'/source).read_text().strip() in html
    current, paid, errors = {}, [], []
    def offline(route):
        url = urlsplit(route.request.url)
        if url.path == '/api/coll' and parse_qs(url.query).get('path') == ['current/22/articles']:
            return route.fulfill(json=current)
        if url.path == '/api/ai':
            paid.append(route.request.post_data_json)
        return router(route)

    with sync_playwright() as pw:
        b = pw.chromium.launch(executable_path=shutil.which('chromium'), args=['--no-sandbox'])
        p = b.new_page(viewport={'width':1713,'height':1161},locale='ko-KR')
        p.set_default_timeout(10000)
        p.route('**/*',offline)
        p.on('pageerror',lambda e:errors.append(str(e)))
        p.on('dialog',lambda d:d.accept())
        p.add_init_script("localStorage.setItem('krxaws:name','offline')")
        p.goto('https://test.local/')
        p.wait_for_selector('#fin-reg')
        p.click('#tab-terms')
        p.select_option('#fcat','부적절')

        def select(term):
            p.click('[data-id=aoit-'+term+']')
            p.wait_for_selector('#tcmp .tcr')
        select('69735f3145')
        rows = p.locator('#tcmp .usage')
        assert rows.count() == 3 and '18곳' in p.inner_text('.tlegend')
        for i,(ref,kind,word) in enumerate([
            ('제2조 제1항 제34호 가목','tbad','public sale'),
            ('제85조의3 제3호','tok','secondary offering'),
            ('제5조 제3호','tbad','public sale')]):
            row = rows.nth(i)
            assert ref in row.inner_text()
            assert row.locator('mark.tk').first.inner_text() == '매출'
            mark = row.locator('mark.'+kind).first
            assert mark.inner_text() == word
            assert mark.evaluate('m=>m.getBoundingClientRect().bottom < innerHeight')
        toggle = rows.first.locator('button').first
        toggle.click()
        assert rows.first.locator('.tfull mark.tbad').all_text_contents().count('public sale') == 4
        toggle.click()
        assert not rows.first.locator('.tfull').is_visible()
        while p.is_visible('.tmore'):
            p.click('.tmore')
        assert rows.count() == 18
        assert rows.locator('p[lang=en] mark').count() >= 18
        assert rows.locator('.tmiss').count() == 0
        p.click('.tless')
        assert rows.count() == 3
        for term,phrase in [('969efe706b','accounts receivables'),('8ac65495f6','non-legal claims'),
                            ('3fd3606c3d','withdrawal of lawsuit'),('0503283a49','subsidiary')]:
            select(term)
            assert phrase in rows.first.locator('mark.tbad').all_text_contents()
        # Overlays replace the baseline. Exclude unrelated compounds and deleted articles.
        current.update({'2':{'ko':'모집 또는 매출', 'en':'An unfamiliar phrase. <img src=x>'},
                        '990':{'ko':'매출액 및 매출채권', 'en':'public sale'},
                        '991':{'ko':'매출', 'en':'public sale', 'del':True},
                        '992':{'ko':'매출', 'en':'Public sales; redistribution.'},
                        '993':{'ko':'매출', 'en':'SECONDARY   OFFERING'}})
        select('69735f3145')
        while p.is_visible('.tmore'):
            p.click('.tmore')
        assert rows.count() == 20 and not paid
        assert not p.locator('#tcmp img').count()
        assert rows.filter(has_text='제992조').locator('.tmiss').count() == 1
        assert rows.filter(has_text='제993조').locator('mark.tok').count() == 1
        missing = rows.filter(has_text='unfamiliar phrase')
        assert '대응 표현 미확인' in missing.inner_text()
        p.evaluate("""() => {
            window.quotes=['invented','unfamiliar phrase'];
            window.claude.use=async()=>({json:async()=>({quote:quotes.shift()})});
        }""")
        missing.locator('.tai').click()
        assert '후보가 없습니다' in missing.inner_text()
        missing.locator('.tai').click()
        assert missing.locator('.tanswer mark').inner_text() == 'unfamiliar phrase'
        p.set_viewport_size({'width':390,'height':844})
        p.emulate_media(color_scheme='dark')
        assert p.locator('.tch').is_hidden()
        assert rows.first.locator('.tcr').evaluate('r=>r.children[0].offsetTop < r.children[1].offsetTop')
        assert not errors and not paid, (errors,len(paid))
        b.close()
    print('Verified bilingual highlights, expansion, overlays, mobile and opt-in AI (offline).')

if __name__ == '__main__':
    test_comparison()
