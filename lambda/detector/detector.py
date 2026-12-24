"""KRX regulation update detector.
Monthly: read the KRX legal portal 'recent amendments' list, compare the amended text of tracked
regulations with the effective text (baseline in S3 + completed updates in DynamoDB), create
update cases for changed articles, and summarise each case with Claude Opus (Anthropic API key in SSM)."""
import datetime as dt
import http.cookiejar
import io
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zipfile

import anthropic
import boto3
from boto3.dynamodb.conditions import Key
import holidays

import krxparse

DDB = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
S3 = boto3.client("s3")
SSM = boto3.client("ssm")
BUCKET = os.environ["BUCKET"]
CLAUDE_PARAM = os.environ.get("CLAUDE_PARAM", "/krx/anthropic-api-key")
CLAUDE_MODEL = os.environ.get("CLAUDE_MODEL", "claude-opus-5-5")
PORTAL = "https://rule.krx.co.kr"
UA = {"User-Agent": "Mozilla/5.0 (compatible; KRX-translation-review/1.0)"}
KST = dt.timezone(dt.timedelta(hours=9))
norm = lambda s: re.sub(r"\s+", "", s or "")


# ---------- document store (same layout as the page: coll = parent path, id = last segment) ----------
def split(path):
    p = path.split("/")
    return "/".join(p[:-1]), p[-1]


def get_doc(path):
    c, i = split(path)
    it = DDB.get_item(Key={"coll": c, "id": i}).get("Item")
    return json.loads(it["data"]) if it else None


def put_doc(path, data):
    c, i = split(path)
    DDB.put_item(Item={"coll": c, "id": i, "data": json.dumps(data, ensure_ascii=False)})


def list_coll(coll):
    out, kw = {}, {"KeyConditionExpression": Key("coll").eq(coll)}
    while True:
        r = DDB.query(**kw)
        for it in r.get("Items", []):
            out[it["id"]] = json.loads(it["data"])
        if "LastEvaluatedKey" not in r:
            return out
        kw["ExclusiveStartKey"] = r["LastEvaluatedKey"]


def s3_json(key):
    return json.loads(S3.get_object(Bucket=BUCKET, Key=key)["Body"].read())


# ---------- portal ----------
class Portal:
    def __init__(self):
        self.op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        html = self._open(urllib.request.Request(PORTAL + "/out/index.do", headers=UA))
        m = re.search(r'<meta[^>]*name="_csrf"[^>]*content="([^"]+)"', html)
        if not m:
            raise RuntimeError("csrf token not found")
        self.tok = m.group(1)

    def _open(self, req):
        last = None
        for attempt in range(3):
            try:
                return self.op.open(req, timeout=60).read().decode("utf-8", "replace")
            except (urllib.error.URLError, TimeoutError) as e:
                last = e
                time.sleep(2 + attempt * 3)
        raise last

    def _post(self, path, data, hdr):
        req = urllib.request.Request(PORTAL + path, data=urllib.parse.urlencode(data).encode(), headers={**UA, **hdr})
        time.sleep(0.7)
        return self._open(req)

    def recent(self):
        hd = {"X-CSRF-Token": self.tok, "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
              "X-Requested-With": "XMLHttpRequest", "Referer": PORTAL + "/out/index.do"}
        rows, start, total = [], 0, 1
        while start < total:
            body = dict(start=str(start), limit="100", mtype="recent", Menucd="BYLAW", stit="규정", gbnid="0", webgbn="OUT",
                        gbn2="out", pagesize="100", Menuid="", Schtxt="", stitle="Y", scontent="N", csrf="X-CSRF-TOKEN")
            j = json.loads(self._post("/web/regulation/regulationListData.do", body, hd))
            total = int(j.get("total") or 0)
            rows += j.get("result") or []
            start += 100
        d = lambda s: (lambda m: f"{m[1]}-{int(m[2]):02d}-{int(m[3]):02d}" if m else "")(re.search(r"(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})", str(s or "")))
        return [{"title": x.get("TITLE", ""), "bookid": str(x.get("BOOKID", "")), "promuldt": d(x.get("PROMULDT")),
                 "startdt": d(x.get("STARTDT")), "revcd": x.get("REVCD", "")} for x in rows]

    def view(self, bookid):
        html = self._post("/out/regulation/regulationViewPop.do", dict(bookid=bookid, noformyn="N", _csrf=self.tok),
                          {"Content-Type": "application/x-www-form-urlencoded"})
        res = krxparse.parse(html)
        res["byul"] = krxparse.parse_byul(html)
        res["addenda"] = krxparse.parse_addenda(html)
        return res


# ---------- compare (same rules as workflow.js compare()) ----------
def sid(x):
    if str(x).startswith("add-"):
        return (float("inf"), *map(int, x[4:].split("-")))
    p = [int(v) for v in str(x).split("-")]
    return (p[0], p[1] if len(p) > 1 else 0)


def effective(no):
    b = s3_json(f"baseline/{no}.json")
    m = {a["id"]: dict(a) for a in b["articles"]}
    for aid, v in list_coll(f"current/{no}/articles").items():
        base = m.get(aid, {"id": aid})
        m[aid] = {**base, "id": aid, "kt": v.get("kt", base.get("kt")), "ko": v.get("ko") or "", "en": v.get("en") or "",
                  "et": v.get("et", base.get("et")), "del": bool(v.get("del"))}
    return sorted(m.values(), key=lambda a: sid(a["id"]))


