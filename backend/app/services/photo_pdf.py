"""Bounded, deterministic photo appendix; bytes only, never paths or remote URLs."""
from dataclasses import dataclass
from io import BytesIO
import warnings

from PIL import Image as PillowImage
from reportlab.lib.units import mm
from reportlab.platypus import Image, KeepTogether, PageBreak, Paragraph, Spacer

from app.services.pdf_export import (
    RealPdfRenderer, _invalid_request, _paragraph_text, _styles, _validate_text,
)


@dataclass(frozen=True)
class PdfPhoto:
    data: bytes
    caption: str
    width: int
    height: int


def compact_image(photo: PdfPhoto) -> tuple[bytes, int, int]:
    if (not isinstance(photo, PdfPhoto) or type(photo.data) is not bytes
        or not 1 <= len(photo.data) <= 5242880
        or type(photo.width) is not int or type(photo.height) is not int
        or not 1 <= photo.width <= 2048 or not 1 <= photo.height <= 2048
        or not isinstance(photo.caption, str) or len(photo.caption) > 500):
        raise _invalid_request()
    _validate_text(photo.caption, allow_newlines=True)
    try:
        with warnings.catch_warnings():
            warnings.simplefilter('error', PillowImage.DecompressionBombWarning)
            with PillowImage.open(BytesIO(photo.data)) as image:
                if image.format != 'JPEG' or image.size != (photo.width, photo.height) or getattr(image, 'n_frames', 1) != 1:
                    raise ValueError
                image.load()
                image.thumbnail((1024, 1024), PillowImage.Resampling.LANCZOS)
                clean = PillowImage.new('RGB', image.size, 'white')
                clean.paste(image)
                try:
                    for _ in range(5):
                        output = BytesIO()
                        clean.save(output, format='JPEG', quality=75, optimize=False, progressive=False)
                        data = output.getvalue()
                        if len(data) <= 150000:
                            return data, clean.width, clean.height
                        clean.thumbnail((max(1, clean.width * 3 // 4), max(1, clean.height * 3 // 4)), PillowImage.Resampling.LANCZOS)
                finally:
                    clean.close()
    except Exception:
        raise _invalid_request() from None
    raise _invalid_request()


class PhotoPdfRenderer(RealPdfRenderer):
    renderer_version = 'memy_real_photo_pdf_v1'

    def photo_flowables(self, photos, language):
        if type(photos) is not tuple or len(photos) > 10:
            raise _invalid_request()
        if not photos:
            return []
        styles = _styles(30)
        flowables = [PageBreak(), Paragraph('Bilder från min berättelse' if language == 'sv' else 'Pictures from my story', styles['title'])]
        for photo in photos:
            data, width, height = compact_image(photo)
            # Fit portrait/landscape images without distortion, leaving space for
            # even a 500-character caption together with its image on A5.
            caption = Paragraph(_paragraph_text(photo.caption), styles['metadata']) if photo.caption else None
            caption_height = caption.wrap(96 * mm, 450)[1] if caption else 0
            scale = min(96 * mm / width, min(79 * mm, max(20, 342 - caption_height)) / height)
            picture = Image(BytesIO(data), width=width * scale, height=height * scale)
            picture.hAlign = 'CENTER'
            parts = [picture, Spacer(1, 4 * mm)]
            if caption:
                parts.append(caption)
            parts.append(Spacer(1, 9 * mm))
            flowables.append(KeepTogether(parts))
        return flowables
