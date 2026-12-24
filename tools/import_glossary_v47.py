"""Import the two v47 review workbooks. Run from repository root with both XLSX paths."""
import hashlib
import html
import json
from pathlib import Path
import re
import sys

import openpyxl

site = Path('site')
target = site / 'aoi_glossary.json'
prior = {g['ko']: g for g in json.loads(target.read_text())}
workbook, conflicts = [openpyxl.load_workbook(path, read_only=True, data_only=True) for path in sys.argv[1:]]
review_links = {}
escape = lambda value: html.escape(str(value or ''))
sections = []
for sheet_index, sheet in enumerate(conflicts):
    header, *rows = list(sheet.values)
    assert header in [
        ('번호','순위','국문 용어','규정별 제안(규정 번호)','용어집_v47 표준 영문','판단에 필요한 점','추천'),
        ('번호','국문 용어','부칙 검수 제안(규정 번호)','용어집 상태','확인할 점'),
        ('국문 용어','공통 제안','확인 결과'), ('용어 파일의 국문 표기','합친 행')]
    col = header.index('국문 용어') if '국문 용어' in header else header.index('합친 행')
    parts = [f'<section><h2>{escape(sheet.title)} ({len(rows)})</h2><div><table><thead><tr>',
             ''.join(f'<th>{escape(h)}</th>' for h in header), '</tr></thead><tbody>']
    for n, row in enumerate(rows, 1):
        anchor = f'group-{sheet_index+1}-row-{n}'
        review_links.setdefault(row[col], []).append({'anchor':anchor,'label':sheet.title})
        parts.append(f'<tr id="{anchor}">'+''.join(f'<td>{escape(v)}</td>' for v in row)+'</tr>')
    sections.append(''.join(parts)+'</tbody></table></div></section>')
page = """<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>용어·부칙 대조 목록</title>
<style>body{font:16px/1.55 system-ui;margin:2rem;color:#172342}a{color:#184e92}section div{overflow:auto}table{border-collapse:collapse;min-width:650px}td,th{padding:.65rem;border:1px solid #cdd6e2;text-align:left;vertical-align:top;white-space:pre-line}th{background:#eff3f9}tr:target{background:#fff0bf}</style>
<a href="index.html">영문규정포털 홈</a><h1>용어·부칙 대조 목록</h1><p>용어집 v47 검토 자료입니다. 용어 확정은 포털의 ‘용어 검토’에서 진행합니다.</p>"""
(site/'term-conflicts.html').write_text(page+''.join(sections)+'</html>')

header,*rows=list(workbook.active.values)
assert header == ('국문 용어','표준 영문','정리 대상 표현','판정','처음 나온 규정','사용 규정','상태','근거·비고')
terms=[]
for ko,rec,raw,pri,first,regs,state,note in rows:
    key = prior.get(ko,{}).get('id') or 'aoit-'+hashlib.md5(ko.encode()).hexdigest()[:10]
    # Bracketed addendum notes include locations/explanations; keep them visible as source text.
    plain = (raw or '').split('[')[0].strip(' /')
    variants = [dict(v=v.strip(),avoid=True) for v in plain.split(';') if v.strip() and v.strip()!=rec]
    terms.append(dict(id=key,ko=ko,rec=rec,pri=pri,regs=regs,why=note or '',vars=variants,
                      first=first,state=state,sourceVariants=raw or '',references=review_links.get(ko,[])))
assert len(terms)==len({g['id'] for g in terms})==len({g['ko'] for g in terms})
assert prior.keys() <= {g['ko'] for g in terms}
target.write_text(json.dumps(terms,ensure_ascii=False,separators=(',',':')))
