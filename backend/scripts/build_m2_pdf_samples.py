"""Synthetic photo PDF fixtures only. No user photographs, keys or network."""
import argparse
from io import BytesIO
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from PIL import Image, ImageDraw  # noqa: E402
from app.services.photo_pdf import PhotoPdfRenderer, PdfPhoto  # noqa: E402
from scripts.build_pdf_samples import ENGLISH_SAMPLE, SWEDISH_SAMPLE  # noqa: E402


def illustration(portrait=False):
    size = (600, 900) if portrait else (1000, 620)
    picture = Image.new('RGB', size, '#e4eadc')
    pen = ImageDraw.Draw(picture)
    w, h = size
    pen.ellipse((w*.65, h*.08, w*.88, h*.31), fill='#e9b46b')
    pen.polygon([(0,h*.6),(w*.3,h*.3),(w*.7,h*.72),(w,h*.44),(w,h),(0,h)], fill='#9aac8a')
    pen.rectangle((0,h*.72,w,h), fill='#648575')
    pen.rectangle((w*.15,h*.69,w*.5,h*.77), fill='#bb8765')
    pen.rectangle((w*.18,h*.77,w*.21,h*.9), fill='#6d604c')
    pen.rectangle((w*.44,h*.77,w*.47,h*.9), fill='#6d604c')
    output = BytesIO()
    picture.save(output, format='JPEG', quality=85)
    picture.close()
    return output.getvalue(), *size


def build_samples(destination):
    destination.mkdir(parents=True, exist_ok=True)
    landscape = illustration()
    portrait = illustration(True)
    paths = []
    for language, title, text, captions in (
        ('en', 'Sunday in our garden', ENGLISH_SAMPLE,
         ('Synthetic landscape illustration - a quiet afternoon by the water.',
          'Synthetic portrait illustration - the bench where we shared our stories.')),
        ('sv', 'Söndagar i vår trädgård', SWEDISH_SAMPLE,
         ('Syntetisk landskapsbild - en stilla eftermiddag vid sjön.',
          'Syntetisk stående bild - bänken där vi berättade våra historier.')),
    ):
        photos = tuple(PdfPhoto(raw, caption, w, h) for (raw, w, h), caption in zip((landscape, portrait), captions))
        result = PhotoPdfRenderer().render(title=title, content=text, language=language,
            draft_version=1, draft_revision=1, photos=photos)
        path = destination / f'memy-m2-photo-sample-{language}.pdf'
        path.write_bytes(result.data)
        paths.append(path)
    return paths


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    for path in build_samples(parser.parse_args().output):
        print(path.name)
