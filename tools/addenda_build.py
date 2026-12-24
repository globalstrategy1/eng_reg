"""부칙 검토 탭용 데이터 만들기.

  python3 tools/addenda_build.py <krx_portal_YYYYMMDD.json.gz> site

입력: 담당자 PC 브라우저로 수집한 법무포털 현행본(법무포털_수집_스크립트.js 결과)과 site/templates/NN.docx(영문 기준본)
출력: site/addenda/NN.json (규정별), site/addenda/index.json
  ko: 국문 부칙 [{key, no, date, head, arts:[{n, title, text}]}]
  en: 영문 ADDENDA [{i, no, date, head, arts:[{n, title, text}]}]
  cand: {국문 key: [{i, why}]}  — 번호가 같으면 '번호 일치', 번호로 못 찾으면 날짜가 같은 것 '날짜 일치'.
        후보일 뿐이며 짝 확정은 담당자가 화면에서 한다.
"""
import datetime as dt
import gzip
import json
import os
import re
import sys
import xml.etree.ElementTree as ET
import zipfile

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'lambda', 'detector'))
import krxparse  # noqa: E402

W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
MON = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
HEAD_RE = re.compile(r'^(ADDENDA|ADDENDUM|SUPPLEMENTARY PROVISIONS)\b', re.I)


def en_head(t):
    no = (re.search(r'No\.\s*(\d+)', t, re.I) or [None, ''])[1]
    d = re.search(r'(' + '|'.join(MON) + r')\s*(\d{1,2})\s*,\s*(\d{4})', t, re.I)
    return no, (f'{d[3]}-{MON.index(d[1].lower()) + 1:02d}-{int(d[2]):02d}' if d else '')


def en_addenda(path):
    body = ET.fromstring(zipfile.ZipFile(path).read('word/document.xml')).find(W + 'body')
    ptext = lambda p: ''.join(t.text or '' for t in p.iter(W + 't')).strip()
    items = []
    for el in body:
        if el.tag == W + 'p':
            items.append(ptext(el))
        elif el.tag == W + 'tbl':
            items.extend('| ' + ' | '.join(' '.join(ptext(p) for p in tc.iter(W + 'p')) for tc in tr.findall(W + 'tc')) + ' |'
                         for tr in el.findall(W + 'tr'))
    out, cur, expect = [], None, False
    for t in items:
        if not t:
            continue
        if HEAD_RE.match(t) and len(t) < 200:
            no, date = en_head(t)
            cur = {'i': len(out), 'no': no, 'date': date, 'head': t, 'arts': []}
            out.append(cur); expect = not (no or date)
            continue
        if cur is None:
            continue
        if expect:
            expect = False
            if (re.match(r'^\(.*\)$', t) or re.match(r'^Regulation No\.', t, re.I)) and len(t) < 200:
                cur['no'], cur['date'] = en_head(t); cur['head'] += ' ' + t
                continue
        m = re.match(r'^§\s*(\d+)(?:-(\d+))?\.?\s*(.*)$', t)
        if m and len(t) < 220:
            cur['arts'].append({'n': m[1] + ('-' + m[2] if m[2] else ''), 'title': m[3].strip(), 'text': ''})
            continue
        if not cur['arts']:
            cur['arts'].append({'n': '0', 'title': '', 'text': ''})
        a = cur['arts'][-1]
        a['text'] = (a['text'] + '\n' + t).strip()
    return out


def ko_addenda(html):
    groups = []
    for a in krxparse.parse_addenda(html):
        key = a['id'].split('-')[1]
        if not groups or groups[-1]['key'] != key:
            groups.append({'key': key, 'no': a['add']['no'], 'date': a['add']['date'], 'head': a['add']['head'], 'arts': []})
        groups[-1]['arts'].append({'n': a['id'].split('-', 2)[2], 'title': a['title'], 'text': a['ko']})
    return groups


def candidates(ko, en):
    cand = {}
    for g in ko:
        c = [{'i': e['i'], 'why': '번호 일치'} for e in en if g['no'] and e['no'] == g['no']]
        if len(c) > 1 and g['date']:
            c = [x for x in c if en[x['i']]['date'] == g['date']] or c
        if not c:
            c = [{'i': e['i'], 'why': '날짜 일치'} for e in en if g['date'] and e['date'] == g['date'] and not (e['no'] and g['no'])]
        cand[g['key']] = c
    return cand


def main(src, site):
    data = json.loads(gzip.decompress(open(src, 'rb').read()))
    collected = re.search(r'(\d{8})', os.path.basename(src))
    collected = dt.datetime.strptime(collected[1], '%Y%m%d').date().isoformat() if collected else ''
    os.makedirs(os.path.join(site, 'addenda'), exist_ok=True)
    index = []
    for doc in sorted(data['docs'], key=lambda d: d['no']):
        tp = os.path.join(site, 'templates', doc['no'] + '.docx')
        ko = ko_addenda(doc['html'])
        en = en_addenda(tp) if os.path.exists(tp) else []
        cand = candidates(ko, en)
        out = {'no': doc['no'], 'regKo': doc['regKo'], 'collected': collected, 'bookid': doc.get('bookid', ''),
               'promuldt': doc.get('promuldt', ''), 'hasEnglish': os.path.exists(tp), 'ko': ko, 'en': en, 'cand': cand}
        with open(os.path.join(site, 'addenda', doc['no'] + '.json'), 'w', encoding='utf-8') as f:
            json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
        index.append({'no': doc['no'], 'regKo': doc['regKo'], 'ko': len(ko), 'en': len(en), 'hasEnglish': out['hasEnglish'],
                      'withCand': sum(1 for v in cand.values() if v)})
        print(doc['no'], doc['regKo'], 'ko', len(ko), 'en', len(en), 'cand', index[-1]['withCand'])
    with open(os.path.join(site, 'addenda', 'index.json'), 'w', encoding='utf-8') as f:
        json.dump({'collected': collected, 'regs': index}, f, ensure_ascii=False, separators=(',', ':'))


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
