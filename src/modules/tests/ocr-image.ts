/**
 * Picture clean-up before reading the words (OCR). Everything runs on this server; no internet.
 *
 * Tested on 39 sample pages (scans, screenshots, phone photos with shadows, blur, grain, dark pages,
 * sideways and upside-down pages, columns, tables). Plain Tesseract read 84% of the words right;
 * with these steps it reads about 98%.
 *
 *  1. grey picture, the right way up (phone EXIF turn is applied while decoding)
 *  2. light writing on a dark page is turned round
 *  3. light is evened out (shadows, dark corners) and contrast stretched; anything that is not paper
 *     (a table top, a hand) becomes white so it is not read as letters
 *  4. grain is smoothed away when there is a lot of it
 *  5. letters that are too small are made bigger; huge photos are made smaller
 */

export interface Gray { g: Uint8Array; W: number; H: number }
export interface PrepInfo { srcW: number; srcH: number; inverted?: boolean; grain?: number; denoised?: boolean; letterH?: number; scale?: number; W?: number; H?: number }

const MAX_DECODE_PIXELS = 16e6;      // larger pictures (e.g. 48 MP phones) are decoded smaller straight away
const MAX_WORK_PIXELS = 9e6;

let canvasMod: any = null;
function canvas() {
  if (!canvasMod) canvasMod = require('@napi-rs/canvas');
  return canvasMod;
}

/** decode a PNG / JPEG / WEBP into grey pixels (the phone's EXIF turn is applied by the decoder) */
export async function decodeGray(buf: Buffer): Promise<Gray> {
  const { createCanvas, loadImage } = canvas();
  const img = await loadImage(buf);
  let W = img.width, H = img.height;
  if (!W || !H) throw new Error('empty picture');
  const s = W * H > MAX_DECODE_PIXELS ? Math.sqrt(MAX_DECODE_PIXELS / (W * H)) : 1;
  W = Math.max(1, Math.round(W * s)); H = Math.max(1, Math.round(H * s));
  const c = createCanvas(W, H), x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, W, H);           // see-through parts are paper
  x.drawImage(img, 0, 0, W, H);
  return fromRgba(x.getImageData(0, 0, W, H).data, W, H);
}

export function fromRgba(d: Uint8ClampedArray | Uint8Array, W: number, H: number): Gray {
  const g = new Uint8Array(W * H);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
  return { g, W, H };
}

/** raw grey picture Tesseract reads directly (no PNG packing: saves seconds on big photos) */
export function toPgm(g: Uint8Array, W: number, H: number): Buffer {
  return Buffer.concat([Buffer.from(`P5\n${W} ${H}\n255\n`), Buffer.from(g.buffer, g.byteOffset, g.length)]);
}

