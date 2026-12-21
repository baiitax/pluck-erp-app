#!/usr/bin/env python3
"""
Render the Master System Operations Manual.

    python3 scripts/manual/render_manual.py

Reads the assembled Markdown that `scripts/generate-master-operations-manual.ts`
writes to `docs/manuals/_manual.body.html` (already HTML, one big string) plus
the front-matter fragments, and produces:

    docs/manuals/Pluck_Agro_ERP_Complete_Master_Operations_Manual.pdf
    docs/manual-assets/manual.html          (the HTML the PDF is printed from)

The chapter Markdown is converted in the TypeScript generator with a small
hand-rolled renderer because the app has no Markdown dependency; this script
owns only the page furniture (cover, document control, TOC) and the WeasyPrint
print step.  Metadata + PDF outline are stamped with PyMuPDF afterwards.
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
ASSETS = ROOT / "docs" / "manual-assets"
MANUALS = ROOT / "docs" / "manuals"
BODY = MANUALS / "_manual.body.html"
FRONT = MANUALS / "_manual.front.html"
OUT_HTML = ASSETS / "manual.html"
OUT_PDF = MANUALS / "Pluck_Agro_ERP_Complete_Master_Operations_Manual.pdf"

# Chapter number + title, mirroring CHAPTERS in the TypeScript generator.
CHAPTER_RANGE: list[tuple[int, str]] = [
    (1, "System Overview & The Operating Model"),
    (2, "Roles, Access Matrix & Credentials Directory"),
    (3, "Authentication, Governance & The Lock System"),
    (4, "Executive Suite & CFO Control Center"),
    (5, "Gum Arabic Procurement, Milling & Blind Counts"),
    (6, "Commercial Sales, Export Dossier & Logistics"),
    (7, "Treasury, Bank Mandates, Expenses & Payables"),
    (8, "Poultry Operations & The CFO Farm House"),
    (9, "QuickBooks-Grade Accounting & Statement-Centric Bank Feeds"),
    (10, "Human Resources, Piece-Rate & Statutory Payroll"),
    (11, "The Formula Compendium"),
    (12, "Troubleshooting, Guardrails & Per-Role Checklists"),
]


def optimise_figures() -> dict[str, str]:
    """Down-scale the 1.5x PNG captures to print-ready JPEGs for the PDF.

    The PNGs are the canonical capture artefacts (sharp, lossless, 2160px
    wide). For a 174mm-wide A4 figure column that is roughly 315 DPI — more
    than print needs and it bloats the PDF to >40 MB. This derives a JPEG at
    1500px wide (~220 DPI) in a `print/` folder and returns {png -> jpg} so the
    HTML used for printing can point at the lighter copy. The PNGs are never
    modified.
    """
    from PIL import Image

    src_dir = ASSETS / "screenshots"
    out_dir = ASSETS / "print"
    out_dir.mkdir(exist_ok=True)
    mapping: dict[str, str] = {}
    for png in sorted(src_dir.glob("*.png")):
        jpg = out_dir / (png.stem + ".jpg")
        if not jpg.exists() or jpg.stat().st_mtime < png.stat().st_mtime:
            im = Image.open(png).convert("RGB")
            if im.width > 1500:
                h = round(im.height * 1500 / im.width)
                im = im.resize((1500, h), Image.LANCZOS)
            im.save(jpg, "JPEG", quality=84, optimize=True, progressive=True)
        mapping[f"screenshots/{png.name}"] = f"print/{jpg.name}"
    return mapping


def build_html() -> str:
    body = BODY.read_text(encoding="utf-8")
    for png, jpg in optimise_figures().items():
        body = body.replace(f'src="{png}"', f'src="{jpg}"')
    front = FRONT.read_text(encoding="utf-8")
    css = (ASSETS / "manual.css").read_text(encoding="utf-8")
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Pluck Agro ERP — Master System Operations Manual</title>
<meta name="author" content="Pluck Agro Allied Limited">
<meta name="description" content="Master System Operations Manual — Pluck Agro ERP">
<style>
{css}
</style>
</head>
<body>
{front}
{body}
</body>
</html>
"""


def outline(pdf_path: Path) -> int:
    """Stamp metadata and a one-level chapter outline.

    Each chapter head carries an invisible marker `@@CH:chN@@` in the rendered
    HTML (styled white-on-white at 1pt). WeasyPrint keeps the text in the PDF,
    so we can find each chapter's *true* start page by searching for the marker
    — which appears exactly once per chapter and never in the table of contents.
    """
    import pymupdf

    doc = pymupdf.open(pdf_path)

    doc.set_metadata(
        {
            "title": "Pluck Agro ERP — Master System Operations Manual",
            "author": "Pluck Agro Allied Limited",
            "subject": "Master System Operations Manual v1.0 — 12 chapters",
            "keywords": "Pluck Agro, ERP, manual, operations, IAS 2, AVCO, payroll, HR",
            "creator": "Pluck Agro ERP docs pipeline",
            "producer": "WeasyPrint + PyMuPDF",
        }
    )

    page_count = doc.page_count
    page_texts = []
    for i in range(page_count):
        page_texts.append(re.sub(r"\s+", "", doc.load_page(i).get_text()))

    toc: list[list] = [[1, "Cover", 1]]
    for num, title in CHAPTER_RANGE:
        marker = f"@@CH:ch{num}@@"
        found = None
        for i in range(page_count):
            if marker in page_texts[i]:
                found = i
                break
        if found is None:
            continue
        toc.append([1, f"Chapter {num} — {title}", found + 1])

    doc.set_toc(toc)
    doc.saveIncr()
    doc.close()
    return len(toc)


def main() -> int:
    if not BODY.exists():
        print("✗ run scripts/generate-master-operations-manual.ts first", file=sys.stderr)
        return 1

    html = build_html()
    OUT_HTML.write_text(html, encoding="utf-8")
    print(f"· HTML written → {OUT_HTML.relative_to(ROOT)} ({len(html)/1024:.0f} KB)")

    cmd = [
        "weasyprint",
        str(OUT_HTML),
        str(OUT_PDF),
        "--base-url",
        str(ASSETS),
        "--optimize-images",
        "--jpeg-quality",
        "88",
    ]
    print("· weasyprint:", " ".join(cmd[1:]))
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0:
        print(res.stdout[-4000:])
        print(res.stderr[-4000:], file=sys.stderr)
        return res.returncode
    if res.stderr.strip():
        # WeasyPrint warnings are useful but not fatal.
        for line in res.stderr.strip().splitlines()[:30]:
            print("  !", line)

    import fitz

    d = fitz.open(OUT_PDF)
    print(f"✓ PDF written → {OUT_PDF.relative_to(ROOT)} · {d.page_count} pages · {OUT_PDF.stat().st_size/1048576:.1f} MB")
    d.close()

    n = outline(OUT_PDF)
    print(f"✓ outline stamped · {n} chapter bookmarks")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
