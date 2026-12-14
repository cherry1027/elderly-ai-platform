import { apiBackoff } from '../src/api/backoff';
import { createPassageFixture } from '../src/passages/fixture';
import { createPhotoClient } from '../src/photos/client';
import { createPhotoFixture } from '../src/photos/fixture.web';
import { fixtureJpeg, preparePhoto } from '../src/photos/prepare.web';
jest.mock('../src/photos/prepare.web',()=>({fixtureJpeg:jest.fn(),preparePhoto:jest.fn()}));
const scope=createPassageFixture().scope;
const jpeg=new Blob([new Uint8Array([255,216,255,217])],{type:'image/jpeg'});
const key=(n:number)=>`30000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
beforeEach(()=>{apiBackoff.clear();jest.mocked(fixtureJpeg).mockResolvedValue({blob:jpeg,width:1,height:1});});
it('pages six saved images through the client and reads current caption/removal state',async()=>{
  const f=createPhotoFixture(scope.projectId),c=createPhotoClient({mode:'offline-fixture',request:f.request});
  const photos=[];for(let i=1;i<=6;i++) photos.push(await c.upload(scope,key(i),jpeg,`Sample ${i}`,false));
  const first=await c.list(scope);expect(first.items).toHaveLength(5);expect(first.next_cursor).toBeTruthy();
  await c.update(scope,key(7),photos[5],'Åsa 🚣',true);
  const second=await c.list(scope,first.next_cursor);expect(second.items).toHaveLength(1);expect(second.items[0].caption).toBe('Åsa 🚣');expect(second.items[0].version).toBe(2);
  expect(new Set([...first.items,...second.items].map(p=>p.photo_id)).size).toBe(6);
  await c.remove(scope,key(8),second.items[0]);expect((await c.list(scope)).items).toHaveLength(5);
  await expect(c.content(scope,second.items[0])).rejects.toThrow();
});
it('uses runtime multipart boundary and rejects stale updates',async()=>{
  const f=createPhotoFixture(scope.projectId),transport=jest.fn(f.request),c=createPhotoClient({mode:'offline-fixture',request:transport});
  const p=await c.upload(scope,key(1),jpeg,'',false);
  expect(new Headers(transport.mock.calls[0][1]?.headers).has('Content-Type')).toBe(false);
  await c.update(scope,key(2),p,'new',false);await expect(c.update(scope,key(3),p,'stale',true)).rejects.toMatchObject({code:'M2_VERSION_CONFLICT'});
});
it('rejects HEIC, empty and oversized input before transport',async()=>{
  const request=jest.fn(),c=createPhotoClient({mode:'offline-fixture',request});
  for(const file of [new Blob(['x'],{type:'image/heic'}),new Blob([],{type:'image/png'}),new Blob([new Uint8Array(10485761)],{type:'image/jpeg'})]) {
    await expect(c.upload(scope,key(1),file,'',false)).rejects.toThrow();
  }
  expect(request).not.toHaveBeenCalled();expect(preparePhoto).not.toHaveBeenCalled();
});