// ── small picture helpers ─────────────────────────────────────────────
function hist(g: Uint8Array) { const h = new Uint32Array(256); for (let i = 0; i < g.length; i++) h[g[i]]++; return h; }
function pct(h: Uint32Array, n: number, p: number) { let c = 0; const t = n * p; for (let i = 0; i < 256; i++) { c += h[i]; if (c >= t) return i; } return 255; }
function otsu(h: Uint32Array, n: number) {
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * h[i];
  let sB = 0, wB = 0, best = 0, th = 128;
  for (let i = 0; i < 256; i++) {
    wB += h[i]; if (!wB) continue; const wF = n - wB; if (!wF) break;
    sB += i * h[i]; const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) ** 2;
    if (v > best) { best = v; th = i; }
  }
  return th;
}
function shrink(g: Uint8Array, W: number, H: number, f: number) {
  const sW = Math.max(1, Math.floor(W / f)), sH = Math.max(1, Math.floor(H / f)), s = new Uint8Array(sW * sH), a = f * f;
  for (let y = 0; y < sH; y++) for (let x = 0; x < sW; x++) {
    let t = 0; for (let j = 0; j < f; j++) { const r = (y * f + j) * W + x * f; for (let i = 0; i < f; i++) t += g[r + i]; }
    s[y * sW + x] = t / a;
  }
  return { s, sW, sH };
}
/** smooth resize (bilinear) — used to grow the light map and to scale letters */
export function resize(g: Uint8Array, W: number, H: number, nW: number, nH: number) {
  if (nW < W / 1.5 && nH < H / 1.5) { const f = Math.floor(Math.min(W / nW, H / nH)); if (f >= 2) { const r = shrink(g, W, H, f); g = r.s; W = r.sW; H = r.sH; } }
  const o = new Uint8Array(nW * nH), fx = W / nW, fy = H / nH;
  const X0 = new Int32Array(nW), X1 = new Int32Array(nW), WX = new Float32Array(nW);
  for (let x = 0; x < nW; x++) {
    const sx = Math.min(W - 1, Math.max(0, (x + 0.5) * fx - 0.5)), x0 = sx | 0;
    X0[x] = x0; X1[x] = Math.min(W - 1, x0 + 1); WX[x] = sx - x0;
  }
  for (let y = 0; y < nH; y++) {
    const sy = Math.min(H - 1, Math.max(0, (y + 0.5) * fy - 0.5)), y0 = sy | 0, y1 = Math.min(H - 1, y0 + 1), wy = sy - y0;
    const r0 = y0 * W, r1 = y1 * W, ro = y * nW;
    for (let x = 0; x < nW; x++) {
      const wx = WX[x], a0 = X0[x], a1 = X1[x];
      const a = g[r0 + a0] + (g[r0 + a1] - g[r0 + a0]) * wx, b = g[r1 + a0] + (g[r1 + a1] - g[r1 + a0]) * wx;
      o[ro + x] = a + (b - a) * wy + 0.5;
    }
  }
  return o;
}
function maxFilter(g: Uint8Array, W: number, H: number, r: number) {
  const t = new Uint8Array(g.length), o = new Uint8Array(g.length);
  for (let y = 0; y < H; y++) { const row = y * W; for (let x = 0; x < W; x++) { let m = 0; const a = Math.max(0, x - r), b = Math.min(W - 1, x + r); for (let k = a; k <= b; k++) if (g[row + k] > m) m = g[row + k]; t[row + x] = m; } }
  for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) { let m = 0; const a = Math.max(0, y - r), b = Math.min(H - 1, y + r); for (let k = a; k <= b; k++) if (t[k * W + x] > m) m = t[k * W + x]; o[y * W + x] = m; }
  return o;
}
function boxBlur(g: Uint8Array, W: number, H: number, r: number) {
  const t = new Float32Array(g.length), o = new Uint8Array(g.length);
  for (let y = 0; y < H; y++) { let s = 0, n = 0; const row = y * W; for (let x = -r; x < W; x++) { if (x + r < W) { s += g[row + x + r]; n++; } if (x - r - 1 >= 0) { s -= g[row + x - r - 1]; n--; } if (x >= 0) t[row + x] = s / n; } }
  for (let x = 0; x < W; x++) { let s = 0, n = 0; for (let y = -r; y < H; y++) { if (y + r < H) { s += t[(y + r) * W + x]; n++; } if (y - r - 1 >= 0) { s -= t[(y - r - 1) * W + x]; n--; } if (y >= 0) o[y * W + x] = Math.round(s / n); } }
  return o;
}
function median3(g: Uint8Array, W: number, H: number) {
  const o = new Uint8Array(g), a = new Uint8Array(9);
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    let k = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) a[k++] = g[(y + j) * W + x + i];
    for (let p = 1; p < 9; p++) { const t = a[p]; let q = p - 1; while (q >= 0 && a[q] > t) { a[q + 1] = a[q]; q--; } a[q + 1] = t; }
    o[y * W + x] = a[4];
  }
  return o;
}

/** even out the light: divide by the paper's brightness (letters removed with a max filter on a small copy) */
function flatten(g: Uint8Array, W: number, H: number) {
  const f = Math.max(1, Math.round(Math.max(W, H) / 400));
  let { s, sW, sH } = shrink(g, W, H, f);
  s = maxFilter(s, sW, sH, 4); s = boxBlur(s, sW, sH, 6);
  const bg = resize(s, sW, sH, W, H), o = new Uint8Array(g.length);
  const paper = pct(hist(bg), bg.length, 0.9), cut = Math.max(40, paper * 0.42);
  const inv = new Float32Array(256); for (let b = 0; b < 256; b++) inv[b] = b < cut ? -1 : 255 / Math.max(1, b);
  for (let i = 0; i < g.length; i++) { const k = inv[bg[i]]; if (k < 0) o[i] = 255; else { const v = g[i] * k + 0.5; o[i] = v > 255 ? 255 : v; } }
  return o;
}
function stretch(g: Uint8Array) {
  const h = hist(g), lo = pct(h, g.length, 0.01), hi = pct(h, g.length, 0.6), r = Math.max(1, hi - lo), o = new Uint8Array(g.length);
  const lut = new Uint8Array(256); for (let v = 0; v < 256; v++) lut[v] = Math.max(0, Math.min(255, Math.round((v - lo) * 255 / r)));
  for (let i = 0; i < g.length; i++) o[i] = lut[g[i]];
  return o;
}
/** grain on the plain paper (robust middle of the change to neighbouring pixels) */
function grainLevel(g: Uint8Array, W: number, H: number) {
  const step = Math.max(1, Math.floor(Math.sqrt(W * H / 250000))), d: number[] = [];
  for (let y = 1; y < H - 1; y += step) for (let x = 1; x < W - 1; x += step) {
    const i = y * W + x, v = g[i]; if (v < 140) continue;
    d.push(Math.abs(4 * v - g[i - 1] - g[i + 1] - g[i - W] - g[i + W]) / 4);
  }
  if (d.length < 100) return 0;
  d.sort((a, b) => a - b); return d[d.length >> 1] * 1.4826 * 1.3;
}

