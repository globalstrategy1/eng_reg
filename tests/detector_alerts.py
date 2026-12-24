"""Offline test: monthly check failure / retry / recovery e-mails (no AWS, no portal access).
Run: python3 tests/detector_alerts.py"""
import datetime as real_dt
import json
import os
import sys
import types
import urllib.error

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'lambda', 'detector'))
os.environ.update(TABLE_NAME='t', BUCKET='b', ALERT_TOPIC='arn:aws:sns:ap-southeast-2:000000000000:test')

# ---- fakes for boto3 / anthropic / holidays ----
class CondFail(Exception):
    pass

class Table:
    def __init__(self):
        self.items = {}
        self.meta = types.SimpleNamespace(client=types.SimpleNamespace(exceptions=types.SimpleNamespace(ConditionalCheckFailedException=CondFail)))
    def put_item(self, Item, ConditionExpression=None):
        k = (Item['coll'], Item['id'])
        if ConditionExpression and k in self.items:
            raise CondFail()
        self.items[k] = Item
    def get_item(self, Key):
        it = self.items.get((Key['coll'], Key['id']))
        return {'Item': it} if it else {}

TABLE, SENT = Table(), []
class SNS:
    def publish(self, TopicArn, Subject, Message):
        SENT.append((Subject, Message)); return {'MessageId': str(len(SENT))}
boto3 = types.ModuleType('boto3')
boto3.resource = lambda name: types.SimpleNamespace(Table=lambda n: TABLE)
boto3.client = lambda name, **kw: SNS()
conds = types.ModuleType('boto3.dynamodb.conditions'); conds.Key = object
sys.modules.update({'boto3': boto3, 'boto3.dynamodb': types.ModuleType('boto3.dynamodb'), 'boto3.dynamodb.conditions': conds,
                    'anthropic': types.ModuleType('anthropic')})
bc = types.ModuleType('botocore.config'); bc.Config = lambda **kw: None
sys.modules.update({'botocore': types.ModuleType('botocore'), 'botocore.config': bc})
hol = types.ModuleType('holidays'); hol.country_holidays = lambda c, years=None: {real_dt.date(2027, 1, 1): 'New Year'}
sys.modules['holidays'] = hol

import detector  # noqa: E402

# ---- controllable clock / portal ----
NOW = [None]
class FakeDT(real_dt.datetime):
    @classmethod
    def now(cls, tz=None):
        return NOW[0].astimezone(tz) if tz else NOW[0]
fake = types.SimpleNamespace(**{k: getattr(real_dt, k) for k in ('date', 'time', 'timedelta', 'timezone')}, datetime=FakeDT)
detector.dt = fake
detector.time.sleep = lambda s: None
detector.s3_json = lambda key: []
detector.list_coll = lambda coll: {}
detector._param = lambda name: None

PORTAL_OK = [False]
class FakePortal:
    def __init__(self):
        if not PORTAL_OK[0]:
            raise urllib.error.HTTPError(detector.PORTAL + '/out/index.do', 403, 'Forbidden', {}, None)
    def recent(self):
        return [{'title': '파생상품시장 업무규정 시행세칙', 'bookid': '1', 'promuldt': '2026-12-15', 'startdt': '', 'revcd': '일부개정'}]
RealPortal = detector.Portal
detector.Portal = FakePortal

def at(day, hh=7, mm=30):
    NOW[0] = real_dt.datetime(2027, 1, day, hh, mm, tzinfo=detector.KST)

def run():
    return detector.handler({'trigger': 'schedule'}, None)

def doc(path):
    return detector.get_doc(path)

# 1) 첫 영업일(1/4 월요일. 1/1 공휴일, 1/2~3 주말) 포털 차단 → 2회 시도 후 실패 메일 1통
assert detector.first_business_day(2027, 1) == real_dt.date(2027, 1, 4)
at(4)
r = run()
assert r["failed"] and "403" in r["reason"], r
assert len(SENT) == 1 and '점검 실패' in SENT[0][0] and "'개정 없음'이 아니라" in SENT[0][1], SENT
assert doc('monthlyCheck/2026-12')['status'] == 'failed' and doc('monthlyCheck/2026-12')['attempts'] == 2
assert doc('meta/job')['failed'] and '점검 실패' in doc('meta/job')['note']

# 2) 같은 달 다시 실패해도 실패 메일은 다시 보내지 않음
at(4, 8, 0); run()
assert len(SENT) == 1, SENT

# 3) 다음 날 포털 복구 → 복구 메일 + 원래 개정 메일
PORTAL_OK[0] = True
at(5)
r = run()
assert not r.get('failed') and not r.get('skipped'), r
subjects = [s for s, _ in SENT]
assert any('점검 복구' in s and '1건' in s for s in subjects), subjects
assert any(s.startswith('[KRX] 2026-12 규정 변경 1건 (번역 대상 ') for s in subjects), subjects
# 포털 '점검 메일'에서 볼 수 있게 제목·본문이 남는다
box = {k: doc('meta/inbox/mails/2026-12-' + k) for k in ('fail', 'recovered', 'list')}
assert all(v and v['sent'] for v in box.values()), box
assert '점검 실패' in box['fail']['subject'] and "'개정 없음'이 아니라" in box['fail']['body']
assert '파생상품시장 업무규정 시행세칙' in box['list']['body'] and box['list']['subject'] in subjects
assert doc('monthlyCheck/2026-12')['status'] == 'ok'

# 4) 정상 처리된 달은 이후 날짜에 다시 돌지 않음
n = len(SENT); at(6)
assert run().get('skipped') and len(SENT) == n

# 5) 2월 첫 영업일 정상 → 실패/복구 메일 없음
NOW[0] = real_dt.datetime(2027, 2, 1, 7, 30, tzinfo=detector.KST)
detector.Portal.recent = lambda self: []
run()
assert len(SENT) == n and doc('monthlyCheck/2027-01')['status'] == 'ok'
nochg = doc('meta/inbox/mails/2027-01-list')
assert nochg and not nochg['sent'] and '변경 없음' in nochg['subject'] and '보내지 않았습니다' in nochg['note'], nochg
print('detector_alerts ok:', [s for s, _ in SENT])
if os.environ.get('SHOW'):
    for s, m in SENT: print('\n=== ' + s + '\n' + m)
