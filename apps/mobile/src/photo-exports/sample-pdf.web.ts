/** Minimal local demonstration renderer. Production PDF rendering stays server-side.
 * Only sample data; Latin-1/Swedish text, image appendix, no external assets. */
export async function samplePhotoPdf(title:string,content:string,photos:{caption:string;blob:Blob}[],options:{include_title_page:boolean;include_page_numbers:boolean}) {
  const encode=(s:string)=>{if(Array.from(s).some(c=>c.codePointAt(0)!>255))throw new Error('PDF_UNSUPPORTED_CHARACTER');return Uint8Array.from(s,c=>c.charCodeAt(0));};
  const escape=(s:string)=>s.replace(/([\\()])/g,'\\$1').replace(/[\r\n]/g,' ');
  const objects:Uint8Array[]=[];
  const add=(s:string|Uint8Array)=>{objects.push(typeof s==='string'?encode(s):s);return objects.length;};
  const join=(chunks:Uint8Array[])=>{const out=new Uint8Array(chunks.reduce((n,b)=>n+b.length,0));let at=0;for(const c of chunks){out.set(c,at);at+=c.length;}return out;};
  const stream=(bytes:Uint8Array,extra='')=>join([encode(`<< /Length ${bytes.length} ${extra} >>\nstream\n`),bytes,encode('\nendstream')]);
  add('');add('');const font=add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const pages:number[]=[];
  const lines=(text:string,width=68)=>text.split('\n').flatMap(line=>line.length?Array.from({length:Math.ceil(line.length/width)},(_,i)=>line.slice(i*width,(i+1)*width)):['']);
  const page=(text:string[],image?:{id:number;width:number;height:number})=>{
    const number=pages.length+1;
    let commands='BT /F1 14 Tf 48 790 Td 19 TL '+text.map((s,i)=>`${i?'T* ':''}(${escape(s)}) Tj`).join('\n')+' ET\n';
    if(image){const scale=Math.min(480/image.width,440/image.height);commands+=`q ${image.width*scale} 0 0 ${image.height*scale} 48 220 cm /Im Do Q\n`;}
    if(options.include_page_numbers)commands+=`BT /F1 11 Tf 290 30 Td (${number}) Tj ET`;
    const drawing=add(stream(encode(commands)));
    pages.push(add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${font} 0 R >> ${image?`/XObject << /Im ${image.id} 0 R >>`:''} >> /Contents ${drawing} 0 R >>`));
  };
  if(options.include_title_page)page([title,'','Memy - fictional local demonstration']);
  const story=lines(content);for(let i=0;i<story.length;i+=36)page(story.slice(i,i+36));
  for(const photo of photos){
    const bitmap=await createImageBitmap(photo.blob);
    try{
      const scale=Math.min(1,1000/Math.max(bitmap.width,bitmap.height)),canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
      const context=canvas.getContext('2d');if(!context)throw new Error('PDF_INVALID_REQUEST');context.drawImage(bitmap,0,0,canvas.width,canvas.height);
      let blob:Blob|null=null;for(const quality of [.8,.6,.4,.2]){blob=await new Promise<Blob|null>(r=>canvas.toBlob(r,'image/jpeg',quality));if(blob&&blob.size<=150000)break;}
      if(!blob||blob.size>150000)throw new Error('PDF_INVALID_REQUEST');
      const bytes=new Uint8Array(await blob.arrayBuffer()),id=add(stream(bytes,`/Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`));
      page(lines(photo.caption),{id,width:canvas.width,height:canvas.height});
    }finally{bitmap.close();}
  }
  objects[0]=encode('<< /Type /Catalog /Pages 2 0 R >>');objects[1]=encode(`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map(n=>`${n} 0 R`).join(' ')}] >>`);
  const chunks=[encode('%PDF-1.4\n')],offsets=[0];let length=chunks[0].length;
  objects.forEach((obj,i)=>{offsets.push(length);const block=join([encode(`${i+1} 0 obj\n`),obj,encode('\nendobj\n')]);chunks.push(block);length+=block.length;});
  chunks.push(encode(`xref\n0 ${objects.length+1}\n0000000000 65535 f \n${offsets.slice(1).map(n=>`${String(n).padStart(10,'0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length+1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`));
  const bytes=join(chunks);if(bytes.length>2000000||pages.length>100)throw new Error('PDF_INVALID_REQUEST');return {bytes,pageCount:pages.length};
}
