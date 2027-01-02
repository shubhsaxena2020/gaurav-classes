"""Bounded document instructions only. No model-supplied Python, expressions or paths."""
import base64, json, textwrap
from pathlib import Path

spec = json.load(open("input.json"))
fmt, title, rows = spec["format"], spec["title"], spec["rows"]
path = Path("output." + fmt)
lines = [" | ".join(str(v) if v is not None else "" for v in row) for row in rows]
parts = 1
if fmt == "pdf":
    from html import escape
    from reportlab.lib.styles import getSampleStyleSheet
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer
    from reportlab.lib.pagesizes import A4
    from pypdf import PdfReader
    styles = getSampleStyleSheet()
    blocks = [Paragraph(escape(title), styles["Title"]), Spacer(1, 14)]
    for line in lines:
        blocks.extend([Paragraph(escape(line).replace("\n", "<br/>"), styles["BodyText"]), Spacer(1, 6)])
    SimpleDocTemplate(str(path), pagesize=A4, title=title).build(blocks)
    pages = PdfReader(path).pages
    parts = len(pages)
    text = "\n".join(page.extract_text() for page in pages)
elif fmt == "docx":
    from docx import Document
    doc = Document()
    doc.add_heading(title, 0)
    for line in lines:
        doc.add_paragraph(line)
    doc.save(path)
    text = "\n".join(p.text for p in Document(path).paragraphs)
elif fmt == "xlsx":
    from openpyxl import Workbook, load_workbook
    from openpyxl.styles import Font, PatternFill
    from openpyxl.utils import get_column_letter
    wb = Workbook()
    sheet = wb.active
    sheet.freeze_panes = "A3"
    for i, row in enumerate([[title], *rows], 1):
        for j, value in enumerate(row, 1):
            cell = sheet.cell(i, j, value)
            if isinstance(value, str):
                cell.data_type = "s"
            if i <= 2:
                cell.font = Font(bold=True, color="FFFFFF")
                cell.fill = PatternFill("solid", fgColor="1F4361")
            col = sheet.column_dimensions[get_column_letter(j)]
            col.width = max(col.width, min(65, len(str(value)) + 3))
    wb.save(path)
    cells = list(load_workbook(path).active.values)
    assert len(cells) == len(rows) + 1
    text = "\n".join(" | ".join(str(c) for c in row if c is not None) for row in cells)
else:
    from pptx import Presentation
    from pptx.util import Pt
    deck = Presentation()
    chunks = [s for line in lines for s in textwrap.wrap(line, 58)]
    for i in range(0, len(chunks), 9):
        slide = deck.slides.add_slide(deck.slide_layouts[1])
        slide.shapes.title.text = title
        slide.shapes.title.text_frame.paragraphs[0].font.size = Pt(26)
        frame = slide.placeholders[1].text_frame
        frame.text = "\n".join(chunks[i:i+9])
        for p in frame.paragraphs:
            p.font.size = Pt(18)
            p.space_after = Pt(5)
    slides = deck.slides
    deck.save(path)
    reopened = Presentation(path)
    parts = len(reopened.slides)
    text = "\n".join(s.text for slide in reopened.slides for s in slide.shapes if s.has_text_frame)

normalized = "".join(text.split())
assert parts and normalized and "".join(title.split()) in normalized
assert all("".join(str(v).split()) in normalized for row in rows for v in row if v is not None)
print(json.dumps(dict(base64=base64.b64encode(path.read_bytes()).decode(), parts=parts, preview=text[:2400])))
