"""Open every downloaded sample. Keep all cells, notes, chart values and body text for comparison."""
from pathlib import Path
from zipfile import ZipFile
from xml.etree import ElementTree as ET
import json, re, sys
import fitz
from openpyxl import load_workbook
from pptx import Presentation

sys.stdout.reconfigure(encoding="utf8")
root=Path("../gc-logs/web-round6")
def load(p):
    return json.loads(p.read_text(encoding="utf8"))
def contents(path):
    if path.suffix==".pdf":
        with fitz.open(path) as doc:
            for p in doc:
                yield p.get_text()
        return
    if path.suffix==".xlsx":
        wb=load_workbook(path)
        cached=load_workbook(path,data_only=True)
        for sh in wb:
            yield sh.title
            for row in sh:
                yield " | ".join(str(c.value) + (" = "+str(cached[sh.title][c.coordinate].value) if c.data_type=="f" else "") for c in row if c.value is not None)
        wb.close()
        cached.close()
    elif path.suffix==".pptx":
        for s in Presentation(path).slides:
            for shape in s.shapes:
                if shape.has_text_frame:
                    yield shape.text
                if shape.has_table:
                    for row in shape.table.rows:
                        yield " | ".join(c.text for c in row.cells)
            if s.has_notes_slide:
                yield s.notes_slide.notes_text_frame.text
    else:
        yield path.read_text(encoding="utf8-sig")
        return
    with ZipFile(path) as z:
        for name in z.namelist():
            if re.fullmatch(r"\w+/charts/chart\d+\.xml",name):
                yield "Chart "+" | ".join(x.text or "" for x in ET.fromstring(z.read(name)).iter() if x.tag.endswith(("}v","}t")))
def nums(s):
    return re.findall(r"\d+(?:\.\d+)?",re.sub(r"(?<=\d),(?=\d)","",s))
def inspect(path,case):
    raw="\n".join(t for t in contents(path) if t.strip())
    (root/"extracted"/(path.name+".txt")).write_text(raw,encoding="utf8")
    numbers=nums(raw)
    missing=[v for v in case["expected"] if not any(abs(float(n)-v)<.0001 or v!=0 and abs(float(n)*100-v)<.0001 and float(n)<1 for n in numbers)]
    return dict(file=path.name,figures=numbers,missing=missing)
(root/"extracted").mkdir(exist_ok=True)
out={}
for c in load(root/"key-questions.json"):
    if not c["formats"]:continue
    for kind,ext in (("pdf","pdf"),("xlsx","xlsx"),("slides","pptx")):
        id=c["id"]+"-"+kind
        record=root/"questions"/(id+".json")
        if not record.exists():continue
        row=load(record)
        reports=[inspect(root/f,c) for f in row.get("downloads",[])]
        out[id]=reports
        print(id, " | ".join("missing "+str(r['missing'])+" numbers "+str(list(dict.fromkeys(r["figures"])))[:185] for r in reports) or row["visible"][:115].replace("\n"," "))
for p in (root/"downloads").glob("*"):
    if not (root/"extracted"/(p.name+".txt")).exists():
        (root/"extracted"/(p.name+".txt")).write_text("\n".join(contents(p)),encoding="utf8")
(root/"figure-check.json").write_text(json.dumps(out,indent=2),encoding="utf8")
