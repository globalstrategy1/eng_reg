"""Offline test: the monthly check finds addenda-only amendments (invented sample text; no AWS, no portal).
Run: python3 tests/detector_addenda.py"""
import io
import os
import sys
import zipfile

sys.argv = [sys.argv[0]]
HERE = os.path.dirname(os.path.abspath(__file__))
exec(open(os.path.join(HERE, 'detector_alerts.py'), encoding='utf-8').read().split('# 1) 첫 영업일')[0])

import krxparse  # noqa: E402

BODY = '<div><div class="Mjo"><strong>제1조(목적)</strong>이 규정은 시험용이다.</div></div>'
TABLE = ('<div style="text-indent:0"><TABLE><TR><TD>적용기간</TD><TD>금액</TD></TR>'
         '<TR><TD>2030년 1월 1일부터 {end}까지</TD><TD>20억원</TD></TR></TABLE></div>')
def add(no, date, arts):
    h = f'<p class="buchik_title"><a name="x">부칙 &lt;제{no}호, {date}&gt;</a></p>'
    return h + ''.join(f'<div id="jo"><a name="b"><strong>{t}</strong></a>{x}<br/></div><span style="color:blue">[신설 {date}]</span>' for t, x in arts)
def page(end, extra=''):
    return ('<html><body><p class="title">시험규정</p><div id="innerbody">' + BODY +
            add('9001', '2029. 5. 6.', [('제1조(시행일)', '이 규정은 2029년 6월 1일부터 시행한다.'),
                                        ('제4조(경과조치)', '① 다음 표에 따른 금액으로 적용한다. ' + TABLE.format(end=end))]) +
            '<p class="buchik_title"><a name="n">부칙</a></p>'
            '<div id="jo">이 규정은 2029년 8월 1일부터 시행한다.<br/></div>' + extra +
            '<p class="buchik_title">별표 및 서식</p><p class="byulText"><span>[별표 1] 수수료</span></p></div></body></html>')
OLD = page('2030년 12월 31일')
NEW = page('2031년 6월 30일', add('9002', '2031. 1. 2.', [('제1조(시행일)', '이 규정은 공포한 날부터 시행한다.')]))

# 1) 포털 원문 부칙 읽기
a = krxparse.parse_addenda(NEW)
assert [x['id'] for x in a] == ['add-9001-1', 'add-9001-4', 'add-d0-0', 'add-9002-1'] or \
       [x['id'] for x in a][:2] == ['add-9001-1', 'add-9001-4'], [x['id'] for x in a]
ids = [x['id'] for x in a]
assert ids[2].endswith('-0') and ids[3] == 'add-9002-1', ids
assert '| 2030년 1월 1일부터 2031년 6월 30일까지 | 20억원 |' in a[1]['ko'] and '[신설 2029. 5. 6.]' in a[1]['ko'], a[1]['ko']
assert krxparse.parse(NEW)['articles'][0]['id'] == '1'

# 2) 직전본과 비교
ch = {c['id']: c['change'] for c in krxparse.compare_addenda(krxparse.parse_addenda(OLD), a)}
assert ch == {'add-9001-4': 'modified', 'add-9002-1': 'new'}, ch

# 3) 월간 점검 전체 흐름: 본문 변경 없이 부칙만 바뀐 개정도 사례가 만들어진다
def docx(paras):
    b = io.BytesIO(); z = zipfile.ZipFile(b, 'w')
    W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
    z.writestr('word/document.xml', f'<w:document xmlns:w="{W}"><w:body>' + ''.join(f'<w:p><w:r><w:t>{p}</w:t></w:r></w:p>' for p in paras) + '</w:body></w:document>')
    z.close(); return b.getvalue()
TEMPLATE = docx(['§1. Purpose', 'For testing.', 'ADDENDA', '(Regulation No. 9001 / May 6, 2029)', '§1. Effective Date', 'This takes effect on June 1, 2029.',
                 '§4. Interim Measures', '(1) The amount in the table applies.'])
class S3:
    def get_object(self, Bucket, Key):
        assert Key == 'templates/11.docx', Key
        return {'Body': io.BytesIO(TEMPLATE)}
detector.S3 = S3()
detector.s3_json = lambda key: [{'no': '11', 'regKo': '시험규정', 'regEn': 'Test Regulation', 'koDate': '2029-05-06', 'bookid': '100'}]
detector.effective = lambda no: [{'id': '1', 'ko': '이 규정은 시험용이다.', 'kt': '목적'}]
class Portal(RealPortal):
    def __init__(self):
        self.tok = 't'
    def recent(self):
        return [{'title': '시험규정', 'bookid': '200', 'promuldt': '2031-01-02', 'startdt': '', 'revcd': '일부개정'}]
    def _post(self, path, data, hdr):
        return NEW if data.get('bookid') == '200' else OLD
detector.Portal = Portal
NOW[0] = real_dt.datetime(2031, 1, 20, 10, 0, tzinfo=detector.KST)
r = detector.handler({}, None)
assert r['created'] == ['u-11-200'], r
case = doc('updates/u-11-200')
assert case['counts'] == {'new': 1, 'modified': 1, 'deleted': 0, 'byul': 0, 'addenda': 2}, case['counts']
mod = doc('updates/u-11-200/articles/add-9001-4')
assert mod['change'] == 'modified' and '2030년 12월 31일' in mod['koOld'] and '2031년 6월 30일' in mod['koNew'], mod
assert mod['et'] == 'Interim Measures' and mod['enOld'] == '(1) The amount in the table applies.', (mod['et'], mod['enOld'])
assert mod['addenda'] == {'no': '9001', 'date': '2029-05-06', 'head': '부칙 <제9001호, 2029. 5. 6.>'}
new = doc('updates/u-11-200/articles/add-9002-1')
assert new['change'] == 'new' and new['koOld'] == '' and '공포한 날부터' in new['koNew']
assert detector.art_label('add-9001-4') == '부칙 제9001호 제4조'
print('detector_addenda ok: addenda-only amendment creates a case with 2 addenda changes')
