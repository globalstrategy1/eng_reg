"""부칙 검토 탭 오프라인 시험. 저장소 루트에서: python3 tests/addenda_review.py (Playwright, Chromium)
site/addenda/11.json(상장규정)으로 탭을 열고, 부칙 제2342호의 짝 후보·날짜 참고 표시·판단 저장을 확인한다."""
import json
import shutil
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import sync_playwright

SITE = Path(__file__).resolve().parents[1] / 'site'
if not (SITE / "addenda" / "11.json").exists():
    print("addenda_review skipped: site/addenda 데이터 없음 (tools/addenda_build.py 로 만든 뒤 실행)"); raise SystemExit(0)
saved = {}


def router(route):
    url = urlsplit(route.request.url)
    if url.hostname != 'test.local':
        return route.abort()
    if url.path.startswith('/api/'):
        key = parse_qs(url.query).get('path', [''])[0]
        if url.path == '/api/coll':
            pre = key + '/'
            return route.fulfill(json={k[len(pre):]: v for k, v in saved.items() if k.startswith(pre) and '/' not in k[len(pre):]})
        if route.request.method == 'PUT':
            saved[key] = route.request.post_data_json
            return route.fulfill(json={'ok': True})
        return route.fulfill(json=saved.get(key, {}) if key in saved else {}, status=200 if key in saved else 404)
    path = SITE / (url.path.lstrip('/') or 'index.html')
    return route.fulfill(path=path) if path.is_file() else route.fulfill(status=404, body='')


with sync_playwright() as pw:
    b = pw.chromium.launch(executable_path=shutil.which('chromium'), args=['--no-sandbox'])
    p = b.new_page(viewport={'width': 1400, 'height': 1000})
    p.route('**/*', router)
    errs = []
    p.on('pageerror', lambda e: errs.append(str(e)))
    p.add_init_script("localStorage.setItem('krxaws:name','offline')")
    p.goto('https://test.local/')
    p.click('#tab-add')
    p.wait_for_selector('[data-addreg="11"]')
    p.click('[data-addreg="11"]')
    p.wait_for_selector('[data-addopen="2342"]')
    summary = p.inner_text('[data-addopen="2342"]')
    assert 'Regulation No. 2342' in summary and '확인 필요' in summary, summary
    assert '날짜 다름' in summary, summary  # 11번 영문 부칙 2342 §4의 2027/2026 오기를 참고로 표시
    p.click('[data-addopen="2342"]')
    card = p.inner_text('.adcard.open')
    assert '후보: 번호 일치' in card and '2026년 7월 1일' in card, card
    p.click('.adcard.open [data-adst="fix"]')
    p.fill('[data-admemo="2342"]', '§4 표 2027→2026 오기')
    p.keyboard.press('Tab')
    p.wait_for_timeout(500)
    rec = saved.get('addenda/11/pairs/2342')
    assert rec and rec['status'] == 'fix' and rec['memo'] == '§4 표 2027→2026 오기' and isinstance(rec['en'], int), rec
    assert '영문 수정 필요' in p.inner_text('[data-addopen="2342"]')
    # 날짜로만 짝지어지는 부칙 (영문 머리글에 번호 없음)
    d = json.loads((SITE / 'addenda' / '11.json').read_text())
    dated = next(k for k, v in d['cand'].items() if v and v[0]['why'] == '날짜 일치')
    assert '날짜 일치' in p.evaluate(f"""() => {{ document.querySelector('[data-addopen="{dated}"]').click(); return document.querySelector('.adcard.open').innerText; }}""")
    # 다른 영문 고르기 → 담당자가 고른 짝으로 저장
    p.select_option(f'[data-adden="{dated}"]', '')
    p.wait_for_timeout(300)
    assert saved[f'addenda/11/pairs/{dated}']['en'] is None
    import os
    if os.environ.get('SHOT'): p.screenshot(path=os.environ['SHOT'])
    b.close()
    assert not errs, errs
print('addenda_review ok')
