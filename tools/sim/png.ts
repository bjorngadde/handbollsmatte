// A minimal line / dot rasteriser and PNG writer for the pose strips (no dependencies).
import { deflateSync } from 'node:zlib';

export type RGB = [number, number, number];
export class Canvas {
  readonly data: Uint8Array;
  constructor(readonly w: number, readonly h: number, bg: RGB = [255, 255, 255]) { this.data = new Uint8Array(w * h * 3); for (let i = 0; i < w * h; i++) this.data.set(bg, i * 3); }
  dot(x: number, y: number, r: number, c: RGB) {
    for (let j = Math.floor(y - r); j <= y + r; j++) for (let i = Math.floor(x - r); i <= x + r; i++)
      if (i >= 0 && j >= 0 && i < this.w && j < this.h && (i - x) ** 2 + (j - y) ** 2 <= r * r) this.data.set(c, (j * this.w + i) * 3);
  }
  line(x0: number, y0: number, x1: number, y1: number, r: number, c: RGB) {
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
    for (let i = 0; i <= n; i++) this.dot(x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n, r, c);
  }
  png(): Buffer {
    const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
    const chunk = (type: string, body: Buffer) => {
      const b = Buffer.concat([Buffer.from(type), body]), len = Buffer.alloc(4), crc = Buffer.alloc(4);
      let c = 0xffffffff; for (const v of b) c = crcT[(c ^ v) & 255] ^ (c >>> 8);
      len.writeUInt32BE(body.length); crc.writeUInt32BE((c ^ 0xffffffff) >>> 0);
      return Buffer.concat([len, b, crc]);
    };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(this.w, 0); ihdr.writeUInt32BE(this.h, 4); ihdr[8] = 8; ihdr[9] = 2;
    const raw = Buffer.alloc((this.w * 3 + 1) * this.h);
    for (let y = 0; y < this.h; y++) raw.set(this.data.subarray(y * this.w * 3, (y + 1) * this.w * 3), y * (this.w * 3 + 1) + 1);
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  }
}
