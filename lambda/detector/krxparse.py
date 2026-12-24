"""Port of parseRegHtml (tools/krx_rule.js) to Python/BeautifulSoup."""
import re
from bs4 import BeautifulSoup, NavigableString, Tag

_ws = re.compile(r"[ \t\r\n]+")


def clean(t):
    return _ws.sub(" ", (t or "").replace("\xa0", " ")).strip()


def _inline(el):
    s = ""
    for c in el.children:
        if isinstance(c, NavigableString):
            if type(c).__name__ in ("Comment", "Doctype", "Declaration", "ProcessingInstruction"):
                continue
            s += str(c)
        elif isinstance(c, Tag) and c.name not in ("div", "table", "img"):
            s += " " if c.name == "br" else _inline(c)
    return s


def _table(t):
    return "\n".join("| " + " | ".join(clean(td.get_text()) for td in tr.find_all(["td", "th"])) + " |" for tr in t.find_all("tr"))


def _walk(el, out):
    for c in el.find_all(recursive=False):
        if c.name == "table":
            out.append(_table(c)); continue
        if c.name != "div":
            for t in c.find_all("table"):
                out.append(_table(t))
            continue
        t = clean(_inline(c))
        if t:
            out.append(t)
        _walk(c, out)


HEAD = re.compile(r"^제(\d+)조(?:의(\d+))?\s*(?:\((.*)\))?")


def parse(html):
    doc = BeautifulSoup(html, "html.parser")
    bodies = doc.select("#innerbody")
    if not bodies:
        return {"title": "", "revision": "", "articles": []}
    ib = max(bodies, key=lambda b: len(b.select(".Mjo")))
    title = clean((doc.select_one("p.title") or Tag(name="x")).get_text())
    revision = clean((doc.select_one("p.jang") or Tag(name="x")).get_text())
    arts = []
    for k in ib.find_all(recursive=False):
        if k.name == "p" and "buchik_title" in (k.get("class") or []):
            break
        mjo = k.select_one("div.Mjo") if k.name == "div" else None
        if not mjo:
            continue
        st = mjo.find("strong")
        head = clean(st.get_text() if st else "")
        m = HEAD.match(head)
        if not m:
            continue
        if st:
            st.decompose()
        lines = []
        first = clean(_inline(mjo))
        if first:
            lines.append(first)
        _walk(mjo, lines)
        for j in k.find_all("div", class_="jotag", recursive=False):
            lines.append(clean(j.get_text()))
        ko = "\n".join(lines)
        aid = m.group(1) + ("-" + m.group(2) if m.group(2) else "")
        t = (m.group(3) or "").strip()
        deleted = bool(re.match(r"^삭제", t) or re.match(r"^삭제\s*<", ko) or re.match(r"^①\s*삭제\s*<[^\n]*$", ko))
        arts.append({"id": aid, "title": t, "ko": ko, "deleted": deleted})
    return {"title": title, "revision": revision, "articles": arts}


# ---------- addenda (부칙): p.buchik_title 다음의 div#jo 조문들 ----------
ADD_HEAD = re.compile(r"부\s*칙\s*<\s*(?:제\s*(\d+)\s*호)?\s*,?\s*(?:(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\.?)?\s*>")
_norm = lambda s: re.sub(r"\s+", "", s or "")


