import { BadRequestException, HttpException, Injectable, InternalServerErrorException, Logger, OnModuleDestroy, ServiceUnavailableException } from '@nestjs/common';
import { ChildProcess, fork } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Reads the words out of lesson PDFs and photos, on this server, with no internet.
 *
 * The work runs in a separate helper process (ocr-child → ocr-engine), so:
 *  - the server keeps answering everyone else while pages are being read;
 *  - a crash or a stuck page cannot stop the server (the helper is restarted next time);
 *  - when nobody has uploaded for a while the helper stops and its memory (about 400 MB) is freed.
 * Jobs are handled one at a time inside the helper, so several teachers uploading together just queue.
 */
const MAX_PAGES = 5;
const PAGE_TIMEOUT_MS = 60_000;
const IDLE_STOP_MS = Number(process.env.OCR_IDLE_STOP_MS) || 5 * 60_000;     // stays ready for 5 minutes after the last upload

export interface PageRead { page: number; source: 'text' | 'picture'; confidence?: number; turned?: number; sharpened?: boolean; hard?: boolean; ms?: Record<string, number> }
export interface Extracted { text: string; pages: number; readPages: number; method: 'text' | 'ocr' | 'mixed' | 'none'; note?: string; details?: PageRead[]; unsure?: string[] }

interface Pending { resolve: (r: Extracted) => void; reject: (e: any) => void; timer: any }

@Injectable()
export class TextExtractService implements OnModuleDestroy {
  private readonly log = new Logger('TextExtract');
  private child: ChildProcess | null = null;
  private pending = new Map<number, Pending>();
  private seq = 0;
  private idleTimer: any = null;

  async onModuleDestroy() { this.stop(); }

  private script() {
    const js = path.join(__dirname, 'ocr-child.js');
    if (fs.existsSync(js)) return { file: js, execArgv: [] as string[] };
    return { file: path.join(__dirname, 'ocr-child.ts'), execArgv: ['-r', 'ts-node/register/transpile-only'] };  // running from source
  }

  private start(): ChildProcess {
    if (this.child && this.child.connected) return this.child;
    const { file, execArgv } = this.script();
    const child = fork(file, [], { execArgv, serialization: 'advanced', stdio: ['ignore', 'ignore', 'pipe', 'ipc'], env: { ...process.env, MALLOC_ARENA_MAX: process.env.MALLOC_ARENA_MAX || '2' } });
    child.stderr?.on('data', (d: Buffer) => {
      const t = d.toString().trim();
      if (t && !/^(Error in (boxClipToRectangle|pixScanForForeground)|Warning|Estimating resolution|Detected \d+ diacritics|Too few characters)/m.test(t)) this.log.warn(t.slice(0, 500));
    });
    child.on('message', (m: any) => {
      const p = this.pending.get(m?.id); if (!p) return;
      this.pending.delete(m.id); clearTimeout(p.timer);
      if (m.ok) p.resolve(m.result);
      else {
        if (m.status >= 500 && m.status !== 503) this.log.error(m.detail || m.message);
        p.reject(m.status === 503 ? new ServiceUnavailableException(m.message) : m.status >= 500 ? new InternalServerErrorException(m.message) : new HttpException(m.message, m.status));
      }
      this.idleLater();
    });
    child.on('exit', (code, signal) => {
      if (this.child === child) this.child = null;
      if (this.pending.size) {
        this.log.error(`reading helper stopped (code ${code}, ${signal || 'no signal'})`);
        for (const [id, p] of this.pending) { clearTimeout(p.timer); p.reject(new InternalServerErrorException('Reading the pages stopped unexpectedly. Please try again.')); this.pending.delete(id); }
      }
    });
    child.on('error', (e) => this.log.error(`reading helper: ${e.message}`));
    this.child = child;
    return child;
  }

  private stop() {
    clearTimeout(this.idleTimer);
    const c = this.child; this.child = null;
    if (c) { try { c.kill('SIGTERM'); } catch { /* gone */ } setTimeout(() => { try { c.kill('SIGKILL'); } catch { /* gone */ } }, 3000).unref(); }
  }

  private idleLater() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => { if (!this.pending.size) this.stop(); }, IDLE_STOP_MS);
    this.idleTimer.unref?.();
  }

  /** start the helper and its readers now (a teacher opened "Upload pages"), so the first upload does not wait */
  warm() {
    try {
      clearTimeout(this.idleTimer);
      this.start().send({ type: 'warm' });
      this.idleLater();
    } catch (e: any) { this.log.warn(`reading helper warm-up: ${e?.message || e}`); }
  }

  /** text of up to 5 pages from PDFs and pictures */
  fromFiles(files: { buffer: Buffer; mime: string }[], maxPages = MAX_PAGES): Promise<Extracted> {
    clearTimeout(this.idleTimer);
    const child = this.start();
    const id = ++this.seq;
    // time allowed: a minute a page, plus waiting for jobs already in the queue
    const limit = PAGE_TIMEOUT_MS * (Math.min(maxPages, files.length * 5) + 1) * (1 + this.pending.size);
    return new Promise<Extracted>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new BadRequestException('Reading these pages took too long. Try clearer photos or fewer pages.'));
        this.stop();                                     // a stuck helper is replaced on the next upload
      }, limit);
      this.pending.set(id, { resolve, reject, timer });
      child.send({ type: 'read', id, maxPages, files: files.map(f => ({ buffer: new Uint8Array(f.buffer.buffer, f.buffer.byteOffset, f.buffer.length), mime: f.mime })) }, (err) => {
        if (err) { clearTimeout(timer); this.pending.delete(id); reject(new InternalServerErrorException('The pages could not be read. Please try again.')); }
      });
    });
  }
}
