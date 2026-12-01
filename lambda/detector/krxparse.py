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


# ---------- appendices (별표 / 별지 / 서식): attached files listed under p.byulText ----------
_BYUL_KEY = re.compile(r"\[\s*(별표|별지|서식)\s*(?:제\s*)?([0-9]+(?:\s*의\s*[0-9]+)?(?:-[0-9]+)?)\s*(?:호)?\s*(?:서식)?\s*\]")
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
        key = m.group(1) + re.sub(r"\s+", "", m.group(2))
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
