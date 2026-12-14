/** One private view's URLs. Late completions cannot recreate disposed previews. */
export class PreviewUrls {
  private url = ''; private disposed = false;
  constructor(private create = (blob: Blob) => URL.createObjectURL(blob), private revoke = (url: string) => URL.revokeObjectURL(url)) {}
  replace(blob: Blob) {
    if (this.disposed) return '';
    if (this.url) this.revoke(this.url);
    this.url = this.create(blob); return this.url;
  }
  dispose() { this.disposed = true; if(this.url) this.revoke(this.url); this.url = ''; }
}
