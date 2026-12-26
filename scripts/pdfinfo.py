#!/usr/bin/env python3
"""Emit JSON metadata for a PDF and render its first page as a JPEG cover.

Usage: python3 scripts/pdfinfo.py <input.pdf> <cover-out.jpg>

Prints: {"title": "...", "authors": ["..."], "pages": N, "cover": true|false}

Metadata is taken from the PDF when sensible, otherwise derived from the
"书名-作者.pdf" filename convention. The first page is rendered as a cover
(480px wide JPEG).
"""
import json
import os
import sys
import unicodedata


def clean(s):
    return " ".join(str(s or "").replace("\ufffd", "").split())


def looks_like_text(s):
    """Reject mojibake metadata (e.g. 'wVó’wý¡b+b¢Š9\\x00)cJ...')."""
    if not s or len(s) > 120:
        return False
    bad = 0
    for ch in s:
        o = ord(ch)
        if ch in " \t":
            continue
        if o < 32 or o == 0x7F or unicodedata.category(ch).startswith("C"):
            return False
        if o < 128:
            continue
        if 0x4E00 <= o <= 0x9FFF or 0x3000 <= o <= 0x303F or 0xFF00 <= o <= 0xFFEF:
            continue
        if ch in "·•—–‘’“”…《》〈〉、，。！？；：（）〔〕【】":
            continue
        bad += 1
    return bad <= max(0, len(s) // 10)


def from_filename(name):
    base = os.path.splitext(os.path.basename(name))[0]
    if "-" in base:
        title, author = base.rsplit("-", 1)
        return title.strip(), [a.strip() for a in author.split("&") if a.strip()]
    return base.strip(), []


def main():
    if len(sys.argv) < 3:
        print("usage: pdfinfo.py <input.pdf> <cover-out.jpg>", file=sys.stderr)
        return 2
    pdf, cover_out = sys.argv[1], sys.argv[2]
    try:
        import pymupdf
    except Exception:
        import fitz as pymupdf

    doc = pymupdf.open(pdf)
    m = doc.metadata or {}
    title = clean(m.get("title"))
    author = clean(m.get("author"))

    fname_title, fname_authors = from_filename(pdf)
    if not looks_like_text(title):
        title = ""
    if title == "":
        title = fname_title or "Untitled"
    if not looks_like_text(author):
        author = ""
    authors = [a for a in (author.replace(";", ",").replace("，", ",").split(",") if author else []) if a.strip()]
    if not authors:
        authors = fname_authors

    cover_ok = False
    try:
        if doc.page_count > 0:
            page = doc[0]
            w = page.rect.width or 1
            zoom = 480.0 / w
            pix = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=False)
            pix.save(cover_out, output="jpg", jpg_quality=82)
            cover_ok = os.path.exists(cover_out) and os.path.getsize(cover_out) > 0
    except Exception as e:  # cover failure must not fail the build
        print("pdfinfo: cover render failed: %s" % e, file=sys.stderr)

    print(json.dumps({
        "title": title,
        "authors": authors,
        "pages": doc.page_count,
        "cover": cover_ok,
    }, ensure_ascii=False))
    doc.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