def compare(old, new):
    om = {a["id"]: a for a in old if a.get("ko")}
    ch = []
    for a in new:
        o = om.get(a["id"])
        if not o or o.get("del"):
            if not a["deleted"]:
                ch.append({"id": a["id"], "change": "new", "kt": a["title"], "koOld": o["ko"] if o else "", "koNew": a["ko"],
                           "enOld": (o or {}).get("en", "") or "", "et": (o or {}).get("et", "") or ""})
        elif a["deleted"] and not o.get("del"):
            ch.append({"id": a["id"], "change": "deleted", "kt": o.get("kt", ""), "koOld": o["ko"], "koNew": a["ko"],
                       "enOld": o.get("en", "") or "", "et": o.get("et", "") or ""})
        elif norm(a["ko"]) != norm(o["ko"]):
            ch.append({"id": a["id"], "change": "modified", "kt": a["title"] or o.get("kt", ""), "koOld": o["ko"], "koNew": a["ko"],
                       "enOld": o.get("en", "") or "", "et": o.get("et", "") or ""})
    return sorted(ch, key=lambda c: sid(c["id"]))


# ---------- AI summary ----------
CHL = {"new": "신설", "modified": "개정", "deleted": "삭제"}


def art_label(i):
    m = re.match(r"^add-(d?)(\d+)-(\d+)(?:-(\d+))?$", i)
    if m:
        who = f"제{m[2]}호" if not m[1] else (f"{m[2][:4]}.{int(m[2][4:6])}.{int(m[2][6:8])}." if len(m[2]) == 8 else "")
        return f"부칙 {who}" + ("" if m[3] == "0" else f" 제{m[3]}조" + (f"의{m[4]}" if m[4] else ""))
    return "제" + i.replace("-", "조의") + ("" if "-" in i else "조")


# ---------- English addenda (영문 Word 기준본 templates/NN.docx 의 ADDENDA) ----------
_W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
_MON = {m: i + 1 for i, m in enumerate(["January", "February", "March", "April", "May", "June", "July", "August",
                                         "September", "October", "November", "December"])}


def en_addenda(no):
    """[{no, date, arts:{'4': (title, text), '0': ('', text)}}] — 읽지 못하면 []."""
    try:
        raw = S3.get_object(Bucket=BUCKET, Key=f"templates/{no}.docx")["Body"].read()
        body = ET.fromstring(zipfile.ZipFile(io.BytesIO(raw)).read("word/document.xml")).find(_W + "body")
    except Exception as ex:
        print("English template not read:", no, type(ex).__name__)
        return []
    ptext = lambda p: "".join(t.text or "" for t in p.iter(_W + "t")).strip()
    items = []
    for el in body:
        if el.tag == _W + "p":
            items.append(ptext(el))
        elif el.tag == _W + "tbl":
            items.extend("| " + " | ".join(" ".join(ptext(p) for p in tc.iter(_W + "p")) for tc in tr.findall(_W + "tc")) + " |"
                         for tr in el.findall(_W + "tr"))
    out, cur, art = [], None, None
    for t in items:
        if re.match(r"^(ADDENDA|ADDENDUM)\b", t, re.I):
            cur = {"no": "", "date": "", "arts": {}}; out.append(cur); art = None
            continue
        if cur is None or not t:
            continue
        if not cur["arts"] and re.match(r"^\(.*\)$", t) and not (cur["no"] or cur["date"]):
            mn = re.search(r"No\.\s*(\d+)", t)
            md = re.search(r"(" + "|".join(_MON) + r")\s+(\d{1,2}),\s*(\d{4})", t)
            cur["no"] = mn.group(1) if mn else ""
            cur["date"] = f"{md.group(3)}-{_MON[md.group(1)]:02d}-{int(md.group(2)):02d}" if md else ""
            continue
        m = re.match(r"^§\s*(\d+)(?:-(\d+))?\.?\s*(.*)$", t)
        if m and len(t) < 220:
            art = m.group(1) + ("-" + m.group(2) if m.group(2) else "")
            cur["arts"][art] = (m.group(3).strip(), "")
            continue
        key = art or "0"
        title, text = cur["arts"].get(key, ("", ""))
        cur["arts"][key] = (title, (text + "\n" + t).strip())
    return out


def fill_english(no, changes):
    """부칙 변경 조문에 기존 영문(enOld/et)을 붙인다. 번호로 찾고, 번호가 없으면 날짜로 찾는다."""
    adds = [c for c in changes if c["id"].startswith("add-") and c["change"] != "new"]
    if not adds:
        return
    ens = en_addenda(no)
    for c in adds:
        a, art = c["addenda"], c["id"].rsplit("-", 1)[1] if c["id"].count("-") == 2 else "-".join(c["id"].split("-")[2:])
        cands = [e for e in ens if a["no"] and e["no"] == a["no"]] or [e for e in ens if a["date"] and e["date"] == a["date"]]
        if len(cands) > 1:
            cands = [e for e in cands if e["date"] == a["date"]] or cands[:1]
        if cands and art in cands[0]["arts"]:
            c["et"], c["enOld"] = cands[0]["arts"][art]


