import { BadRequestException, Logger, ServiceUnavailableException } from '@nestjs/common';
import * as path from 'path';
import type { Extracted, PageRead } from './text-extract.service';
import { Gray, decodeGray, fromRgba, letterBlobs, preparePage, sharpen, shrinkBy, toPgm, turn } from './ocr-image';

/**
 * Reads the words out of a lesson PDF or a photo of a page, on this server, with no internet:
 * - a typed PDF: the text is read straight from the file (fast, exact);
 * - a scanned PDF page or a photo: the picture is cleaned up (see ocr-image.ts), turned the right
 *   way up, and read with Tesseract 7 (English "best" model). Blurry pages get a second, sharpened
 *   read; parts Tesseract skipped (tables, labels) get a second look.
 * One page is read at a time so a busy school does not slow the server down.
 */
const esm = new Function('s', 'return import(s)') as (s: string) => Promise<any>;
const MAX_PAGES = 5;
const PAGE_TIMEOUT_MS = 60_000;
// the helper process is stopped when idle (by the server); workers inside it are also recycled
const READERS = Math.max(1, Math.min(3, Number(process.env.OCR_READERS) || (require('os').cpus().length >= 8 ? 3 : require('os').cpus().length >= 4 ? 2 : 1)));
const RECYCLE_AFTER = 40;           // fresh workers now and then keep memory steady
const IDLE_STOP_MS = Number(process.env.OCR_IDLE_STOP_MS) || 5 * 60_000;    // readers use ~400 MB; stop them when nobody has uploaded for a while
const BLOCK_PSM = '6';              // one block of text: best for photos of a page
const LAYOUT_PSM = '3';             // full page layout: used for very grainy pictures
const SPARSE_PSM = '11';            // scattered words: the second look at skipped parts


let english: Set<string> | null = null;
/**
 * Words read from a picture that are not English words (and not names or numbers) are almost always
 * misread ("mubkiply" for "multiply"). They are shown to the teacher to check, and questions are not
 * built on sentences that contain them. Word list: an-array-of-english-words (275,000 words, MIT,
 * British spellings included), loaded once inside the helper.
 */
