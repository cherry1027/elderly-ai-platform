import { inspectImage } from './imageLimits';
/** Local browser decoding only; no external conversion service or persistent cache. */
export async function preparePhoto(file: Blob): Promise<Blob> {
  if (!['image/jpeg', 'image/png'].includes(file.type)) throw new Error('format');
  if (!file.size || file.size > 10 * 1024 * 1024) throw new Error('size');
  const bytes = new Uint8Array(await file.arrayBuffer());
  try { inspectImage(bytes,file.type); } finally { bytes.fill(0); }
  const bitmap = await createImageBitmap(file);
  try {
    if (!bitmap.width || !bitmap.height || bitmap.width * bitmap.height > 24_000_000) throw new Error('size');
    return file;
  } finally { bitmap.close(); }
}
/** Fixture normalization only. Production upload uses the original accepted file. */
export async function fixtureJpeg(file: Blob) {
  const bitmap = await createImageBitmap(await preparePhoto(file));
  try {
    const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d'); if (!context) throw new Error('decode');
    context.fillStyle = '#ffffff'; context.fillRect(0,0,canvas.width,canvas.height); context.drawImage(bitmap,0,0,canvas.width,canvas.height);
    const blob = await new Promise<Blob>((resolve,reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error('decode')), 'image/jpeg', 0.85));
    if (blob.size > 5242880) throw new Error('size');
    return {blob, width: canvas.width, height: canvas.height};
  } finally { bitmap.close(); }
}