def summary_header(model):
    return f"AI 요약 (Claude {model} · 자동 생성, 원문과 대조해 확인하세요)"


def _param(name):
    try:
        v = SSM.get_parameter(Name=name, WithDecryption=True)["Parameter"]["Value"].strip()
        return None if not v or v.upper().startswith("REPLACE") else v
    except Exception:
        return None


AI_LOG = []
_CLIENTS = {}


def call_ai(key, prompt, as_json=False, max_tokens=1200, effort="medium"):
    client = _CLIENTS.get(key) or _CLIENTS.setdefault(key, anthropic.Anthropic(api_key=key, timeout=540.0, max_retries=2))
    system = ("You assist translators of Korea Exchange (KRX) regulations. Follow the user's instructions exactly. "
              "Answer in the language the instructions ask for.")
    if as_json:
        system += " Reply with a single JSON value only: no code fences, no commentary before or after it."
    ts = time.time()
    try:
        # The output budget includes thinking. Stream long comparison tables.
        with client.messages.stream(
            model=CLAUDE_MODEL,
            max_tokens=max(16000, max_tokens * 3),
            system=system,
            messages=[{"role": "user", "content": prompt}],
            output_config={"effort": effort},
        ) as st:
            msg = st.get_final_message()
    except anthropic.AuthenticationError:
        AI_LOG.append(f"{CLAUDE_MODEL} 401 {time.time() - ts:.1f}s")
        return None, f"{CLAUDE_MODEL} 인증 실패 (API 키 확인)"
    except anthropic.APIStatusError as e:
        AI_LOG.append(f"{CLAUDE_MODEL} {e.status_code} {time.time() - ts:.1f}s")
        return None, f"{CLAUDE_MODEL} HTTP {e.status_code} {str(getattr(e, 'message', ''))[:160]}".strip()
    except anthropic.APIConnectionError as e:
        AI_LOG.append(f"{CLAUDE_MODEL} {type(e).__name__} {time.time() - ts:.1f}s")
        return None, f"{CLAUDE_MODEL} 연결 실패"
    served = msg.model
    u = msg.usage
    AI_LOG.append(f"{served} {msg.stop_reason} {time.time() - ts:.1f}s in={u.input_tokens} out={u.output_tokens}")
    if served != CLAUDE_MODEL:
        return None, f"요청 모델과 응답 모델 불일치 ({served})"
    if msg.stop_reason == "refusal":
        return None, f"{served} 응답 거절"
    txt = "".join(b.text for b in msg.content if b.type == "text").strip()
    if as_json:
        txt = re.sub(r"^```(?:json)?\s*|\s*```$", "", txt).strip()
        if msg.stop_reason == "max_tokens":
            return None, f"{served} 출력 한도 초과"
    return (txt, served) if txt else (None, f"{served} 빈 응답")


def summarize(key, reg, changes):
    parts, size = [], 0
    for c in changes:
        s = f"[{art_label(c['id'])}{'(' + c['kt'] + ')' if c['kt'] else ''} · {CHL[c['change']]}]\n개정 전: {(c['koOld'] or '(없음)')[:1500]}\n개정 후: {(c['koNew'] or '(없음)')[:1500]}"
        if size + len(s) > 40000:
            parts.append(f"(이하 {len(changes) - len(parts)}개 조문 생략)")
            break
        parts.append(s); size += len(s)
    prompt = (f"다음은 한국거래소 규정 「{reg['regKo']}」의 개정 내용이다(조문별 개정 전/후 국문).\n"
              "영문 번역 담당자가 무엇이 바뀌었는지 빠르게 파악하도록 한국어로 요약하라.\n"
              "- 3~7개의 글머리표(- )로, 각 줄 앞에 조문 번호를 적는다.\n"
              "- 수치·기한·비율·인용 조문이 바뀌었으면 바뀐 값을 그대로 적는다.\n"
              "- 원문에 없는 내용은 추측하지 않는다. 머리말이나 맺음말은 쓰지 않는다.\n\n" + "\n\n".join(parts))
    return call_ai(key, prompt)


# ---------- 신구조문대비표 upload → changes (AI reads the comparison table) ----------
import hwptable

ART_REF = re.compile(r"제\s*(\d+)\s*조(?:\s*의\s*(\d+))?\s*\(")


def _norm_id(m):
    return m.group(1) + ("-" + m.group(2) if m.group(2) else "")