export function doubtfulWords(text: string): string[] {
  if (!text) return [];
  if (!english) { try { english = new Set<string>(require('an-array-of-english-words')); } catch { return []; } }
  const out = new Set<string>();
  for (const m of text.matchAll(/[A-Za-z][A-Za-z'’-]*[A-Za-z]/g)) {
    const raw = m[0];
    if (/^[A-Z]/.test(raw)) continue;                                   // names, places, sentence starts
    for (const part of raw.toLowerCase().replace(/['’]s$/, '').split('-')) {
      const w = part.replace(/['’]/g, '');
      if (w.length < 3 || english.has(w)) continue;
      if (english.has(w.replace(/(s|es|ed|ing|ly)$/, ''))) continue;   // plural / past forms
      out.add(w);
    }
    if (out.size >= 200) break;
  }
  return [...out];
}

/** does the reading; runs inside the helper process (see ocr-child.ts) */
export class OcrEngine {
  private readonly log = new Logger('TextExtract');
  private pdfjs: any = null;
  private engs: (Promise<any> | null)[] = [];
  private slots: number[] = Array.from({ length: READERS }, (_, i) => READERS - 1 - i);
  private waiting: ((slot: number) => void)[] = [];
  private osd: Promise<any> | null = null;
  private jobs = 0;
  private busy = 0;
  private idleTimer: any = null;

  async close() { clearTimeout(this.idleTimer); await this.stopWorkers(); }

  private idleLater() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => { if (!this.busy) this.stopWorkers().catch(() => undefined); }, IDLE_STOP_MS);
    this.idleTimer.unref?.();
  }

  /** the reading tools are installed with `npm install`; say so plainly if they are missing */
  private need(mod: string) {
    try { return require(mod); } catch (e: any) {
      if (e?.code === 'MODULE_NOT_FOUND') {
        this.log.error(`${mod} is not installed. Run "npm install" in the backend folder.`);
        throw new ServiceUnavailableException('Reading PDFs and photos is not set up on this server yet. Ask the administrator to run "npm install" in the backend folder and restart it.');
      }
      throw e;
    }
  }
  private dataDir(pkg: string) {
    try { return path.dirname(require.resolve(pkg)); } catch { this.need(pkg.split('/').slice(0, 2).join('/')); return ''; }
  }

  private async pdf() {
    if (!this.pdfjs) {
      this.need('pdfjs-dist/package.json');
      this.pdfjs = await esm('pdfjs-dist/legacy/build/pdf.mjs');
    }
    return this.pdfjs;
  }

  private cacheDir() { return path.join(process.env.UPLOAD_DIR || path.join(process.cwd(), 'uploads'), '.ocr-cache'); }

  /** reader number `slot` (several pages are read at the same time on computers with more cores) */
  private engWorker(slot = 0) {
    if (!this.engs[slot]) {
      const { createWorker } = this.need('tesseract.js');
      const langPath = this.dataDir('@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz');
      this.engs[slot] = (async () => {
        const w = await createWorker('eng', 1, { langPath, gzip: true, cachePath: this.cacheDir() });
        await w.setParameters({ user_defined_dpi: '300', tessedit_pageseg_mode: BLOCK_PSM });
        return w;
      })().catch(e => { this.engs[slot] = null; throw e; });
    }
    return this.engs[slot]!;
  }
  /** get the reader and direction checker ready before the first upload arrives */
  async warm() {
    await Promise.all([this.engWorker(0), this.osdWorker()]);
    this.idleLater();
  }
  /** a second, small worker that only works out which way up the page is */
  private osdWorker() {
    if (!this.osd) {
      const { createWorker } = this.need('tesseract.js');
      const langPath = this.dataDir('@tesseract.js-data/osd/4.0.0_best_int/osd.traineddata.gz');
      this.osd = createWorker('osd', 0, { langPath, gzip: true, legacyCore: true, legacyLang: true, cachePath: this.cacheDir() })
        .catch((e: any) => { this.osd = null; throw e; });
    }
    return this.osd;
  }
  private async stopWorkers() {
    const ws = [...this.engs, this.osd]; this.engs = []; this.osd = null;
    for (const w of ws) if (w) { try { await (await w).terminate(); } catch { /* already gone */ } }
  }
  private async stopReader(slot: number) {
    const w = this.engs[slot]; this.engs[slot] = null;
    if (w) { try { await (await w).terminate(); } catch { /* already gone */ } }
  }
  /** a free reader number, or wait for one */
  private acquire(): Promise<number> {
    const free = this.slots.pop();
    return free !== undefined ? Promise.resolve(free) : new Promise(res => this.waiting.push(res));
  }
  private release(slot: number) { const w = this.waiting.shift(); if (w) w(slot); else this.slots.push(slot); }

  /** run a page on a free reader (up to READERS at once), with a time limit; a stuck reader is replaced */
  private async queue<T>(job: (slot: number) => Promise<T>): Promise<T> {
    clearTimeout(this.idleTimer);
    const slot = await this.acquire();
    let timer: any;
    this.busy++;
    try {
      return await Promise.race([
        job(slot),
        new Promise<T>((_, rej) => { timer = setTimeout(() => rej(new BadRequestException('Reading this page took too long. Try a clearer photo or fewer pages.')), PAGE_TIMEOUT_MS); }),
      ]);
    } catch (e) {
      await this.stopReader(slot);
      throw e;
    } finally {
      clearTimeout(timer);
      this.busy--;
      if (++this.jobs % RECYCLE_AFTER === 0 && !this.busy) await this.stopWorkers();
      this.release(slot);
      if (!this.busy) this.idleLater();
    }
  }

  /** read one page picture (already grey) */
  private readPicture(src: Gray): Promise<{ text: string; confidence: number; turned?: number; sharpened?: boolean; ms?: Record<string, number> }> {
    return this.queue(async (slot) => {
      const ms: Record<string, number> = {}; let t0 = Date.now();
      const lap = (k: string) => { const n = Date.now(); ms[k] = (ms[k] || 0) + n - t0; t0 = n; };
      let { g, W, H, info } = preparePage(src); lap('clean');
      let turned: number | undefined;
      // which way up is it? checked while the page is being read (full size reads this best; very big pages shrunk a little)
      const lh = (info.letterH || 20) * (info.scale || 1);
      const f = W * H > 6e6 ? Math.max(1, Math.min(Math.floor(lh / 16), Math.ceil(Math.sqrt(W * H / 6e6)))) : 1;
      const small = shrinkBy({ g, W, H }, f);
      const direction = (async () => {
        try {
          const r = await (await this.osdWorker()).detect(toPgm(small.g, small.W, small.H));
          return { deg: Number(r?.data?.orientation_degrees) || 0, conf: Number(r?.data?.orientation_confidence) || 0 };
        } catch (e: any) {
          if (e instanceof ServiceUnavailableException) throw e;
          this.log.warn(`page direction check skipped: ${e?.message || e}`);   // reading still goes on
          return { deg: 0, conf: 0 };
        }
      })();

      const eng = await this.engWorker(slot); lap('startReader');
      const psm = (info.grain || 0) > 25 ? LAYOUT_PSM : BLOCK_PSM;
      const read = async (img: Uint8Array, mode = psm) => {
        if (mode !== BLOCK_PSM) await eng.setParameters({ tessedit_pageseg_mode: mode });
        try { return (await eng.recognize(toPgm(img, W, H), {}, { text: true, blocks: true })).data; }
        finally { if (mode !== BLOCK_PSM) await eng.setParameters({ tessedit_pageseg_mode: BLOCK_PSM }); }
      };
      let best = await read(g), sharpened = false; lap('read');
      const dir = await direction; lap('direction');
      if (dir.deg && dir.conf >= 2) {          // sideways or upside down: turn it and read again
        ({ g, W, H } = turn({ g, W, H }, dir.deg)); turned = dir.deg;
        best = await read(g); lap('readTurned');
      }
      // blurry: try again with sharper letter edges, keep the surer reading
      if (best.confidence < 80 && best.confidence >= 25 && String(best.text || '').trim()) {
        const again = await read(sharpen(g, W, H, 3));
        if (again.confidence > best.confidence) { best = again; sharpened = true; }
        lap('readSharper');
      }
      // parts left unread (a table, a label): blank out what was read and look at the rest
      const words = (String(best.text || '').match(/[A-Za-z]{3,}/g) || []).length;
      if (best.confidence >= 40 && words >= 20 && (info.grain || 0) <= 25) {
        const boxes: any[] = [];
        for (const b of best.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) for (const w of l.words || []) if (w.confidence >= 30) boxes.push(w.bbox);
        const blobs = letterBlobs(g, W, H), pad = 6;
        const missed = blobs.filter(o => { const cx = o.x + o.w / 2, cy = o.y + o.h / 2; return !boxes.some(b => cx >= b.x0 - pad && cx <= b.x1 + pad && cy >= b.y0 - pad && cy <= b.y1 + pad); });
        if (missed.length >= 12 && missed.length >= blobs.length * 0.04) {
          const rest = new Uint8Array(g);
          for (const b of boxes) for (let y = Math.max(0, b.y0 - 2); y < Math.min(H, b.y1 + 3); y++) rest.fill(255, y * W + Math.max(0, b.x0 - 2), y * W + Math.min(W, b.x1 + 3));
          const more = await read(rest, SPARSE_PSM);
          best = { ...best, blocks: [...(best.blocks || []), ...(more.blocks || [])] };
        }
      }
      lap('leftovers');
      return { text: this.keepRealLines(best), confidence: Math.round(best.confidence || 0), turned, sharpened, ms };
    });
  }

  /** keep real lines; drop specks and junk that pictures, page edges and grain make */
  keepRealLines(d: any): string {
    const out: string[] = [];
    for (const b of d?.blocks || []) for (const p of b.paragraphs || []) {
      const lines: string[] = [];
      for (const l of p.lines || []) {
        const t = String(l.text || '').trim(); if (!t) continue;
        const letters = (t.match(/[A-Za-z0-9]/g) || []).length;
        const good = (l.words || []).filter((w: any) => w.confidence >= 60 && /[A-Za-z0-9]{2,}/.test(w.text)).length;
        if (l.confidence < 40 && good < 2) continue;
        if (letters / Math.max(1, t.replace(/\s/g, '').length) < 0.5) continue;
        if (letters < 2 && l.confidence < 70) continue;
        const solid = (l.words || []).some((w: any) => w.confidence >= 65 && (/[A-Za-z]{3,}/.test(w.text) || (/^\d+([.,/]\d+)?%?$/.test(String(w.text).trim()) && w.confidence >= 75)));
        if (!solid && l.confidence < 80) continue;
        lines.push(t);
      }
      if (lines.length) out.push(lines.join('\n'));
    }
    const text = out.join('\n\n');
    return (text.match(/[A-Za-z]{3,}/g) || []).length < 4 ? '' : text;
  }

  /**
   * How big to draw a scanned page. A scan is a picture inside the PDF: drawing it at the picture's own
   * size keeps every pixel as scanned (stretching a blurry scan makes it much harder to read: 95% of
   * words right at its own size against 33% stretched, in our tests). With no picture: about 300 dpi.
   */
  private async scanScale(pdfjs: any, page: any, base: any): Promise<number> {
    const fallback = Math.max(1, Math.min(4.2, 3300 / Math.max(base.width, base.height, 1)));
    try {
      const ops = await page.getOperatorList();
      const kinds = new Set([pdfjs.OPS.paintImageXObject, pdfjs.OPS.paintInlineImageXObject, pdfjs.OPS.paintJpegXObject].filter((x: any) => x != null));
      let best = 0, scale = 0;
      for (let i = 0; i < ops.fnArray.length; i++) {
        if (!kinds.has(ops.fnArray[i])) continue;
        const a = ops.argsArray[i] || [];
        const w = Number(a[1] ?? a[0]?.width) || 0, h = Number(a[2] ?? a[0]?.height) || 0;
        if (w * h > best) { best = w * h; scale = Math.max(w / base.width, h / base.height); }
      }
      if (best < 250_000) return fallback;               // no big picture on the page
      return Math.max(0.75, Math.min(4.2, scale));
    } catch { return fallback; }
  }

  /** text of up to 5 pages from PDFs and pictures */
  async fromFiles(files: { buffer: Buffer; mime: string }[], maxPages = MAX_PAGES): Promise<Extracted> {
    // every page gets a place in this list straight away; pictures are read at the same time (one per free reader)
    const work: Promise<{ text: string; detail: PageRead; ocr: boolean }>[] = [];
    const picture = (gray: Gray, page: number) => {
      const p = this.readPicture(gray).then(r => ({
        text: r.text, ocr: true,
        detail: { page, source: 'picture' as const, confidence: r.confidence, turned: r.turned, sharpened: r.sharpened, hard: !r.text || r.confidence < 70, ms: r.ms },
      }));
      p.catch(() => undefined);              // a later file failing must not leave this one unhandled
      work.push(p);
    };
    let pages = 0, readPages = 0, typed = 0, scanned = 0;
    for (const f of files) {
      if (readPages >= maxPages) break;
      const mime = String(f.mime || '').toLowerCase();
      if (mime === 'application/pdf') {
        const pdfjs = await this.pdf();
        const fonts = path.join(path.dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts') + path.sep;
        let doc: any;
        try {
          doc = await pdfjs.getDocument({ data: new Uint8Array(f.buffer), standardFontDataUrl: fonts, isEvalSupported: false, verbosity: 0 }).promise;
        } catch { throw new BadRequestException('This PDF could not be opened. It may be damaged or password-protected.'); }
        try {
          pages += doc.numPages;
          for (let n = 1; n <= doc.numPages && readPages < maxPages; n++) {
            const page = await doc.getPage(n);
            const words = (await page.getTextContent()).items.map((i: any) => i.str + (i.hasEOL ? '\n' : ' ')).join('').trim();
            readPages++;
            if (words.replace(/\s/g, '').length >= 40) { typed++; work.push(Promise.resolve({ text: words, ocr: false, detail: { page: readPages, source: 'text' as const } })); }
            else {
              // scanned page: draw it as a picture (about 300 dpi for an A4 page) and read it
              const base = page.getViewport({ scale: 1 });
              const scale = await this.scanScale(pdfjs, page, base);
              const vp = page.getViewport({ scale });
              const cc = doc.canvasFactory.create(Math.ceil(vp.width), Math.ceil(vp.height));
              cc.context.fillStyle = '#fff'; cc.context.fillRect(0, 0, cc.canvas.width, cc.canvas.height);
              await page.render({ canvasContext: cc.context, viewport: vp }).promise;
              const gray = fromRgba(cc.context.getImageData(0, 0, cc.canvas.width, cc.canvas.height).data, cc.canvas.width, cc.canvas.height);
              doc.canvasFactory.destroy(cc);
              picture(gray, readPages); scanned++;
            }
            page.cleanup();
          }
        } finally { await doc.destroy(); }
      } else if (/^image\/(png|jpe?g|webp)$/.test(mime)) {
        pages++; readPages++; scanned++;
        let gray: Gray;
        try { gray = await decodeGray(f.buffer); } catch (e: any) {
          if (e instanceof ServiceUnavailableException) throw e;
          if (e?.code === 'MODULE_NOT_FOUND') this.need('@napi-rs/canvas');
          throw new BadRequestException('This picture could not be opened. Use a PNG, JPG or WEBP photo.');
        }
        picture(gray, readPages);
      }
    }
    const done = await Promise.all(work);
    const parts = done.map(d => d.text), details = done.map(d => d.detail), readByOcr = done.filter(d => d.ocr).map(d => d.text);
    // a page number alone on the first or last line of a page is not lesson text
    const noPageNo = (t: string) => { const l = t.trim().split('\n'); while (l.length && /^(page\s*)?\d{1,4}$/i.test(l[0].trim())) l.shift(); while (l.length && /^(page\s*)?\d{1,4}$/i.test(l[l.length - 1].trim())) l.pop(); return l.join('\n'); };
    const text = this.tidy(parts.map(noPageNo).filter(Boolean).join('\n\n'));
    const method = !readPages ? 'none' : typed && scanned ? 'mixed' : typed ? 'text' : 'ocr';
    const notes: string[] = [];
    const hard = details.filter(d => d.hard).map(d => d.page);
    if (readPages && !text) notes.push('No words could be read. Use a clear, straight photo of printed text in good light.');
    else if (hard.length) notes.push(`${hard.length === 1 ? 'Page ' + hard[0] + ' was' : 'Pages ' + hard.join(', ') + ' were'} hard to read, so some words may be wrong. Check the words below.`);
    if (pages > readPages) notes.push(`Only the first ${readPages} pages were read.`);
    return { text, pages, readPages, method, note: notes.join(' ') || undefined, details, unsure: doubtfulWords(readByOcr.join('\n')) };
  }

  /** join words split across lines, drop page furniture, keep paragraphs */
  tidy(raw: string): string {
    return String(raw || '')
      .replace(/\r/g, '')
      .replace(/(\w)-\n(\w)/g, '$1$2')                 // hyphenated line breaks
      .replace(/[ \t]+/g, ' ')
      .split('\n').map(l => l.trim())
      .join('\n')
      .replace(/([^.!?:\n])\n(?=[a-z])/g, '$1 ')         // a sentence carried on the next line
      .replace(/\n{3,}/g, '\n\n')
      .trim()
      .slice(0, 40000);
  }
}
