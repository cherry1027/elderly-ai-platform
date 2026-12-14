import { inspectImage } from '../src/photos/imageLimits';
function png(width:number,height:number,animated=false) {
  const bytes=new Uint8Array(animated?57:45),v=new DataView(bytes.buffer);
  bytes.set([137,80,78,71,13,10,26,10]);v.setUint32(8,13);bytes.set([73,72,68,82],12);v.setUint32(16,width);v.setUint32(20,height);
  bytes.set(animated?[97,99,84,76]:[73,69,78,68],37);
  if(animated) bytes.set([73,69,78,68],49);
  return bytes;
}
it('bounds PNG dimensions before decode and rejects animation and corruption',()=>{
  expect(inspectImage(png(6000,4000),'image/png')).toEqual({width:6000,height:4000});
  expect(()=>inspectImage(png(6001,4000),'image/png')).toThrow();
  expect(()=>inspectImage(png(100,100,true),'image/png')).toThrow();
  expect(()=>inspectImage(png(100,100).slice(0,30),'image/png')).toThrow();
});
it('reads JPEG dimensions without accepting renamed HEIC',()=>{
  const bytes=new Uint8Array([255,216,255,192,0,8,8,0,10,0,20,0,255,217]);
  expect(inspectImage(bytes,'image/jpeg')).toEqual({width:20,height:10});
  expect(()=>inspectImage(bytes,'image/heic')).toThrow();
  expect(()=>inspectImage(new Uint8Array([0,0,0,24,102,116,121,112]),'image/jpeg')).toThrow();
});
