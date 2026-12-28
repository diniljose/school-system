import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import { GetObjectCommand, PutObjectCommand, DeleteObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

/**
 * Private storage for question pictures.
 *
 * Cloud (any S3-compatible service: Amazon S3, Cloudflare R2, Backblaze B2, MinIO …) when S3_BUCKET is set:
 *   S3_BUCKET, S3_REGION (default "auto"), S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY,
 *   S3_ENDPOINT (only for non-Amazon services), S3_FORCE_PATH_STYLE=true (MinIO).
 * Otherwise files go to UPLOAD_DIR (default ./uploads) on the server's disk.
 *
 * Files are never public. The app hands out links that stop working after a few minutes.
 */
const ALLOWED: Record<string, { ext: string; magic: (b: Buffer) => boolean }> = {
  'image/png': { ext: 'png', magic: b => b.length > 8 && b.readUInt32BE(0) === 0x89504e47 },
  'image/jpeg': { ext: 'jpg', magic: b => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  'image/webp': { ext: 'webp', magic: b => b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP' },
  'image/gif': { ext: 'gif', magic: b => b.length > 6 && b.toString('ascii', 0, 3) === 'GIF' },
};
const PDF = { ext: 'pdf', magic: (b: Buffer) => b.length > 5 && b.toString('ascii', 0, 5) === '%PDF-' };
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_PDF_BYTES = 15 * 1024 * 1024;
const LINK_SECONDS = 300;

@Injectable()
export class MediaStorageService {
  private readonly log = new Logger('MediaStorage');
  private readonly s3: S3Client | null;
  private readonly bucket = process.env.S3_BUCKET || '';
  private readonly dir = path.resolve(process.env.UPLOAD_DIR || path.join(process.cwd(), 'uploads'));
  private readonly secret = process.env.MEDIA_LINK_SECRET || process.env.JWT_SECRET || process.env.ACCESS_TOKEN_SECRET_KALA || process.env.SERVER_JWT_SECRET || 'dev-media-secret';

  constructor() {
    this.s3 = this.bucket
      ? new S3Client({
          region: process.env.S3_REGION || 'auto',
          endpoint: process.env.S3_ENDPOINT || undefined,
          forcePathStyle: String(process.env.S3_FORCE_PATH_STYLE || '').toLowerCase() === 'true',
          credentials: process.env.S3_ACCESS_KEY_ID ? { accessKeyId: process.env.S3_ACCESS_KEY_ID, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || '' } : undefined,
        })
      : null;
    this.log.log(this.s3 ? `Question pictures are stored in bucket "${this.bucket}"` : `Question pictures are stored on disk in ${this.dir} (set S3_BUCKET to use cloud storage)`);
  }

  get kind(): 's3' | 'disk' { return this.s3 ? 's3' : 'disk'; }

  /** Checks the file really is an allowed picture (or PDF, when allowed) of a sensible size. */
  check(buf: Buffer, mime: string, allowPdf = false) {
    if (!buf?.length) throw new BadRequestException('The file is empty.');
    const m = String(mime || '').toLowerCase();
    if (allowPdf && m === 'application/pdf') {
      if (buf.length > MAX_PDF_BYTES) throw new BadRequestException('PDFs can be up to 15 MB.');
      if (!PDF.magic(buf)) throw new BadRequestException('This file is not a real PDF.');
      return PDF.ext;
    }
    if (buf.length > MAX_IMAGE_BYTES) throw new BadRequestException('Pictures can be up to 5 MB.');
    const t = ALLOWED[m];
    if (!t || !t.magic(buf)) throw new BadRequestException(allowPdf ? 'Use a PDF, or a PNG, JPG, WEBP or GIF picture.' : 'Use a PNG, JPG, WEBP or GIF picture.');
    return t.ext;
  }

  async put(schoolCode: string, buf: Buffer, mime: string, folder: 'questions' | 'notes' = 'questions'): Promise<{ store: 's3' | 'disk'; key: string }> {
    const ext = this.check(buf, mime, folder === 'notes');
    const safeSchool = String(schoolCode).replace(/[^A-Za-z0-9_-]/g, '');
    const d = new Date();
    const key = `${safeSchool}/${folder}/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${randomBytes(16).toString('hex')}.${ext}`;
    if (this.s3) {
      await this.s3.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: buf, ContentType: mime, CacheControl: 'private, max-age=300', ...(ext === 'pdf' ? { ContentDisposition: 'inline' } : {}) }));
      return { store: 's3', key };
    }
    const full = this.diskPath(key);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, buf, { mode: 0o600 });
    return { store: 'disk', key };
  }

  async remove(store: string, key: string) {
    try {
      if (store === 's3' && this.s3) await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
      else if (store === 'disk') await fs.unlink(this.diskPath(key));
    } catch (e: any) { this.log.warn(`Could not delete ${key}: ${e?.message}`); }
  }

  /** A short-lived link to the file. For disk files it points back at this server with a signature. */
  async link(file: { _id: any; store: string; key: string }, schoolCode: string): Promise<{ url: string; expiresAt: number }> {
    const expiresAt = Date.now() + LINK_SECONDS * 1000;
    if (file.store === 's3') {
      if (!this.s3) throw new NotFoundException('Cloud storage is not set up on this server.');
      const url = await getSignedUrl(this.s3, new GetObjectCommand({ Bucket: this.bucket, Key: file.key }), { expiresIn: LINK_SECONDS });
      return { url, expiresAt };
    }
    const exp = Math.floor(expiresAt / 1000);
    const school = String(schoolCode).replace(/[^A-Za-z0-9_-]/g, '');
    const sig = this.sign(`${school}.${file._id}.${exp}`);
    // relative to the API address; the web app puts its API address in front
    return { url: `/tests/media/raw/${file._id}?s=${encodeURIComponent(school)}&exp=${exp}&sig=${sig}`, expiresAt };
  }

  /** Verifies a disk link made by link(). */
  verify(id: string, school: string, exp: string, sig: string): boolean {
    const e = Number(exp);
    if (!Number.isFinite(e) || e * 1000 < Date.now() || !sig || !/^[A-Za-z0-9_-]{1,64}$/.test(String(school || ''))) return false;
    const want = Buffer.from(this.sign(`${school}.${id}.${e}`));
    const got = Buffer.from(String(sig));
    return want.length === got.length && timingSafeEqual(want, got);
  }

  /** the file's bytes, from the cloud or from disk */
  async read(store: string, key: string): Promise<Buffer> {
    if (store === 's3') {
      if (!this.s3) throw new NotFoundException('Cloud storage is not set up on this server.');
      const r: any = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      return Buffer.from(await r.Body.transformToByteArray());
    }
    return this.readDisk(key);
  }

  async readDisk(key: string): Promise<Buffer> {
    return fs.readFile(this.diskPath(key));
  }

  private sign(v: string) { return createHmac('sha256', this.secret).update(v).digest('base64url'); }

  private diskPath(key: string) {
    const full = path.resolve(this.dir, key);
    if (!full.startsWith(this.dir + path.sep)) throw new BadRequestException('Bad file path');
    return full;
  }
}
