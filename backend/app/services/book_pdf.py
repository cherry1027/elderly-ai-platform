"""Render an ordered combined story as one private, readable A5 document."""

from io import BytesIO

from reportlab.lib.pagesizes import A5
from reportlab.lib.units import mm
from reportlab.pdfgen.canvas import Canvas
from reportlab.platypus import HRFlowable, PageBreak, Paragraph, SimpleDocTemplate, Spacer

from app.core.errors import APIError
from app.core.story_limits import MAX_SAVED_STORY_CHARACTERS
from app.services.pdf_export import (
    MAX_PDF_BYTES, MAX_TITLE_LENGTH, PdfDocument, _COPPER, _CREAM, _MUTED_INK,
    _REGULAR_FONT, _RENDER_LOCK, _SAGE, _ensure_fonts, _invalid_request,
    _paragraph_text, _render_failed, _safe_filename, _styles, _validate_text,
)


MAX_BOOK_PAGES = 360
MAX_BOOK_SECTION_CHARACTERS = MAX_SAVED_STORY_CHARACTERS + 400


class BookPdfRenderer:
    def render(self, *, title, language, chapters):
        with _RENDER_LOCK:
            _ensure_fonts()
            if language not in {"en", "sv"} or not 4 <= len(chapters) <= 5:
                raise _invalid_request()
            self._validate_title(title)
            words = {
                "en": ("MEMY", "A personal life story", "Chapter", "Page"),
                "sv": ("MEMY", "En personlig livsberättelse", "Kapitel", "Sida"),
            }[language]
            stories = self._flowables(title, chapters, words)
            output = BytesIO()
            document = SimpleDocTemplate(
                output, pagesize=A5, leftMargin=23 * mm, rightMargin=23 * mm,
                topMargin=22 * mm, bottomMargin=23 * mm, title=title, author="Memy",
                subject=words[1],
            )

            def canvas_for(*args, **kwargs):
                kwargs.update(invariant=1, pageCompression=1)
                return Canvas(*args, **kwargs)

            def decorate(canvas, _document):
                index = canvas.getPageNumber()
                if index > MAX_BOOK_PAGES:
                    raise _render_failed()
                width, height = A5
                canvas.saveState()
                canvas.setFillColor(_CREAM)
                canvas.rect(0, 0, width, height, stroke=0, fill=1)
                if index > 1:
                    canvas.setStrokeColor(_SAGE)
                    canvas.setLineWidth(0.65)
                    canvas.line(23 * mm, height - 13 * mm, width - 23 * mm, height - 13 * mm)
                    canvas.setFillColor(_MUTED_INK)
                    canvas.setFont(_REGULAR_FONT, 10.5)
                    canvas.drawCentredString(width / 2, 11 * mm, f"{words[3]} {index - 1}")
                canvas.restoreState()

            try:
                document.build(stories, onFirstPage=decorate, onLaterPages=decorate, canvasmaker=canvas_for)
                data = output.getvalue()
            except APIError:
                raise
            except Exception:
                raise _render_failed() from None
            if not data.startswith(b"%PDF-") or len(data) > MAX_PDF_BYTES:
                raise _render_failed()
            return PdfDocument(data, document.page, _safe_filename(title, 1, 1))

    @staticmethod
    def _validate_title(title):
        if not isinstance(title, str) or not 1 <= len(title) <= MAX_TITLE_LENGTH or title.strip() != title:
            raise _invalid_request()
        _validate_text(title, allow_newlines=False)

    def _flowables(self, title, chapters, words):
        styles = _styles(len(title))
        stories = [
            Spacer(1, 28 * mm),
            Paragraph(words[0], styles["brand"]),
            HRFlowable(width="28%", thickness=1.5, color=_COPPER, hAlign="CENTER", spaceAfter=18),
            Paragraph(_paragraph_text(title), styles["cover_title"]),
            Paragraph(words[1], styles["cover_subtitle"]),
        ]
        for index, (chapter_title, paragraphs) in enumerate(chapters, 1):
            self._validate_title(chapter_title)
            if (not paragraphs or any(not isinstance(p, str) or not p.strip() for p in paragraphs)
                or sum(len(p) for p in paragraphs) + (len(paragraphs) - 1) * 2 > MAX_BOOK_SECTION_CHARACTERS):
                raise _invalid_request()
            stories.extend([
                PageBreak(),
                Paragraph(f"{words[2]} {index}", styles["chapter"]),
                Paragraph(_paragraph_text(chapter_title), styles["title"]),
            ])
            for text in paragraphs:
                text = text.replace("\r\n", "\n").replace("\r", "\n").replace("\t", " ")
                _validate_text(text, allow_newlines=True)
                stories.append(Paragraph(_paragraph_text(text), styles["body"]))
        return stories
