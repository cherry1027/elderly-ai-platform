"""Bounded upload parsing and metadata-free, fixed-size JPEG preparation."""
import asyncio
from dataclasses import dataclass
import hashlib
from io import BytesIO
import warnings

from PIL import Image, ImageOps, UnidentifiedImageError
from python_multipart.multipart import parse_options_header
from starlette.datastructures import UploadFile
from starlette.formparsers import MultiPartException
from starlette.requests import ClientDisconnect

from app.core.errors import APIError
from app.services.audio_upload import BoundedMultipartParser, close_multipart_form

MAX_PHOTO_BYTES=10*1024*1024
MAX_PHOTO_REQUEST_BYTES=MAX_PHOTO_BYTES+16_384
MAX_STORED_BYTES=5*1024*1024
MAX_PIXELS=24_000_000


def invalid_photo():
    return APIError(422,'PHOTO_INVALID','Choose a valid, nonempty JPEG or PNG photo.')


@dataclass(frozen=True)
class PreparedPhoto:
    data: bytes
    width: int
    height: int
    sha256: str
    original_sha256: str


def prepare_photo(raw: bytes) -> PreparedPhoto:
    if not raw: raise invalid_photo()
    if len(raw)>MAX_PHOTO_BYTES:
        raise APIError(413,'PHOTO_TOO_LARGE','Photos must not exceed 10 MiB and 24 megapixels.')
    try:
        with warnings.catch_warnings():
            warnings.simplefilter('error',Image.DecompressionBombWarning)
            with Image.open(BytesIO(raw),formats=['JPEG','PNG']) as source:
                if source.format not in {'JPEG','PNG'} or getattr(source,'n_frames',1)!=1:
                    raise APIError(415,'PHOTO_FORMAT_UNSUPPORTED','Use a still JPEG or PNG photo. Convert HEIC before uploading.')
                if not 1<=source.width*source.height<=MAX_PIXELS:
                    raise APIError(413,'PHOTO_TOO_LARGE','Photos must not exceed 10 MiB and 24 megapixels.')
                source.load()
                # Downsample before making orientation/copy buffers to avoid
                # keeping several full-resolution images in a small API host.
                source.thumbnail((2048,2048),Image.Resampling.LANCZOS)
                oriented=ImageOps.exif_transpose(source)
                # Rebuild pixels into a fresh image: no original EXIF, GPS,
                # comment, filename, ICC profile or PNG text can survive.
                clean=Image.new('RGB',oriented.size,(255,255,255))
                if oriented.mode in {'RGBA','LA'} or 'transparency' in oriented.info:
                    rgba=oriented.convert('RGBA')
                    clean.paste(rgba,mask=rgba.getchannel('A'))
                    rgba.close()
                else:
                    rgb=oriented.convert('RGB')
                    clean.paste(rgb)
                    rgb.close()
                output=BytesIO()
                clean.save(output,format='JPEG',quality=85,optimize=False)
                data=output.getvalue()
                width,height=clean.size
                clean.close();oriented.close()
        if not data or len(data)>MAX_STORED_BYTES: raise invalid_photo()
        return PreparedPhoto(data,width,height,hashlib.sha256(data).hexdigest(),hashlib.sha256(raw).hexdigest())
    except (Image.DecompressionBombWarning,Image.DecompressionBombError):
        raise APIError(413,'PHOTO_TOO_LARGE','Photos must not exceed 10 MiB and 24 megapixels.') from None
    except UnidentifiedImageError:
        raise APIError(415,'PHOTO_FORMAT_UNSUPPORTED','Use a still JPEG or PNG photo. Convert HEIC before uploading.') from None
    except (OSError,ValueError,SyntaxError,EOFError,OverflowError):
        raise invalid_photo() from None


async def prepare_without_abandoning(raw):
    """Keep the caller's upload slot until even a cancelled decoder has joined."""
    worker=asyncio.create_task(asyncio.to_thread(prepare_photo,raw))
    try:
        return await asyncio.shield(worker)
    except asyncio.CancelledError:
        while not worker.done():
            try: await asyncio.shield(worker)
            except asyncio.CancelledError: continue
            except Exception: break
        try: worker.result()
        except Exception: pass
        raise


async def read_photo(request):
    content_type,options=parse_options_header(request.headers.get('content-type',''))
    if content_type!=b'multipart/form-data':
        raise APIError(415,'UNSUPPORTED_MEDIA_TYPE','Use multipart/form-data with one photo.')
    boundary=options.get(b'boundary',b'')
    if not boundary or len(boundary)>200: raise invalid_photo()
    lengths=request.headers.getlist('content-length')
    if lengths and (len(lengths)!=1 or not lengths[0].isascii() or not lengths[0].isdigit()): raise invalid_photo()
    if lengths and int(lengths[0])>MAX_PHOTO_REQUEST_BYTES:
        raise APIError(413,'PHOTO_TOO_LARGE','Photos must not exceed 10 MiB.')
    async def bounded():
        count=0
        async for chunk in request.stream():
            count+=len(chunk)
            if count>MAX_PHOTO_REQUEST_BYTES:
                raise APIError(413,'PHOTO_TOO_LARGE','Photos must not exceed 10 MiB.')
            yield chunk
    parser=BoundedMultipartParser(request.headers,bounded(),max_files=1,max_fields=2,max_part_size=4096)
    form=None
    try:
        async with asyncio.timeout(30):
            form=await parser.parse()
            names=[key for key,_ in form.multi_items()]
            if len(names)!=len(set(names)) or 'file' not in names or set(names)-{'file','caption','include_in_pdf'}:
                raise invalid_photo()
            file=form['file']
            if not isinstance(file,UploadFile): raise invalid_photo()
            if file.content_type not in {None,'image/jpeg','image/png','application/octet-stream'}:
                raise APIError(415,'PHOTO_FORMAT_UNSUPPORTED','Use a still JPEG or PNG photo. Convert HEIC before uploading.')
            caption=form.get('caption','')
            include=form.get('include_in_pdf','true')
            if not isinstance(caption,str) or len(caption)>500 or include not in {'true','false'}:
                raise APIError(422,'VALIDATION_ERROR','Use a caption up to 500 characters and a true/false PDF choice.')
            if '\0' in caption:raise invalid_photo()
            caption.encode('utf-8')
            if not file.size: raise invalid_photo()
            if file.size>MAX_PHOTO_BYTES:
                raise APIError(413,'PHOTO_TOO_LARGE','Photos must not exceed 10 MiB.')
            data=bytearray()
            while chunk:=await file.read(64*1024):
                data.extend(chunk)
                if len(data)>MAX_PHOTO_BYTES:
                    raise APIError(413,'PHOTO_TOO_LARGE','Photos must not exceed 10 MiB.')
        return bytes(data),caption,include=='true'
    except TimeoutError:
        raise APIError(408,'PHOTO_UPLOAD_TIMEOUT','The photo upload timed out.') from None
    except (MultiPartException,ClientDisconnect,ValueError):
        raise invalid_photo() from None
    finally:
        try:
            if form is not None: await close_multipart_form(form)
        finally:
            # A streaming limit/cancellation can occur before FormData exists.
            # Close incomplete spools too (same pinned Starlette parser contract).
            for spool in parser._files_to_close_on_error: spool.close()
