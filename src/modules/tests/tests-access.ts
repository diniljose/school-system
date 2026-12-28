import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Types } from 'mongoose';
import { QUESTION_TYPES } from '../../database/schemas/assessment.schema';

export const can = (user: any, p: string) => user?.role === 'platform_admin' || (Array.isArray(user?.permissions) && user.permissions.includes(p));
export const isLeader = (user: any) => can(user, 'test:manage');
export const uid = (user: any) => String(user?.id || user?.sub || user?._id || '');
export const oid = (v: any) => (v && Types.ObjectId.isValid(String(v)) ? new Types.ObjectId(String(v)) : null);
export const sameId = (a: any, b: any) => !!a && !!b && String(a?._id || a) === String(b?._id || b);

/** Only the author and the school leaders can open or change a paper (keeps papers from leaking to other staff). */
export function assertPaperAccess(user: any, paper: any, action: 'view' | 'edit' = 'view') {
  if (isLeader(user) || sameId(paper.createdBy, uid(user))) return;
  throw new ForbiddenException(action === 'edit' ? 'Only the teacher who made this paper, or the principal, can change it.' : 'Only the teacher who made this paper, or the principal, can open it.');
}

/** A teacher may make papers only for a class + subject they teach (and only for their own sections). */
export function assertTeaches(places: any[], classId: string, subjectId: string, sections: string[]) {
  const here = places.filter(p => p.classId === String(classId) && (p.subjects || []).some((s: any) => String(s._id) === String(subjectId)));
  if (!here.length) throw new ForbiddenException('You can only make papers for the classes and subjects you teach.');
  const mine = new Set(here.map(p => p.section || ''));
  if (!sections.length) {
    // whole class: allowed only if the teacher has every section (or the class has none)
    if (mine.has('')) return;
    return 'own';
  }
  const bad = sections.filter(s => !mine.has(s));
  if (bad.length) throw new ForbiddenException(`You do not teach this subject in section ${bad.join(', ')}.`);
}

const str = (v: any, max: number) => String(v ?? '').replace(/\u0000/g, '').slice(0, max);
const optId = (i: number) => String.fromCharCode(97 + i);

/** Cleans a question coming from the browser: known fields only, sensible sizes. */
export function cleanBody(b: any) {
  if (!b || typeof b !== 'object') throw new BadRequestException('A question is missing.');
  const type = String(b.type || '');
  if (!(QUESTION_TYPES as readonly string[]).includes(type)) throw new BadRequestException('Unknown question type.');
  const out: any = { type, text: str(b.text, 5000).trim(), multi: !!b.multi, options: [], accepted: [] };
  if (oid(b.image)) out.image = oid(b.image);
  if (type === 'mcq') {
    const seen = new Set<string>();
    out.options = (Array.isArray(b.options) ? b.options : []).slice(0, 10).map((o: any, i: number) => {
      let id = /^[a-z0-9]{1,12}$/i.test(String(o?.id || '')) ? String(o.id) : optId(i);
      while (seen.has(id)) id = id + 'x';
      seen.add(id);
      const r: any = { id, text: str(o?.text, 1000).trim(), correct: !!o?.correct };
      if (oid(o?.image)) r.image = oid(o.image);
      return r;
    });
  }
  if (type === 'true_false' && typeof b.answerBool === 'boolean') out.answerBool = b.answerBool;
  if (type === 'fill_blank' || type === 'short') out.accepted = (Array.isArray(b.accepted) ? b.accepted : []).slice(0, 20).map((x: any) => str(x, 300).trim()).filter((x: string) => x);
  if (type === 'short' || type === 'long') { const g = str(b.guide, 5000).trim(); if (g) out.guide = g; }
  if (type === 'long' && Number(b.words) > 0) out.words = Math.min(Math.round(Number(b.words)), 5000);
  return out;
}

export const marksOf = (v: any, fallback = 1) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.min(Math.round(n * 100) / 100, 1000) : fallback;
};

/** What a student may see of a question: never the right answers, the accepted answers or the marking guide. */
export function forStudent(body: any, optionOrder?: string[]) {
  const out: any = { type: body.type, text: body.text, image: body.image || undefined, multi: !!body.multi };
  if (body.type === 'mcq') {
    const byId = new Map((body.options || []).map((o: any) => [o.id, o]));
    const ids = optionOrder?.length ? optionOrder.filter(id => byId.has(id)) : (body.options || []).map((o: any) => o.id);
    out.options = ids.map(id => { const o: any = byId.get(id); return { id: o.id, text: o.text, image: o.image || undefined }; });
  }
  if (body.type === 'long' && body.words) out.words = body.words;
  return out;
}

/** shuffle that is the same every time for the same seed (one order per student) */
export function seededShuffle<T>(arr: T[], seed: string): T[] {
  let h = 2166136261;
  for (const c of seed) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    h ^= h << 13; h ^= h >>> 17; h ^= h << 5;
    const j = (h >>> 0) % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** all picture ids a paper uses */
export function mediaIdsOf(paper: any): string[] {
  const ids: string[] = [];
  for (const p of paper?.parts || []) for (const it of p.items || []) {
    if (it.body?.image) ids.push(String(it.body.image));
    for (const o of it.body?.options || []) if (o.image) ids.push(String(o.image));
  }
  return ids;
}

export function totalMarks(paper: any): number {
  let t = 0;
  for (const p of paper?.parts || []) for (const it of p.items || []) t += Number(it.marks) || 0;
  return Math.round(t * 100) / 100;
}
