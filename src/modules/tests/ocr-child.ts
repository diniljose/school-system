/**
 * Helper process that reads PDFs and photos (started by TextExtractService).
 * Keeping this work out of the main server means: other users' requests are never held up by
 * picture work, a crash here cannot stop the server, and all memory is given back when it exits.
 */
import { OcrEngine } from './ocr-engine';

const engine = new OcrEngine();

process.on('message', async (msg: any) => {
  if (!msg || msg.type !== 'read') return;
  try {
    const files = (msg.files || []).map((f: any) => ({ buffer: Buffer.from(f.buffer), mime: f.mime }));
    const result = await engine.fromFiles(files, msg.maxPages);
    process.send?.({ id: msg.id, ok: true, result });
  } catch (e: any) {
    const status = typeof e?.getStatus === 'function' ? e.getStatus() : 500;
    process.send?.({ id: msg.id, ok: false, status, message: status < 500 || status === 503 ? e.message : 'The pages could not be read.', detail: String(e?.stack || e).slice(0, 2000) });
  }
});

process.on('unhandledRejection', (e: any) => { console.error('reading helper:', e?.message || e); });

process.on('message', async (msg: any) => {
  if (msg?.type === 'warm') { try { await engine.warm(); } catch (e: any) { console.error('reading helper warm-up:', e?.message || e); } }
});

const bye = async () => { try { await engine.close(); } finally { process.exit(0); } };
process.on('SIGTERM', bye);
process.on('disconnect', bye);           // the server went away: stop too