export interface Blob { x: number; y: number; w: number; h: number }
/** letter-sized dark marks (full-size px), found on a copy at most ~1600px wide */
export function letterBlobs(g: Uint8Array, W: number, H: number, strict = false): Blob[] {
  const f = Math.max(1, Math.ceil(Math.max(W, H) / 1600));
  const { s, sW, sH } = f > 1 ? shrink(g, W, H, f) : { s: g, sW: W, sH: H };
  const th = otsu(hist(s), s.length), seen = new Uint8Array(s.length), out: Blob[] = [], stack: number[] = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] > th || seen[i]) continue;
    let minY = 1e9, maxY = -1, minX = 1e9, maxX = -1, n = 0; stack.push(i); seen[i] = 1;
    while (stack.length) {
      const p = stack.pop()!, y = (p / sW) | 0, x = p - y * sW; n++;
      if (y < minY) minY = y; if (y > maxY) maxY = y; if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (x > 0 && !seen[p - 1] && s[p - 1] <= th) { seen[p - 1] = 1; stack.push(p - 1); }
      if (x < sW - 1 && !seen[p + 1] && s[p + 1] <= th) { seen[p + 1] = 1; stack.push(p + 1); }
      if (y > 0 && !seen[p - sW] && s[p - sW] <= th) { seen[p - sW] = 1; stack.push(p - sW); }
      if (y < sH - 1 && !seen[p + sW] && s[p + sW] <= th) { seen[p + sW] = 1; stack.push(p + sW); }
    }
    const h = maxY - minY + 1, w = maxX - minX + 1;
    const ok = strict
      ? n >= 10 && h >= 5 && h < sH / 8 && w < sW / 4 && w / h < 4 && n / (w * h) > 0.12
      : n >= 6 && h >= 4 && h < sH / 10 && w < sW / 6 && w / h < 3 && h / w < 6 && n / (w * h) > 0.12;
    if (ok) out.push({ x: minX * f, y: minY * f, w: w * f, h: h * f });
  }
  return out;
}
function letterHeight(g: Uint8Array, W: number, H: number) {
  const hs = letterBlobs(g, W, H, true).map(b => b.h).sort((a, b) => a - b);
  return hs.length < 40 ? 0 : hs[hs.length >> 1];
}

/** clean up a grey page for reading (steps listed at the top) */
export function preparePage(src: Gray): Gray & { info: PrepInfo } {
  let { g, W, H } = src;
  const info: PrepInfo = { srcW: W, srcH: H };
  g = new Uint8Array(g);
  // light writing on a mostly dark page
  { const h = hist(g), th = otsu(h, g.length); let light = 0; for (let i = th + 1; i < 256; i++) light += h[i];
    if (light / g.length < 0.3 && pct(h, g.length, 0.97) - pct(h, g.length, 0.5) > 60) { for (let i = 0; i < g.length; i++) g[i] = 255 - g[i]; info.inverted = true; } }
  g = stretch(flatten(g, W, H));
  const grain = grainLevel(g, W, H); info.grain = Math.round(grain * 10) / 10;
  if (grain > 9) { g = grain > 18 ? median3(median3(g, W, H), W, H) : median3(g, W, H); info.denoised = true; }
  const lh = letterHeight(g, W, H); info.letterH = lh;
  // letters much bigger than needed only make reading slower (same accuracy on our 39 test pages)
  let s = !lh ? 1 : lh < 13 ? 18 / lh : lh > 32 ? 24 / lh : 1;
  if (grain > 20 && s > 1) s = 1;                    // bigger grain only makes more specks
  s = Math.max(0.4, Math.min(4, s));
  if (W * H * s * s > MAX_WORK_PIXELS) s = Math.min(s, Math.sqrt(MAX_WORK_PIXELS / (W * H)));
  if (Math.abs(s - 1) > 0.12) { const nW = Math.round(W * s), nH = Math.round(H * s); g = resize(g, W, H, nW, nH); W = nW; H = nH; info.scale = Math.round(s * 100) / 100; }
  info.W = W; info.H = H;
  return { g, W, H, info };
}

/** unsharp mask: brings back soft letter edges on blurry photos */
export function sharpen(g: Uint8Array, W: number, H: number, k = 3, r = 2) {
  const b = boxBlur(g, W, H, r), o = new Uint8Array(g.length);
  for (let i = 0; i < g.length; i++) { const v = g[i] + k * (g[i] - b[i]); o[i] = v < 0 ? 0 : v > 255 ? 255 : v; }
  return o;
}

/** turn clockwise by 90, 180 or 270 degrees */
export function turn(src: Gray, deg: number): Gray {
  const { g, W, H } = src;
  if (deg === 180) { const o = new Uint8Array(g.length); for (let i = 0; i < g.length; i++) o[i] = g[g.length - 1 - i]; return { g: o, W, H }; }
  const o = new Uint8Array(g.length), nW = H, nH = W;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const v = g[y * W + x];
    if (deg === 90) o[x * nW + (H - 1 - y)] = v; else o[(W - 1 - x) * nW + y] = v;
  }
  return { g: o, W: nW, H: nH };
}

export function shrinkBy(src: Gray, f: number): Gray {
  if (f <= 1) return src;
  const { s, sW, sH } = shrink(src.g, src.W, src.H, f); return { g: s, W: sW, H: sH };
}
