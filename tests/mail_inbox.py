"""'점검 메일' 화면 오프라인 시험. 저장소 루트에서: python3 tests/mail_inbox.py (Playwright, Chromium)"""
import os
import shutil
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import sync_playwright

SITE = Path(__file__).resolve().parents[1] / 'site'
MAILS = {
    '2026-12-fail': {'kind': 'fail', 'period': '2026-12', 'subject': '[KRX] 2026-12 규정 점검 실패 - 수동 확인 필요', 'sent': True, 'note': '',
                     'body': "원인: 법무포털이 접속을 거부했습니다(HTTP 403)\n이 메일은 '개정 없음'이 아니라 '확인하지 못함'이라는 뜻입니다.", 'at': '2027-01-03T22:31:00+00:00'},
    '2026-12-list': {'kind': 'list', 'period': '2026-12', 'subject': '[KRX] 2026-12 규정 변경 2건 (번역 대상 1건)', 'sent': True, 'note': '',
                     'body': '2026-12-15  일부개정  [대상] 유가증권시장 상장규정\n2026-12-20  일부개정  회원관리규정\n\nhttps://rule.krx.co.kr/out/regulation/regulationMain.do', 'at': '2027-01-04T22:32:00+00:00'},
    '2026-11-list': {'kind': 'list', 'period': '2026-11', 'subject': '[KRX] 2026-11 규정 변경 없음', 'sent': False, 'note': '개정이 없어 메일은 보내지 않았습니다',
                     'body': '지난달 법무포털에 공포된 제·개정 규정이 없습니다.', 'at': '2026-11-30T22:31:00+00:00'},
}


def router(route):
    url = urlsplit(route.request.url)
    if url.hostname != 'test.local':
        return route.abort()
    if url.path.startswith('/api/'):
        key = parse_qs(url.query).get('path', [''])[0]
        if url.path == '/api/coll':
            return route.fulfill(json=MAILS if key == 'meta/inbox/mails' else {})
        return route.fulfill(status=404, json={})
    path = SITE / (url.path.lstrip('/') or 'index.html')
    return route.fulfill(path=path) if path.is_file() else route.fulfill(status=404, body='')


with sync_playwright() as pw:
    b = pw.chromium.launch(executable_path=shutil.which('chromium'), args=['--no-sandbox'])
    p = b.new_page(viewport={'width': 1300, 'height': 900})
    p.route('**/*', router)
    errs = []
    p.on('pageerror', lambda e: errs.append(str(e)))
    p.add_init_script("localStorage.setItem('krxaws:name','offline')")
    p.goto('https://test.local/')
    p.click('#tab-upd')
    p.click('[data-wf=mail]')
    p.wait_for_selector('.mailc')
    cards = p.locator('.mailc summary').all_inner_texts()
    assert len(cards) == 3 and '규정 변경 2건' in cards[0] and '점검 실패' in cards[1] and '메일 보내지 않음' in cards[2], cards
    first = p.inner_text('.mailc[open]')
    assert '[대상] 유가증권시장 상장규정' in first and p.locator('.mailc[open] a[href^="https://rule.krx.co.kr"]').count() == 1, first
    if os.environ.get('SHOT'):
        p.screenshot(path=os.environ['SHOT'])
    b.close()
    assert not errs, errs
print('mail_inbox ok')
