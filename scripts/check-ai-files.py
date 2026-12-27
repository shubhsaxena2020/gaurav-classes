"""Dev only. Run python scripts/check-ai-files.py DIRECTORY on generated Office samples."""
from pathlib import Path
from urllib.parse import unquote
import io
import posixpath
import re
import sys
import xml.etree.ElementTree as ET
import zipfile


def check(source, label):
    with zipfile.ZipFile(source) as package:
        def require(ok, detail):
            if not ok:
                raise ValueError(f"{label}: {detail}")

        names = set(package.namelist())
        require(len(names) == len(package.namelist()) and not package.testzip(), "invalid ZIP or duplicate part")
        types = ET.fromstring(package.read("[Content_Types].xml"))
        defaults, overrides = set(), set()
        for entry in types:
            require(entry.get("ContentType"), "empty content type")
            if "PartName" in entry.attrib:
                name = unquote(entry.attrib["PartName"].lstrip("/"))
                require(name in names and name not in overrides, f"missing or duplicate override {name}")
                overrides.add(name)
            else:
                ext = entry.attrib["Extension"]
                require(ext not in defaults, f"duplicate default {ext}")
                defaults.add(ext)

        for name in sorted(names):
            if name.endswith("/") or name == "[Content_Types].xml":
                continue
            require(name in overrides or name.rsplit(".", 1)[-1] in defaults, f"no content type for {name}")
            data = package.read(name)
            if name.endswith(".xlsx"):
                check(io.BytesIO(data), f"{label}/{name}")
            if not name.endswith((".xml", ".rels")):
                continue
            root = ET.fromstring(data)
            ids = set()
            if name.endswith(".rels"):
                base = posixpath.dirname(posixpath.dirname(name))
                for rel in root:
                    rid = rel.attrib["Id"]
                    require(rid not in ids, f"duplicate {rid} in {name}")
                    ids.add(rid)
                    if rel.get("TargetMode") != "External":
                        target = posixpath.normpath(posixpath.join(base, unquote(rel.attrib["Target"]))).lstrip("/")
                        require(target in names, f"{name} points to missing {target}")
                continue

            sheets = set()
            refs = set()
            for node in root.iter():
                tag = node.tag.rsplit("}", 1)[-1]
                if tag in ("docPr", "cNvPr", "sheet", "sldId", "sldMasterId", "sldLayoutId", "bookmarkStart"):
                    ident = (tag, node.get("id") or node.get("sheetId") or node.get("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}id"))
                    require(ident[1] is not None and ident not in ids, f"missing or duplicate {ident} in {name}")
                    ids.add(ident)
                if tag == "sheet":
                    sheet = node.attrib["name"]
                    require(0 < len(sheet) <= 31 and not re.search(r"[:\\/?*\[\]]|^'|'$", sheet)
                            and sheet.casefold() not in sheets, f"invalid worksheet name {sheet}")
                    sheets.add(sheet.casefold())
                if tag == "c" and node.find("{*}f") is not None:
                    require(node.findtext("{*}v") not in (None, ""), f"missing formula cache {name} {node.get('r')}")
                if tag in ("numRef", "strRef") and node.find("{*}f") is not None:
                    require(node.find("{*}numCache") is not None or node.find("{*}strCache") is not None, f"missing chart cache {name}")
                refs.update(v for k, v in node.attrib.items() if "/relationships}" in k and v)
            if refs:
                folder, file = posixpath.split(name)
                rels = ET.fromstring(package.read(posixpath.join(folder, "_rels", file + ".rels")))
                missing = refs - {e.attrib["Id"] for e in rels}
                require(not missing, f"unresolved references {missing} in {name}")


if __name__ == "__main__":
    paths = [p for arg in sys.argv[1:] for p in ([Path(arg)] if Path(arg).is_file() else sorted(Path(arg).glob("*")))
             if p.suffix.lower() in {".xlsx", ".pptx", ".docx"} and not p.name.startswith("~$")]
    if not paths:
        sys.exit("Pass an Office file or a directory of generated samples.")
    errors = []
    for path in paths:
        try:
            check(path, path.name)
        except (ValueError, KeyError, ET.ParseError, zipfile.BadZipFile) as error:
            errors.append(f"{path.name}: {error}")
    if errors:
        sys.exit("\n".join(errors))
    print(f"Checked {len(paths)} Office files including embedded workbooks.")
