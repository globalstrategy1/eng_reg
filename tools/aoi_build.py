"""전수조사 지적사항·용어 엑셀 -> aoi_findings.json / aoi_glossary.json (화면 표시용).
지적사항 시트(헤더: 규정명|조문|국문 원문|현행 영문|유형|수정안|근거|중요도)와
용어 시트(헤더: 국문 용어|표준 영문|정리 대상 표현|판정|처음 나온 규정|사용 규정|상태|근거·비고)를 헤더로 구분.
용어는 먼저 나온 파일이 우선(같은 국문 용어는 첫 항목만). 누적 용어집(v03 등)을 앞에 두면 됨.
usage: aoi_build.py <out_dir> <xlsx> [<xlsx> ...]"""
import json, re, sys, os, hashlib, openpyxl
OUT, files = sys.argv[1], sys.argv[2:]
# 규정 번호·영문명: 사이트의 findings.json(전체 45개 규정)에서. 지적사항 파일명이 '지적사항_NN_…'이면 그 번호를 씀
_REGEN = {}
try:
    for _f in json.load(open(os.path.join(OUT, 'findings.json'), encoding='utf-8')): _REGEN[_f['no']] = _f['regEn']
except Exception: pass
REG = {'정관': ('01', 'Articles of Incorporation'), '회원관리규정': ('02', 'Membership Regulation'),
       '회원관리규정 시행세칙': ('03', 'Enforcement Rules of Membership Regulation'),
       '회원시스템 접속 등에 관한 지침': ('05', 'Guideline on Connection to Member System'),
       '유가증권시장 업무규정 시행세칙': ('07', 'Enforcement Rules of KOSPI Market Business Regulation')}
CODE = {'오역': 'A1', '누락': 'B1', '용어불일치': 'C1', '상호참조': 'D1', '문법·표현': 'E1', '개정미반영': 'F1'}
CAT = {'오역': '의미가 달라진 번역', '누락': '국문 내용 빠짐', '용어불일치': '같은 용어, 다른 영문', '상호참조': '조문 인용·번호 오류', '문법·표현': '문법·표현·오타', '개정미반영': '개정 이력 미반영'}
GRP = {'A': 'A. 오역', 'B': 'B. 누락', 'C': 'C. 용어 불일치', 'D': 'D. 상호참조', 'E': 'E. 문법·표현', 'F': 'F. 개정 미반영'}
def key(s):
    if s.startswith('부칙'): return (900,) + key(s[s.find(')') + 1:] if ')' in s else s[2:])
    m = re.search(r'제(\d+)조(?:의(\d+))?(?:제(\d+)항)?(?:제(\d+)호(?:의(\d+))?)?', s)
    return tuple(int(x or 0) for x in m.groups()) if m else ((-1,) if re.search('연혁|표지|제목$', s) and '장' not in s else (999,))
finds, terms = [], []
for f in files:
    for ws in openpyxl.load_workbook(f, data_only=True).worksheets:
        rows = [r for r in ([('' if c is None else str(c)).strip() for c in r][:8] for r in ws.iter_rows(values_only=True)) if any(r)]
        if not rows: continue
        _m = re.search(r'지적사항_(\d\d)_', os.path.basename(f))
        if rows[0][0] == '규정명': finds += [r + [_m.group(1) if _m else ''] for r in rows[1:]]
        elif rows[0][0] == '국문 용어': terms += rows[1:]
def regno(r): return r[8] or REG.get(r[0], ('99',))[0]
finds = sorted(enumerate(finds), key=lambda t: (regno(t[1]), key(t[1][1]), t[0]))
F, cnt = [], {}
for _, r in finds:
    reg, art, ko, en, typ, fix, why, sev = r[:8]
    no = regno(r); regEn = _REGEN.get(no) or REG.get(reg, (no, reg))[1]; cnt[no] = cnt.get(no, 0) + 1; c = CODE[typ]
    F.append({'id': f'aoi{no}-{cnt[no]:03d}', 'code': c, 'cat': CAT[typ], 'grp': GRP[c[0]], 'type': typ, 'sev': sev,
              'chk': '확인 필요' in why or '확인 필요' in fix, 'reg': reg, 'regEn': regEn, 'no': no,
              'art': art, 'para': '', 'desc': why, 'ko': ko, 'en': en, 'fix': fix})
G, seen = [], set()
for r in terms:
    ko, rec, vs, verdict, first, used, state, note = r
    if ko in seen: continue
    seen.add(ko)
    base = lambda v: v.split(' (')[0].split('(')[0].strip()
    vars_ = [{'v': v.strip(), 'avoid': True} for v in re.split(r';\s*', vs) if v.strip() and base(v) not in rec]
    G.append({'id': 'aoit-' + hashlib.md5(ko.encode('utf-8')).hexdigest()[:10], 'pri': verdict, 'ko': ko, 'rec': rec, 'regs': used,
              'why': note + (f' (사용 규정: {used})' if used else ''), 'vars': vars_})
json.dump(F, open(OUT + '/aoi_findings.json', 'w', encoding='utf-8'), ensure_ascii=False)
json.dump(G, open(OUT + '/aoi_glossary.json', 'w', encoding='utf-8'), ensure_ascii=False)
print(len(F), 'findings', {k: v for k, v in cnt.items()}, len(G), 'terms')
