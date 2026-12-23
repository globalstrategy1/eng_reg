"""Extract text from HWP 5.0 (.hwp) and HWPX (.hwpx) files, keeping table cells (row, col)."""
import io
import re
import struct
import zipfile
import zlib

import olefile

TAG_PARA_HEADER, TAG_PARA_TEXT, TAG_CTRL_HEADER, TAG_LIST_HEADER, TAG_TABLE = 66, 67, 71, 72, 77
_INLINE16 = {1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23}


def _para_text(rec):
    t, j = [], 0
    while j + 1 < len(rec):
        c = struct.unpack("<H", rec[j:j + 2])[0]
        if c in _INLINE16:
            j += 16; continue
        if c in (10, 13):
            t.append("\n")
        elif c == 24 or c == 30 or c == 31:
            t.append(" ")
        elif c >= 32:
            t.append(chr(c))
        j += 2
    return "".join(t).strip()


def _records(data):
    i = 0
    while i + 4 <= len(data):
        h = struct.unpack("<I", data[i:i + 4])[0]
        tag, level, size = h & 0x3FF, (h >> 10) & 0x3FF, (h >> 20) & 0xFFF
        i += 4
        if size == 0xFFF:
            size = struct.unpack("<I", data[i:i + 4])[0]; i += 4
        yield tag, level, data[i:i + size]
        i += size


def read_hwp(b):
    """Return blocks: ('p', text) for body paragraphs, ('cell', table_no, row, col, text) for table cells."""
    o = olefile.OleFileIO(io.BytesIO(b))
    hdr = o.openstream("FileHeader").read()
    compressed = bool(struct.unpack("<I", hdr[36:40])[0] & 1)
    secs = sorted([s for s in o.listdir() if s[0] == "BodyText"], key=lambda s: int(re.sub(r"\D", "", s[1]) or 0))
    out, table_no = [], 0
    for s in secs:
        data = o.openstream(s).read()
        if compressed:
            data = zlib.decompress(data, -15)
        cell, cell_level = None, None
        for tag, level, rec in _records(data):
            if cell is not None and level < cell_level:
                cell = None
            if tag == TAG_TABLE and cell is None:
                table_no += 1
            elif tag == TAG_LIST_HEADER and len(rec) >= 12 and table_no and (cell is None or level == cell_level):
                col, row = struct.unpack("<HH", rec[8:12])
                cell = {"t": table_no, "row": row, "col": col, "text": []}; cell_level = level
                out.append(cell)
            elif tag == TAG_PARA_HEADER and cell is not None and level < cell_level:
                cell = None  # left the table
            elif tag == TAG_PARA_TEXT:
                txt = _para_text(rec)
                if not txt:
                    continue
                if cell is not None:
                    cell["text"].append(txt)
                else:
                    out.append({"p": txt})
    return [("cell", c["t"], c["row"], c["col"], "\n".join(c["text"])) if "t" in c else ("p", c["p"]) for c in out]


def read_hwpx(b):
    z = zipfile.ZipFile(io.BytesIO(b))
    names = sorted([n for n in z.namelist() if re.match(r"Contents/section\d+\.xml$", n)], key=lambda n: int(re.sub(r"\D", "", n)))
    from bs4 import BeautifulSoup
    out, table_no = [], 0
    for n in names:
        doc = BeautifulSoup(z.read(n), "xml")
        for tbl in doc.find_all("tbl"):
            if tbl.find_parent("tbl"):
                continue
            table_no += 1
            for r_i, tr in enumerate(tbl.find_all("tr", recursive=False)):
                for c_i, tc in enumerate(tr.find_all("tc", recursive=False)):
                    addr = tc.find("cellAddr")
                    row = int(addr.get("rowAddr", r_i)) if addr else r_i
                    col = int(addr.get("colAddr", c_i)) if addr else c_i
                    paras = [t.get_text() for t in tc.find_all("t")]
                    out.append(("cell", table_no, row, col, "\n".join(x for x in paras if x.strip())))
    return out


def extract(filename, b):
    fn = filename.lower()
    if fn.endswith(".hwpx") or b[:2] == b"PK":
        return read_hwpx(b)
    return read_hwp(b)


def comparison_rows(blocks):
    """Pick the two-column comparison table(s) and return [(old, new)] rows (header rows dropped)."""
    cells = [c for c in blocks if c[0] == "cell"]
    by_table = {}
    for _, t, row, col, text in cells:
        by_table.setdefault(t, {}).setdefault(row, {})[col] = text
    rows = []
    for t in sorted(by_table):
        tb = by_table[t]
        if max((max(r) for r in tb.values()), default=0) < 1:
            continue
        old_col, new_col = 0, 1
        for row in sorted(tb):
            r = tb[row]
            labels = {re.sub(r"\s", "", text): col for col, text in r.items()}
            if "현행" in labels and ("개정안" in labels or "개정" in labels):
                old_col = labels["현행"]
                new_col = labels.get("개정안", labels.get("개정"))
                continue
            old, new = r.get(old_col, ""), r.get(new_col, "")
            if re.sub(r"\s", "", old) in ("현행", "현 행") and re.sub(r"\s", "", new) in ("개정", "개정안"):
                continue
            if old.strip() or new.strip():
                rows.append((old, new))
    return rows


def split_addenda(rows):
    """Separate numbered addenda before main-body article lookup or AI processing."""
    ordinary, changes = [], []
    number = None
    article = None
    heading = re.compile(r"^부\s*칙\s*[<〈(]\s*제\s*(\d+)\s*호[^>〉)\n]*[>〉)]\s*")
    for old, new in rows:
        match = heading.match(new.strip()) or heading.match(old.strip())
        if match:
            if number != match[1]:
                article = None
            number = match[1]
            old, new = (heading.sub("", text.strip()) for text in (old, new))
        elif any(re.match(r"^부\s*칙", text.strip()) for text in (old, new)):
            raise ValueError("부칙 번호를 확인해 주세요")
        if not number:
            ordinary.append((old, new))
            continue
        if not (old or new):
            continue
        section = re.compile(r"^제\s*(\d+)\s*조(?:\s*의\s*(\d+))?\s*(?:\(([^)]*)\))?")
        m = section.match(new) or section.match(old)
        if m:
            aid = f"add-{number}-{m[1]}" + ("-" + m[2] if m[2] else "")
            if article is None or article["id"] != aid:
                article = dict(id=aid, kt=m[3] or "", koOld="", koNew="", enOld="", et="", sinRows=[], change="modified")
                changes.append(article)
            if re.fullmatch(r"<\s*신\s*설\s*>", old.strip()):
                article["change"] = "new"
            if re.fullmatch(r"<?\s*삭\s*제\s*>?", section.sub("", new).strip()):
                article["change"] = "deleted"
        if article is None:
            raise ValueError("부칙 조문 번호를 확인해 주세요")
        article["sinRows"].append(dict(o=old, n=new))
        for field, value in (("koOld", old), ("koNew", new)):
            article[field] = (article[field] + "\n" + value).strip()
    return ordinary, changes
