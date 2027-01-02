import logging
import re
from pathlib import Path

from docx import Document as DocxDocument

from app.services.book_parser import BookParser
from app.services.epub_html import epub_chapter_sections, outermost_level_one
from app.services.pdf_parser import parse_pdf
from app.services.source_bundle import parse_bundle
from app.services.source_text import gutenberg_body, read_source_text
from app.services.universal_parser import UniversalParser, markdown_sections
from app.types import ParsedDocument, Section

# Highlight/note header: "- Your Highlight on page X | Added on Date"
_RE_KINDLE_HEADER = re.compile(
    r"^-\s+Your\s+(Highlight|Note|Bookmark)\s+.*\|\s+Added\s+on\s+(.+)$",
    re.IGNORECASE,
)

logger = logging.getLogger(__name__)

# Shared instances (stateless)
_book_parser = BookParser()
_universal_parser = UniversalParser()


class DocumentParser:
    """
    General document parser.

    Uses a tiered approach:
    1. UniversalParser (signature discovery for books, scripts, papers, chat)
    2. BookParser (legacy regex families for classic books)
    3. Heuristic fallbacks (font-size, paragraph splits)
    """

    def parse(self, file_path: Path, format: str) -> ParsedDocument:
        # By storage, not `format`: a bundle keeps the format a reader shows it in (#433).
        if file_path.is_dir():
            return parse_bundle(file_path)
        fmt = format.lower()
        if fmt == "pdf":
            return parse_pdf(file_path, _book_parser)
        elif fmt == "docx":
            return self._parse_docx(file_path)
        elif fmt == "txt":
            return self._parse_txt(file_path)
        elif fmt in ("md", "markdown"):
            return self._parse_md(file_path)
        elif fmt == "epub":
            return self._parse_epub(file_path)
        else:
            raise ValueError(f"Unsupported format: {format}")

    # ------------------------------------------------------------------
    # DOCX
    # ------------------------------------------------------------------

    def _parse_docx(self, file_path: Path) -> ParsedDocument:
        # Try UniversalParser first
        result = _universal_parser.parse(file_path, "docx")
        if result is not None:
            return result

        # Try BookParser next
        result = _book_parser.parse(file_path, "docx")
        if result is not None:
            return result

        # Fallback: Word heading styles only
        doc = DocxDocument(str(file_path))
        sections: list[Section] = []
        raw_parts: list[str] = []
        current_heading = "Introduction"
        current_level = 1
        current_texts: list[str] = []

        def flush_section(next_heading: str, next_level: int) -> None:
            nonlocal current_heading, current_level, current_texts
            text = "\n".join(current_texts).strip()
            if text:
                sections.append(
                    Section(
                        heading=current_heading,
                        level=current_level,
                        text=text,
                        page_start=0,
                        page_end=0,
                    )
                )
            current_heading = next_heading
            current_level = next_level
            current_texts = []

        for para in doc.paragraphs:
            style_name = para.style.name if para.style else ""
            text = para.text.strip()
            if not text:
                continue
            if re.match(r"Heading\s+([1-3])", style_name):
                match = re.match(r"Heading\s+(\d+)", style_name)
                level = int(match.group(1)) if match else 1
                flush_section(text, level)
            else:
                current_texts.append(text)
                raw_parts.append(text)

        flush_section("_end", 0)

        raw_text = "\n".join(raw_parts)
        word_count = len(raw_text.split())
        title = file_path.stem
        return ParsedDocument(
            title=title,
            format="docx",
            pages=0,
            word_count=word_count,
            sections=sections,
            raw_text=raw_text,
        )

    # ------------------------------------------------------------------
    # TXT
    # ------------------------------------------------------------------

    def _parse_txt(self, file_path: Path) -> ParsedDocument:
        # Try BookParser first (legacy regex families for classic books)
        result = _book_parser.parse(file_path, "txt")
        if result is not None:
            return result

        # Try UniversalParser next (signature discovery)
        result = _universal_parser.parse(file_path, "txt")
        if result is not None:
            return result

        # Fallback: paragraph-split (for unstructured text files).
        # The heading stays empty (I-30): a paragraph split out of unstructured
        # text has no label the source authored, and "Section 3" is a fabricated
        # one. An empty heading is the signal that the source gave none, so
        # `sectionTitle()` can derive a navigable label for the contents panel
        # while nothing else presents it as the author's words. This went
        # unnoticed while retrieval carried no headings at all; now that a
        # citation names its section, an invented one would be printed under
        # "Source" beside a real quote.
        text = gutenberg_body(read_source_text(file_path))
        paragraphs = [p.strip() for p in re.split(r"\n\s*\n", text) if p.strip()]
        sections = [
            Section(
                heading="",
                level=1,
                text=para,
                page_start=0,
                page_end=0,
            )
            for para in paragraphs
        ]
        word_count = len(text.split())
        title = file_path.stem
        return ParsedDocument(
            title=title,
            format="txt",
            pages=0,
            word_count=word_count,
            sections=sections,
            raw_text=text,
        )

    # ------------------------------------------------------------------
    # Markdown
    # ------------------------------------------------------------------

    def _parse_md(self, file_path: Path) -> ParsedDocument:
        # Try UniversalParser first
        result = _universal_parser.parse(file_path, "md")
        if result is not None:
            return result

        # Try BookParser first (markdown-it token-based with min-chapter guard)
        result = _book_parser.parse(file_path, "md")
        if result is not None:
            return result

        # Fallback: the same split without the chapter minimum guard
        text = file_path.read_text(encoding="utf-8")
        sections = markdown_sections(text)

        word_count = len(text.split())
        title = file_path.stem
        return ParsedDocument(
            title=title,
            format="md",
            pages=0,
            word_count=word_count,
            sections=sections,
            raw_text=text,
        )

    # ------------------------------------------------------------------
    # EPUB
    # ------------------------------------------------------------------

    def _parse_epub(self, file_path: Path) -> ParsedDocument:
        """Extract chapters from an EPUB file using ebooklib."""
        import ebooklib  # noqa: PLC0415
        from ebooklib import epub  # noqa: PLC0415

        book = epub.read_epub(str(file_path), options={"ignore_ncx": True})

        # Derive title from metadata or filename
        title_meta = book.get_metadata("DC", "title")
        title = title_meta[0][0] if title_meta else file_path.stem.replace("_", " ").title()

        sections: list[Section] = []
        raw_parts: list[str] = []

        for item in book.get_items_of_type(ebooklib.ITEM_DOCUMENT):
            item_name = item.get_name()
            # Skip navigation/toc documents
            if any(k in item_name.lower() for k in ("nav", "toc", "ncx")):
                continue

            raw_html = item.get_content().decode("utf-8", errors="replace")
            fallback = Path(item_name).stem.replace("_", " ").replace("-", " ").title()
            chapter = epub_chapter_sections(raw_html, fallback)
            sections.extend(chapter)
            raw_parts.extend(s.text for s in chapter)

        if not sections:
            # Fallback: treat entire content as one section
            logger.warning("_parse_epub: no usable chapters found in %s", file_path)
            full_text = " ".join(raw_parts) if raw_parts else ""
            sections = [
                Section(
                    heading="Content",
                    level=1,
                    text=full_text or "(empty)",
                    page_start=0,
                    page_end=0,
                )
            ]

        sections = outermost_level_one(sections)
        raw_text = "\n\n".join(raw_parts)
        word_count = len(raw_text.split())
        logger.info(
            "_parse_epub: %d sections, %d words from %s",
            len(sections),
            word_count,
            file_path,
        )
        return ParsedDocument(
            title=title,
            format="epub",
            pages=0,
            word_count=word_count,
            sections=sections,
            raw_text=raw_text,
        )

    # ------------------------------------------------------------------
    # Kindle My Clippings.txt
    # ------------------------------------------------------------------

    @staticmethod
    def parse_kindle_clippings(text: str) -> list[ParsedDocument]:
        """Parse a Kindle My Clippings.txt file into one ParsedDocument per book.

        Returns a list of ParsedDocument objects, one per book title found.
        Each section in the document is one highlight (with date as heading).
        """
        books: dict[str, list[Section]] = {}
        for entry in re.split(r"^==========[ \t]*$", text, flags=re.MULTILINE):
            highlight = _kindle_highlight(entry)
            if highlight is not None:
                title, section = highlight
                books.setdefault(title, []).append(section)

        documents: list[ParsedDocument] = []
        for title, sections in books.items():
            raw_text = "\n\n".join(s.text for s in sections)
            documents.append(
                ParsedDocument(
                    title=title,
                    format="txt",
                    pages=0,
                    word_count=len(raw_text.split()),
                    sections=sections,
                    raw_text=raw_text,
                )
            )

        logger.info("parse_kindle_clippings: found %d books", len(documents))
        return documents


def _kindle_highlight(entry: str) -> tuple[str, Section] | None:
    """(book title, its highlight) from one clipping; None when it holds no highlighted text."""
    lines = [ln.strip() for ln in entry.strip().splitlines() if ln.strip()]
    if not lines:
        return None
    # "Title (Author Name)" -> "Title"
    title = re.sub(r"\s*\([^)]*\)\s*$", "", lines[0]).strip()
    header = next((i for i, ln in enumerate(lines) if i and _RE_KINDLE_HEADER.match(ln)), None)
    if not title or header is None or not lines[header + 1 :]:
        return None
    added = re.search(r"Added on (.+)$", lines[header])
    heading = f"Highlight ({added.group(1).strip()})" if added else "Highlight"
    text = " ".join(lines[header + 1 :])
    return title, Section(heading=heading, level=1, text=text, page_start=0, page_end=0)
