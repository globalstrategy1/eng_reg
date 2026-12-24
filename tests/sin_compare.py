"""Offline browser regression for 신·구조문대비표 recognition (부칙 조문, 표 안의 표, ----- 생략 복원).
python3 tests/sin_compare.py
Uses a synthetic .hwpx with invented text. To also check a real 대비표 file (not committed),
set SIN_FIXTURE=/path/to/file.hwp and SIN_EXPECT='{"id":"add-2342-4","old":"2026년 12월 31일","new":"2027년 6월 30일","locs":2}'."""
import io
import json
import os
import shutil
import zipfile
from xml.sax.saxutils import escape

from playwright.sync_api import sync_playwright
from word_export import router

HP = 'http://www.hancom.co.kr/hwpml/2011/paragraph'

def para(text):
    lines = text.split('\n')
    runs = '<hp:lineBreak/>'.join(f'<hp:t>{escape(t)}</hp:t>' for t in lines)
    return f'<hp:p><hp:run>{runs}</hp:run></hp:p>'

def table(rows):
    def cell(c):
        if isinstance(c, list):  # 칸 안: 문단들 + 안쪽 표
            body = ''.join(para(x) if isinstance(x, str) else f'<hp:p><hp:run>{table(x)}</hp:run></hp:p>' for x in c)
        else:
            body = para(c)
        return f'<hp:tc><hp:subList>{body}</hp:subList></hp:tc>'
    return '<hp:tbl>' + ''.join('<hp:tr>' + ''.join(cell(c) for c in r) + '</hp:tr>' for r in rows) + '</hp:tbl>'

def synthetic_hwpx():
    old_inner = [['적용기간', '금액'], ['2030년 1월 1일부터\n2030년 6월 30일까지', '10억원'], ['2030년 7월 1일부터\n2030년 12월 31일까지', '20억원']]
    new_inner = [['적용기간', '금액'], ['---------------\n---------------', '-----'], ['---------------\n2031년 3월 31일까지', '-----']]
    rows = [
        ['현      행', '개   정   안', '비고'],
        ['제7조(신청) ① 신청인은 서류를 10일 이내에 낸다.', '제7조(신청) ① ----------------- 15일 ---------.', ''],
        [['부칙 <제9001호, 2029. 5. 6.>', '제4조(경과조치) ① 제7조에도 불구하고 2030년 1월 1일부터 2030년 12월 31일까지 금액은 다음 표에 따른다.', old_inner],
         ['부칙 <제9001호, 2029. 5. 6.>', '제4조(경과조치) ① -------------------------------------2031년 3월 31일------------------------------.', new_inner],
         '적용기간 연장'],
        [' ②ㆍ③ (생  략)', ' ②ㆍ③ (현행과 같음)', ''],
    ]
    xml = f'<?xml version="1.0" encoding="UTF-8"?><hs:sec xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="{HP}">{para("신·구조문대비표")}<hp:p><hp:run>{table(rows)}</hp:run></hp:p></hs:sec>'
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w') as z:
        z.writestr('mimetype', 'application/hwp+zip')
        z.writestr('Contents/section0.xml', xml)
    return buf.getvalue()