def sin_job(job, key):
    no, date = job["no"], job.get("date") or ""
    t0 = time.time(); timing = {}
    idx = s3_json("baseline/index.json")
    r = next(x for x in idx if x["no"] == no)
    raw = S3.get_object(Bucket=BUCKET, Key=job["s3key"])["Body"].read()
    rows = hwptable.comparison_rows(hwptable.extract(job.get("filename", ""), raw))
    if not rows:
        raise ValueError("대비표(현행/개정 2칸 표)를 찾지 못했습니다")
    row_count = len(rows)
    rows, addenda = hwptable.split_addenda(rows)
    if not rows:
        return {"changes": addenda, "byul": [], "summary": "부칙 신구조문대비표 원문을 확인해 주세요.",
                "rows": row_count, "model": "", "defaultModel": CLAUDE_MODEL,
                "source": "comparison", "timing": timing, "aiAttempts": []}
    table = "\n".join(f"[현행] {o}\n[개정] {n}" for o, n in rows)
    ids = sorted({_norm_id(m) for o, n in rows for m in ART_REF.finditer(o + "\n" + n)}, key=sid)
    eff = {a["id"]: a for a in effective(no)}
    cur = get_doc(f"current/{no}") or {}
    eff_date = cur.get("koDate") or r["koDate"]
    # newest Korean text of the amended version from the portal (when the amendment is listed)
    portal_new, src, portal_byul = {}, "", []
    timing["extract"] = round(time.time() - t0, 1)
    try:
        p = Portal()
        hits = [e for e in p.recent() if norm(e["title"]) == norm(r["regKo"]) and (not date or e["promuldt"] == date)]
        if hits:
            v = p.view(sorted(hits, key=lambda e: e["promuldt"])[-1]["bookid"])
            portal_new = {a["id"]: a for a in v["articles"]}; src = "portal"; portal_byul = v.get("byul") or []
    except Exception:
        pass
    timing["portal"] = round(time.time() - t0, 1)
    eff_is_new = bool(date) and eff_date >= date
    ctx = []
    for i in ids:
        if i in portal_new:
            ctx.append(f"### {art_label(i)} 개정 후 전문 (법무포털 원문)\n{portal_new[i]['ko']}")
        if i in eff and eff[i].get("ko"):
            ctx.append(f"### {art_label(i)} 작업판 기준 국문 ({'개정 후' if eff_is_new else '개정 전'}, {eff_date})\n{eff[i]['ko']}")
    prompt = (f"한국거래소 규정 「{r['regKo']}」의 신·구조문대비표를 읽고 바뀐 조문을 정리하라. 개정일: {date or '미상'}.\n"
              "대비표는 바뀐 부분만 보여 주며 '(생략)', '(현행과 같음)'은 바뀌지 않은 부분이다. '<신설>'은 새로 생긴 부분이다.\n"
              "참고 자료로 해당 조문의 전문을 함께 준다. 전문을 만들 때는 참고 자료의 문장을 한 글자도 바꾸지 말고 그대로 쓰고, 대비표에 나온 부분만 바꿔라.\n"
              "JSON 하나로만 답하라:\n"
              '{"articles":[{"id":"58 또는 3-2(제3조의2)","change":"modified|new|deleted","title":"조 제목","koOld":"개정 전 조문 전문","koNew":"개정 후 조문 전문"}],'
              '"appendices":[{"label":"[별표 N] 제목","change":"modified|new|deleted"}],'
              '"summary":"번역 담당자를 위한 한국어 요약. 3~7개 글머리표(- ), 각 줄 앞에 조문·별표 번호, 바뀐 수치는 그대로"}\n'
              "부칙만 바뀐 행은 articles에 넣지 않는다. 별표·별지·서식 변경은 appendices에만 넣는다.\n\n"
              f"## 신·구조문대비표\n{table[:60000]}\n\n## 참고: 조문 전문\n" + ("\n\n".join(ctx)[:60000] or "(없음)"))
    txt, model = call_ai(key, prompt, as_json=True, max_tokens=16000, effort="high")
    timing["ai"] = round(time.time() - t0, 1)
    if not txt:
        raise RuntimeError(f"AI가 대비표를 읽지 못했습니다 ({model})")
    try:
        data = json.loads(txt)
    except ValueError:
        data = json.loads(txt[txt.find("{"): txt.rfind("}") + 1])
    changes = []
    for a in data.get("articles") or []:
        aid = re.sub(r"[^\d-]", "", str(a.get("id", "")).replace("의", "-"))
        if not re.match(r"^\d+(-\d+)?$", aid):
            continue
        ch = a.get("change") if a.get("change") in CHL else "modified"
        o = eff.get(aid, {})
        ko_new = portal_new[aid]["ko"] if aid in portal_new else (o.get("ko") if eff_is_new and o.get("ko") and ch != "deleted" else a.get("koNew", ""))
        ko_old = "" if ch == "new" else (o.get("ko") if not eff_is_new and o.get("ko") else a.get("koOld", ""))
        changes.append({"id": aid, "change": ch, "kt": a.get("title") or o.get("kt", ""), "koOld": ko_old or "", "koNew": ko_new or "",
                        "enOld": o.get("en", "") or "", "et": o.get("et", "") or "",
                        "aiText": "koNew" if aid not in portal_new and not eff_is_new else ("koOld" if eff_is_new and ch != "new" else "")})
    changes.sort(key=lambda c: sid(c["id"]))
    def btitle(label):
        t = str(label).split("]", 1)[-1].split("<")[0]
        return norm(re.sub(r"\([^)]*\)", "", t))
    byul = []
    for b in data.get("appendices") or []:
        lab = str(b.get("label", "")).strip()
        if not lab:
            continue
        hit = next((pb for pb in portal_byul if btitle(lab) and (btitle(lab) in btitle(pb["label"]) or btitle(pb["label"]) in btitle(lab))), None)
        byul.append({"key": hit["key"] if hit else re.sub(r"\s", "", lab.split("]")[0].strip("[")),
                     "label": hit["label"] if hit else lab, "file": hit["file"] if hit else "",
                     "change": b.get("change") if b.get("change") in CHL else "modified", "aiLabel": lab if hit and hit["label"] != lab else ""})
    return {"changes": changes + addenda, "byul": byul, "summary": str(data.get("summary", "")).strip(), "model": model, "defaultModel": CLAUDE_MODEL, "rows": row_count,
            "source": src or ("baseline" if eff_is_new else "ai"), "effDate": eff_date, "timing": timing, "aiAttempts": list(AI_LOG)}


