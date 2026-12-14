import { PreviewUrls } from '../src/photos/previewUrls';
it('revokes previews on replacement and scope disposal, blocking late completions',()=>{
  const create=jest.fn().mockReturnValueOnce('blob:first').mockReturnValueOnce('blob:second'),revoke=jest.fn();
  const urls=new PreviewUrls(create,revoke),blob=new Blob(['fictional']);
  expect(urls.replace(blob)).toBe('blob:first');expect(urls.replace(blob)).toBe('blob:second');
  expect(revoke).toHaveBeenCalledWith('blob:first');urls.dispose();urls.dispose();
  expect(revoke.mock.calls).toEqual([['blob:first'],['blob:second']]);
  expect(urls.replace(blob)).toBe('');expect(create).toHaveBeenCalledTimes(2);
});