def parse_addenda(html):
    """Return [{id: 'add-2342-4', title, ko, deleted, add:{no,date,head}}] for every addendum article.
    id = add-{부칙번호}-{조}. 번호가 없거나 같은 번호가 또 나오면 공포일(d20250709). 조문 없는 부칙은 조 번호 0."""
    doc = BeautifulSoup(html, "html.parser")
    bodies = doc.select("#innerbody")
    if not bodies:
        return []
    ib = max(bodies, key=lambda b: len(b.select(".Mjo")))
    out, cur, seen = [], None, set()
    for k in ib.find_all(recursive=False):
        cls = k.get("class") or []
        if k.name == "p" and "buchik_title" in cls:
            head = clean(k.get_text())
            if not re.match(r"^부\s*칙", head):          # "별표 및 서식" 제목: 부칙 영역 끝
                break
            m = ADD_HEAD.search(head)
            no = m.group(1) if m and m.group(1) else ""
            date = f"{m.group(2)}-{int(m.group(3)):02d}-{int(m.group(4)):02d}" if m and m.group(2) else ""
            key = no if no and no not in seen else ("d" + date.replace("-", "") if date else f"d{len(seen)}")
            while key in seen:
                key += "0"
            seen.add(key)
            cur = {"key": key, "no": no, "date": date, "head": head}
            continue
        if cur is None:
            continue
        if k.name == "p" and any("byul" in c for c in cls):
            break
        prefix = f"add-{cur['key']}-"
        if k.name == "div":
            st = k.find("strong")
            m = HEAD.match(clean(st.get_text())) if st else None
            if m:
                st.decompose()
            aid = (m.group(1) + ("-" + m.group(2) if m.group(2) else "")) if m else "0"
            lines = []
            first = clean(_inline(k))
            if first:
                lines.append(first)
            _walk(k, lines)
            ko = "\n".join(lines)
            if out and out[-1]["id"] == prefix + aid:
                out[-1]["ko"] += "\n" + ko
                continue
            title = ((m.group(3) or "") if m else "").strip()
            out.append({"id": prefix + aid, "title": title, "ko": ko, "add": {"no": cur["no"], "date": cur["date"], "head": cur["head"]},
                        "deleted": bool(re.match(r"^삭제", title) or re.match(r"^삭제\s*(<|$)", ko))})
        elif k.name == "span" and out and out[-1]["id"].startswith(prefix):
            tx = clean(k.get_text())
            if tx:
                out[-1]["ko"] += "\n" + tx
    return out


def compare_addenda(old, new):
    """직전본과 새 버전의 부칙 조문 비교 → compare()와 같은 모양의 변경 목록."""
    om = {a["id"]: a for a in old}
    nm = {a["id"]: a for a in new}
    ch = []
    for a in new:
        o = om.get(a["id"])
        base = {"id": a["id"], "kt": a["title"] or (o or {}).get("title", ""), "koOld": (o or {}).get("ko", ""), "koNew": a["ko"],
                "enOld": "", "et": "", "addenda": a["add"]}
        if not o or o["deleted"]:
            if not a["deleted"]:
                ch.append({**base, "change": "new"})
        elif a["deleted"]:
            ch.append({**base, "change": "deleted"})
        elif _norm(a["ko"]) != _norm(o["ko"]):
            ch.append({**base, "change": "modified"})
    for o in old:
        if o["id"] not in nm and not o["deleted"]:
            ch.append({"id": o["id"], "kt": o["title"], "koOld": o["ko"], "koNew": "", "enOld": "", "et": "", "addenda": o["add"], "change": "deleted"})
    return ch


# ---------- appendices (별표 / 별지 / 서식): attached files listed under p.byulText ----------
# [별표 3] [별지 제1호 서식] [별지 제1호의2 서식] [업무서식 6의2] [공시서식 4-1] [상장서식 3] [별표](번호 없음)
_BYUL_KEY = re.compile(r"\[\s*(별표|별지|[가-힣]{0,4}서식)\s*(?:제\s*)?(?:서식\s*)?([0-9]+(?:\s*의\s*[0-9]+)?(?:-[0-9]+)?)?\s*(?:호)?\s*(?:의\s*([0-9]+))?\s*(?:서식)?\s*\]")
_FILE = re.compile(r"downFile\w*\(\s*'(?:[^']|'\s*\+\s*')*'\s*,\s*'([^']+)'")


def parse_byul(html):
    """Return [{key, label, file}] for each appendix link (key like '별표19의5')."""
    doc = BeautifulSoup(html, "html.parser")
    out, seen = [], set()
    for p in doc.select("p.byulText"):
        sp = p.find("span") or p
        label = clean(sp.get_text())
        m = _BYUL_KEY.search(label)
        if not m:
            continue
        num = re.sub(r"\s+", "", m.group(2) or "") + ("의" + m.group(3) if m.group(3) else "")
        # 번호 없는 [별표]는 제목으로 구분
        key = m.group(1) + (num or ":" + re.sub(r"\s+", "", label[m.end():].split("<")[0]))
        f = _FILE.search(sp.get("onclick", "") or "")
        if key in seen:
            continue
        seen.add(key)
        out.append({"key": key, "label": label, "file": f.group(1) if f else ""})
    return out


def compare_byul(old, new):
    om = {b["key"]: b for b in old}
    nm = {b["key"]: b for b in new}
    ch = []
    for b in new:
        o = om.get(b["key"])
        if not o:
            ch.append({**b, "change": "new"})
        elif o["file"] != b["file"]:
            ch.append({**b, "change": "modified", "prevFile": o["file"]})
    for b in old:
        if b["key"] not in nm:
            ch.append({**b, "change": "deleted"})
    return ch