# ---------- business days (Korean public holidays + KRX closures) ----------
def is_business_day(day):
    if day.weekday() > 4:
        return False
    if day in holidays.country_holidays("KR", years=day.year):
        return False
    if (day.month, day.day) == (5, 1):  # KRX is closed on Labour Day
        return False
    extra = {x.strip() for x in os.environ.get("EXTRA_HOLIDAYS", "").split(",") if x.strip()}
    return day.isoformat() not in extra


def first_business_day(year, month):
    day = dt.date(year, month, 1)
    while not is_business_day(day):
        day += dt.timedelta(days=1)
    return day


def save_mail(kind, period, subject, lines, sent, note=""):
    """포털 '점검 메일'에서 볼 수 있도록 메일 제목·본문과 발송 여부를 남긴다 (meta/inbox/mails/{period}-{kind})."""
    try:
        put_doc(f"meta/inbox/mails/{period}-{kind}", {"kind": kind, "period": period, "subject": subject, "body": "\n".join(lines),
                                                       "sent": bool(sent), "note": note, "at": dt.datetime.now(dt.timezone.utc).isoformat()})
    except Exception as ex:
        print("Mail record requires review:", type(ex).__name__)


def monthly_email(recent, period, targets=None):
    rows = sorted((r for r in recent if r["promuldt"].startswith(period + "-")),
                  key=lambda r: (r["promuldt"], r["title"]))
    mark = lambda r: "[대상] " if targets and norm(r["title"]) in targets else ""
    lines = [f"{r['promuldt']}  {r['revcd']}  {mark(r)}{r['title']}" for r in rows]
    n_target = sum(1 for r in rows if mark(r))
    subject = f"[KRX] {period} 규정 변경 {len(rows)}건" + (f" (번역 대상 {n_target}건)" if targets is not None else "")
    if not rows:
        save_mail("list", period, f"[KRX] {period} 규정 변경 없음", ["지난달 법무포털에 공포된 제·개정 규정이 없습니다."], False,
                  "개정이 없어 메일은 보내지 않았습니다")
        return
    body = lines + ["", "[대상] = 영문규정운영포탈에서 번역을 관리하는 규정", PORTAL + "/out/regulation/regulationMain.do"]
    if not dt.time(7, 30) <= dt.datetime.now(KST).time() < dt.time(8, 29):
        save_mail("list", period, subject, body, False, "정기 발송 시간(07:30~08:29)이 지나 메일은 보내지 않았습니다")
        return
    from botocore.config import Config
    client = boto3.client("sns", config=Config(connect_timeout=3, read_timeout=5,
                                               retries={"total_max_attempts": 1}))
    key = {"coll": "monthlyMail", "id": period}
    try:
        DDB.put_item(Item={**key, "status": "sending"}, ConditionExpression="attribute_not_exists(id)")
    except DDB.meta.client.exceptions.ConditionalCheckFailedException:
        return
    if dt.datetime.now(KST).time() >= dt.time(8, 29):
        DDB.put_item(Item={**key, "status": "deadline"})
        save_mail("list", period, subject, body, False, "정기 발송 시간(07:30~08:29)이 지나 메일은 보내지 않았습니다")
        return
    try:
        response = client.publish(TopicArn=os.environ["ALERT_TOPIC"], Subject=subject[:100], Message="\n".join(body))
    except Exception:
        save_mail("list", period, subject, body, False, "메일 발송 요청이 실패했습니다")
        raise
    DDB.put_item(Item={**key, "status": "submitted", "messageId": response["MessageId"]})
    save_mail("list", period, subject, body, True)


CHECK_RETRY_WAITS = (0, 90)          # 같은 실행 안에서 포털 조회 재시도 간격(초). Lambda 제한시간 600초 안에 끝나도록 2회


def portal_recent_with_retry(waits=CHECK_RETRY_WAITS):
    """법무포털 접속 + 최근 제·개정 목록 조회. 실패하면 잠시 뒤 다시 시도하고, 끝내 실패하면 마지막 오류를 올린다."""
    last = None
    for i, wait in enumerate(waits):
        if wait:
            time.sleep(wait)
        try:
            portal = Portal()
            return portal, portal.recent(), i + 1
        except Exception as ex:
            last = ex
            print(f"Portal attempt {i + 1}/{len(waits)} failed:", type(ex).__name__, str(ex)[:160])
    last.attempts = len(waits)
    raise last


