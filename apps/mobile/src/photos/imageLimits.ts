/** Inspect bounded headers before decoding to reject oversized/animated inputs. */
export function inspectImage(bytes: Uint8Array, type: string) {
  const size = (width: number, height: number) => {
    if (!width || !height || width * height > 24_000_000) throw new Error('size');
    return {width,height};
  };
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if (type === 'image/png') {
    if(bytes.length<33 || bytes.slice(0,8).join(',')!=='137,80,78,71,13,10,26,10' || view.getUint32(8)!==13 ||
      String.fromCharCode(...bytes.slice(12,16))!=='IHDR') throw new Error('format');
    const dimensions=size(view.getUint32(16),view.getUint32(20));
    let offset=8,ended=false;
    while(offset+12<=bytes.length) {
      const length=view.getUint32(offset),name=String.fromCharCode(...bytes.slice(offset+4,offset+8));
      if(length>bytes.length-offset-12 || name==='acTL') throw new Error('format');
      offset+=12+length;
      if(name==='IEND'){ended=true;break;}
    }
    if(!ended) throw new Error('format');
    return dimensions;
  }
  if(type!=='image/jpeg' || bytes[0]!==255 || bytes[1]!==216) throw new Error('format');
  let offset=2;
  while(offset+4<=bytes.length) {
    if(bytes[offset++]!==255) throw new Error('format');
    while(bytes[offset]===255) offset++;
    const marker=bytes[offset++];
    if(marker===217 || marker===218) break;
    const length=view.getUint16(offset);
    if(length<2 || offset+length>bytes.length) throw new Error('format');
    if(marker===226 && String.fromCharCode(...bytes.slice(offset+2,offset+6))==='MPF\0') throw new Error('format');
    if([192,193,194].includes(marker)) {
      if(length<8) throw new Error('format');
      return size(view.getUint16(offset+5),view.getUint16(offset+3));
    }
    offset+=length;
  }
  throw new Error('format');
}