def test_sin():
    errors = []
    with sync_playwright() as pw:
        b = pw.chromium.launch(executable_path=shutil.which('chromium'), args=['--no-sandbox'])
        p = b.new_page(viewport={'width': 1500, 'height': 1100}, locale='ko-KR')
        p.set_default_timeout(15000)
        p.route('**/*', router)
        p.on('pageerror', lambda e: errors.append(str(e)))
        p.add_init_script("localStorage.setItem('krxaws:name','offline')")
        p.goto('https://test.local/')
        p.wait_for_function('window.KRXSIN && window.KRXHWP')

        # 1) 분석기 단위 확인
        data = list(synthetic_hwpx())
        res = p.evaluate("""async d => { const r = await KRXHWP.read(new Uint8Array(d).buffer); return KRXSIN.parse(r.blocks); }""", data)
        ids = [a['id'] for a in res['arts']]
        assert ids == ['7', 'add-9001-4'], ids
        add = res['arts'][1]
        assert add['add']['no'] == '9001' and add['add']['date'] == '2029-05-06'
        assert add['kind'] == '적용기간 연장' and add['note'] == '적용기간 연장'
        pairs = [(c['old'], c['new'], c['table'], c['sure']) for c in add['changes']]
        assert pairs == [('2030년 12월 31일', '2031년 3월 31일', False, True), ('2030년 12월 31일까지', '2031년 3월 31일까지', True, True)], pairs
        assert '2030년 1월 1일부터 2031년 3월 31일까지 금액' in add['koNew']
        assert '2030년 7월 1일부터 2031년 3월 31일까지 | 20억원' in add['koNew'] and '| 10억원' in add['koNew']
        assert '-----' not in add['koNew'] and add['warn'] == []
        assert res['arts'][0]['frags'] == ['15일'] and res['arts'][0]['koNew'].startswith('제7조(신청) ① ---')  # 본문 조문 동작은 그대로
        assert res['stats'] == {'arts': 2, 'locs': 3, 'check': 0}, res['stats']
        assert [(c['old'], c['new']) for c in res['arts'][0]['changes']] == [('10일', '15일')]
        assert p.evaluate("KRXSIN.label('add-9001-4')") == '부칙 제9001호 제4조'
        assert p.evaluate("KRXSIN.label('13-2')") == '제13조의2'
        # 인식 실패 시 경고
        bad = p.evaluate("KRXSIN.parse([{type:'table',rows:[['현행','개정안'],['가나다라','가나다마']]}])")
        assert bad['arts'] == [] and any(w['lv'] == 'error' for w in bad['warnings'])

        # 2) 화면: 번역 검증 → 대비표 올리기 → 분석 결과 패널
        p.click('#tab-upd')
        p.click('[data-wf=verify]')
        p.set_input_files('#vf-sin', files=[{'name': '코스닥시장_상장규정_신구조문.hwpx', 'mimeType': 'application/octet-stream', 'buffer': synthetic_hwpx()}])
        p.wait_for_selector('.sinbox')
        box = p.inner_text('.sinbox')
        for s in ['신구조문대비표 분석 결과', '코스닥시장 상장규정', '부칙 제9001호 제4조제1항', '적용기간 연장', '🔴 현행　2030년 12월 31일', '🟢 개정　2031년 3월 31일', '변경 사항 3개 위치', '변경 조문 2건', '확인 필요 0건']:
            assert s in box, (s, box)
        assert p.eval_on_selector('#vf-reg', 'e => e.selectedOptions[0].textContent') == '코스닥시장 상장규정'
        p.click('[data-act=sin-cmp]')
        p.wait_for_selector('.sinbox .sin3')
        assert p.locator('.sinbox .sin3 mark.kchg').count() >= 2
        p.click('[data-act=sin-edit]')
        p.wait_for_selector('.sinedit textarea')
        ta = p.locator('.sinedit textarea').first
        ta.fill('제7조(신청) ① 신청인은 서류를 20일 이내에 낸다.')
        p.click('[data-act=sin-save]')
        p.wait_for_function("(document.querySelector('.sinbox') || {}).innerText?.includes('🟢 개정　20일')")
        box = p.inner_text('.sinbox')
        assert '🔴 현행　10일' in box and '제7조제1항' in box and '담당자 수정' in box, box

        # 3) 실제 대비표(선택)
        fx = os.environ.get('SIN_FIXTURE')
        if fx:
            exp = json.loads(os.environ.get('SIN_EXPECT', '{}'))
            res = p.evaluate("""async d => { const r = await KRXHWP.read(new Uint8Array(d).buffer); return KRXSIN.parse(r.blocks); }""", list(open(fx, 'rb').read()))
            a = next(x for x in res['arts'] if x['id'] == exp.get('id', x['id']))
            assert res['stats']['locs'] == exp.get('locs', res['stats']['locs']) and res['stats']['check'] == 0, res['stats']
            assert all(c['old'].startswith(exp['old']) and c['new'].startswith(exp['new']) for c in a['changes']), a['changes']
            print('real fixture ok:', a['id'], a['kind'], [(c['old'], c['new']) for c in a['changes']])
        b.close()
    assert not errors, errors
    print('sin_compare ok')

if __name__ == '__main__':
    test_sin()