def failure_reason(ex):
    if isinstance(ex, urllib.error.HTTPError):
        return f"법무포털이 접속을 거부했습니다(HTTP {ex.code})" + (". AWS 접속 위치가 차단된 것으로 보입니다" if ex.code == 403 else "")
    if isinstance(ex, (urllib.error.URLError, TimeoutError, OSError)):
        return "법무포털에 연결하지 못했습니다(응답 없음 또는 연결 끊김)"
    return f"법무포털 응답을 읽지 못했습니다({type(ex).__name__})"


def alert_mail(kind, period, subject, lines):
    """kind별로 한 달에 한 번만 보낸다(중복 발송 방지). 보내면 True."""
    topic = os.environ.get("ALERT_TOPIC")
    if not topic:
        print("ALERT_TOPIC not set; skipped", kind)
        save_mail(kind, period, subject, lines, False, "메일 받는 곳이 설정되지 않아 보내지 않았습니다")
        return False
    key = {"coll": "monthlyMail", "id": f"{period}-{kind}"}
    try:
        DDB.put_item(Item={**key, "status": "sending"}, ConditionExpression="attribute_not_exists(id)")
    except DDB.meta.client.exceptions.ConditionalCheckFailedException:
        return False
    from botocore.config import Config
    client = boto3.client("sns", config=Config(connect_timeout=3, read_timeout=5, retries={"total_max_attempts": 2}))
    try:
        response = client.publish(TopicArn=topic, Subject=subject[:100], Message="\n".join(lines))
    except Exception:
        save_mail(kind, period, subject, lines, False, "메일 발송 요청이 실패했습니다")
        raise
    DDB.put_item(Item={**key, "status": "submitted", "messageId": response["MessageId"]})
    save_mail(kind, period, subject, lines, True)
    return True


def check_failed(period, ex, scheduled, today):
    """조회 실패를 점검 기록에 남기고, 정기 점검이면 담당자에게 실패 메일을 보낸다."""
    reason = failure_reason(ex)
    attempts = getattr(ex, "attempts", 1)
    stamp = dt.datetime.now(KST).strftime("%Y-%m-%d %H:%M")
    put_doc(f"monthlyCheck/{period}", {"status": "failed", "reason": reason, "error": f"{type(ex).__name__}: {str(ex)[:200]}",
                                        "attempts": attempts, "at": dt.datetime.now(dt.timezone.utc).isoformat()})
    put_doc("meta/job", {"lastRun": dt.datetime.now(dt.timezone.utc).isoformat(), "period": period, "checked": 0, "found": 0,
                         "failed": True, "note": f"{stamp} 점검 실패: {reason} (시도 {attempts}회)", "aiModels": [],
                         "trigger": "schedule" if scheduled else "manual"})
    if not scheduled:
        return
    retry = "다음 날 07:30에 자동으로 다시 시도합니다(매월 10일까지)." if today.day < 10 else "이번 달 자동 재시도 기간(10일)이 끝났습니다."
    try:
        alert_mail("fail", period, f"[KRX] {period} 규정 점검 실패 - 수동 확인 필요", [
            f"{stamp} 정기 점검에서 법무포털 최근 제·개정 목록을 읽지 못했습니다.",
            f"원인: {reason}", f"시도: {attempts}회", "",
            "이 메일은 '개정 없음'이 아니라 '확인하지 못함'이라는 뜻입니다.", retry, "",
            "수동 확인: 아래 법무포털 최근개정 목록에서 지난달 공포 건을 확인하거나,",
            "영문규정운영포탈의 수집 스크립트로 PC에서 수집해 주세요.",
            PORTAL + "/out/regulation/regulationMain.do"])
    except Exception as mail_ex:
        print("Failure email requires review:", type(mail_ex).__name__)


def check_recovered(period, recent, attempts):
    prev = get_doc(f"monthlyCheck/{period}") or {}
    put_doc(f"monthlyCheck/{period}", {"status": "ok", "attempts": attempts, "at": dt.datetime.now(dt.timezone.utc).isoformat(),
                                        **({"recoveredFrom": prev.get("reason", "")} if prev.get("status") == "failed" else {})})
    if prev.get("status") != "failed":
        return
    n = sum(1 for r in recent if r["promuldt"].startswith(period + "-"))
    try:
        alert_mail("recovered", period, f"[KRX] {period} 규정 점검 복구 - 지난달 공포 {n}건", [
            f"앞서 실패했던 {period} 정기 점검이 {dt.datetime.now(KST).strftime('%Y-%m-%d %H:%M')}에 정상 완료되었습니다.",
            f"지난달 공포 건수: {n}건" + (" (개정 목록은 별도 메일로 보냅니다)" if n else " (개정 없음)"),
            PORTAL + "/out/regulation/regulationMain.do"])
    except Exception as mail_ex:
        print("Recovery email requires review:", type(mail_ex).__name__)


# ---------- main ----------
def handler(event, context):
    AI_LOG.clear()
    event = event or {}
    dry = bool(event.get("dryRun"))
    if event.get("aiJob"):
        job = event["aiJob"]; jid = job["id"]
        try:
            key = _param(CLAUDE_PARAM)
            if not key:
                raise RuntimeError("AI API 키가 설정되지 않았습니다")
            txt, model = call_ai(key, job["prompt"], as_json=bool(job.get("json")), max_tokens=8192, effort="high")
            if not txt:
                raise RuntimeError(f"AI 응답 없음 ({model})")
            put_doc(f"jobs/{jid}", {"status": "done", "text": txt, "model": model, "backup": False, "attempts": list(AI_LOG),
                                    "at": dt.datetime.now(dt.timezone.utc).isoformat()})
        except Exception as ex:
            put_doc(f"jobs/{jid}", {"status": "error", "error": str(ex)[:300], "at": dt.datetime.now(dt.timezone.utc).isoformat()})
        return {"job": jid}
    if event.get("sinJob"):
        job = event["sinJob"]; jid = job["id"]
        put_doc(f"jobs/{jid}", {"status": "running", "at": dt.datetime.now(dt.timezone.utc).isoformat()})
        try:
            key = _param(CLAUDE_PARAM)
            if not key:
                raise RuntimeError("AI API 키가 설정되지 않았습니다")
            res = sin_job(job, key)
            put_doc(f"jobs/{jid}", {"status": "done", **res, "at": dt.datetime.now(dt.timezone.utc).isoformat()})
        except Exception as ex:
            put_doc(f"jobs/{jid}", {"status": "error", "error": str(ex)[:300], "at": dt.datetime.now(dt.timezone.utc).isoformat()})
        finally:
            try:
                S3.delete_object(Bucket=BUCKET, Key=job["s3key"])
            except Exception:
                pass
        return {"job": jid}
    if event.get("checkDate"):
        y, m, d = map(int, event["checkDate"].split("-"))
        fb = first_business_day(y, m)
        return {"date": event["checkDate"], "firstBusinessDay": fb.isoformat(), "wouldRun": fb == dt.date(y, m, d)}
    if event.get("trigger") == "schedule":
        scheduled_now = dt.datetime.now(KST)
        if not dt.time(7, 30) <= scheduled_now.time() < dt.time(8, 30):
            return {"skipped": True, "reason": "outside_scheduled_hours"}
        today = scheduled_now.date()
        fb = first_business_day(today.year, today.month)
        if today != fb:
            # 첫 영업일 점검이 실패했던 달은 10일까지 매일 다시 시도한다
            prev_period = (today.replace(day=1) - dt.timedelta(days=1)).strftime("%Y-%m")
            if not (today > fb and (get_doc(f"monthlyCheck/{prev_period}") or {}).get("status") == "failed"):
                return {"skipped": True, "today": today.isoformat(), "firstBusinessDay": fb.isoformat()}
    if event.get("probe"):
        # A diagnostic never writes jobs or sends prompts to a different provider.
        probe = event["probe"]
        key = _param(CLAUDE_PARAM)
        if not key:
            return {"ok": False, "error": "no_key"}
        results = []
        for model in probe.get("models", [CLAUDE_MODEL]):
            if model != CLAUDE_MODEL:
                results.append({"model": model, "ok": False, "info": "unsupported_model"})
                continue
            AI_LOG.clear()
            started = time.time()
            txt, info = call_ai(key, probe["prompt"], bool(probe.get("json")), probe.get("max_tokens", 8192))
            results.append({"model": model, "ok": bool(txt), "info": info, "sec": round(time.time() - started, 1),
                            "text": txt, "log": list(AI_LOG)})
        return {"results": results}
    if event.get("testGemini") or event.get("testAI"):
        key = _param(CLAUDE_PARAM)
        if not key:
            return {"ok": False, "error": "no_key"}
        b = s3_json("baseline/03.json")["articles"][0]
        s, info = summarize(key, {"regKo": "회원관리규정 시행세칙"}, [{"id": b["id"], "kt": b["kt"], "change": "modified", "koOld": b["ko"],
                                                              "koNew": b["ko"].replace("목적으로 한다", "목적으로 하며, 거래소가 정하는 바에 따른다")}])
        return {"ok": bool(s), "model": info, "backup": False, "header": summary_header(info) if s else None,
                "summary": s, "claudeKey": True, "nvidiaKey": False, "geminiKey": False,
                "nvidiaModels": None, "attempts": list(AI_LOG)}
    now = dt.datetime.now(KST)
    first = now.replace(day=1)
    period = (first - dt.timedelta(days=1)).strftime("%Y-%m") if event.get("trigger") == "schedule" else now.strftime("%Y-%m")
    idx = s3_json("baseline/index.json")
    by_title = {}
    for r in idx:
        for t in {r["regKo"], r.get("treeTitle") or r["regKo"]}:
            by_title[norm(t)] = r
    updates = list_coll("updates")
    known_books = {u.get("bookid") for u in updates.values() if u.get("bookid")}
    scheduled = event.get("trigger") == "schedule"
    try:
        portal, recent, attempts = portal_recent_with_retry(CHECK_RETRY_WAITS if scheduled else (0,))
    except Exception as ex:
        if dry:
            raise
        check_failed(period, ex, scheduled, now.date())
        if scheduled:
            return {"failed": True, "period": period, "reason": failure_reason(ex)}
        raise
    if not dry:
        check_recovered(period, recent, attempts)
    if event.get("trigger") == "schedule" and not dry:
        try:
            monthly_email(recent, period, set(by_title))
        except Exception as exc:
            print("Monthly email submission requires review:", type(exc).__name__)
    key = _param(CLAUDE_PARAM)
    checked, found, notes, created = 0, 0, [], []
    resummarized = 0
    models_used = []
    if key and not dry:
        for uid, u in updates.items():
            if u.get("source") != "auto" or u.get("status") == "done" or not str(u.get("note", "")).startswith(("AI 요약을 만들지 못했습니다", "AI 요약 없음")):
                continue
            arts = sorted(list_coll(f"updates/{uid}/articles").values(), key=lambda c: sid(c["id"]))
            s, info = summarize(key, u, arts) if arts else (None, "no articles")
            if s:
                u["note"] = f"{summary_header(info)}\n{s}"; u["aiModel"] = info; put_doc(f"updates/{uid}", u); resummarized += 1
                models_used.append(info)
    for e in sorted(recent, key=lambda x: x["promuldt"]):
        r = by_title.get(norm(e["title"]))
        if not r or r.get("skipContent") or e["bookid"] in known_books:
            continue
        cur = get_doc(f"current/{r['no']}") or {}
        eff_date, eff_book = cur.get("koDate") or r["koDate"], str(cur.get("bookid") or r["bookid"])
        if not (e["promuldt"] > eff_date or (e["promuldt"] == eff_date and e["bookid"] != eff_book)):
            continue
        checked += 1
        try:
            nv = portal.view(e["bookid"])
            new = nv["articles"]
            if not new:
                notes.append(f"{r['regKo']}: 본문을 읽지 못함"); continue
            changes = compare(effective(r["no"]), new)
            byul = []
            try:
                ov = portal.view(eff_book)
                byul = krxparse.compare_byul(ov["byul"], nv["byul"])
                add_changes = krxparse.compare_addenda(ov["addenda"], nv["addenda"])
                fill_english(r["no"], add_changes)
                changes += add_changes
            except Exception as ex:
                notes.append(f"{r['regKo']}: 직전본 별표·부칙을 읽지 못함({type(ex).__name__})")
        except Exception as ex:
            notes.append(f"{r['regKo']}: 수집 실패({type(ex).__name__})"); continue
        if not changes and not byul:
            notes.append(f"{r['regKo']} {e['promuldt']}: 본문·부칙·별표 변경 없음"); continue
        counts = {"new": 0, "modified": 0, "deleted": 0, "byul": len(byul),
                  "addenda": sum(1 for c in changes if c["id"].startswith("add-"))}
        for c in changes:
            counts[c["change"]] += 1
        byul_lines = "\n".join(f"- {b['label'].split('<')[0].strip()} ({CHL[b['change']]})" for b in byul)
        note, ai_model = "", None
        if not changes:
            note = f"본문 조문 변경 없음 · 별표만 개정되었습니다.\n번역할 별표:\n{byul_lines}"
        elif key:
            s, info = summarize(key, r, changes)
            if s:
                ai_model = info; models_used.append(info)
            note = f"{summary_header(info)}\n{s}" if s else f"AI 요약을 만들지 못했습니다 ({info})."
        else:
            note = "AI 요약 없음: AI API 키가 설정되지 않았습니다."
        if changes and byul:
            note += f"\n\n번역할 별표:\n{byul_lines}"
        uid = f"u-{r['no']}-{e['bookid']}"
        if dry:
            found += 1; created.append({"uid": uid, "counts": counts, "byul": byul, "note": note[:600]}); continue
        ts = dt.datetime.now(dt.timezone.utc).isoformat()
        put_doc(f"updates/{uid}", {"no": r["no"], "regKo": r["regKo"], "regEn": r["regEn"], "bookid": e["bookid"], "koDate": e["promuldt"],
                                   "startDate": e["startdt"], "prevKoDate": eff_date, "source": "auto", "status": "detected", "counts": counts,
                                   "translator": "", "reviewer": None, "due": "", "note": note, "aiModel": ai_model, "byul": byul, "createdAt": ts, "createdBy": None})
        for c in changes:
            put_doc(f"updates/{uid}/articles/{c['id']}", {**c, "draft": "", "draftTitle": "", "draftBy": "", "final": "", "finalTitle": "",
                                                          "review": None, "note": "", "updatedAt": ts})
        found += 1; known_books.add(e["bookid"]); created.append(uid)
    summary = f"{now.strftime('%Y-%m-%d %H:%M')} 확인: 최근 제·개정 {len(recent)}건 중 대상 규정 개정 {checked}건 대조, 새 사례 {found}건" + \
              (f" · 요약 재생성 {resummarized}건" if resummarized else "") + \
              (f" · AI 모델: {', '.join(dict.fromkeys(models_used))}" if models_used else "") + \
              ("" if key else " · AI 키 미설정(요약 없음)") + ("" if not notes else " · " + "; ".join(notes[:6]))
    if dry:
        return {"dryRun": True, "checked": checked, "found": found, "created": created, "notes": notes, "recent": len(recent), "ai": bool(key), "summary": summary}
    put_doc("meta/job", {"lastRun": dt.datetime.now(dt.timezone.utc).isoformat(), "period": period, "checked": checked, "found": found,
                         "note": summary, "aiModels": list(dict.fromkeys(models_used)), "trigger": (event or {}).get("trigger", "schedule")})
    return {"checked": checked, "found": found, "created": created, "notes": notes, "recent": len(recent), "ai": bool(key), "gemini": False}
