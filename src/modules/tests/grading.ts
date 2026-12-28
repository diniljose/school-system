/**
 * Marking rules for one answer. Pure functions: no database, easy to test.
 *
 * mcq         one right answer: full marks or 0. Several right answers: all must be picked
 *             (or, with `partial`, part marks: right picks minus wrong picks, never below 0).
 * true_false  full marks or 0.
 * fill_blank  each blank is worth an equal share; an accepted list per blank ("a|b" = either).
 * short       matches an accepted answer = full marks; anything else waits for the teacher.
 * long        always waits for the teacher.
 */
export interface GradeBody {
  type: string;
  text?: string;
  multi?: boolean;
  options?: { id: string; correct?: boolean }[];
  answerBool?: boolean;
  accepted?: string[];
}
export interface GradeAnswer { choice?: string[]; bool?: boolean; text?: string[] }
export type GradeResult = { marks: number; auto: true } | { pending: true; blank: boolean };

const round2 = (n: number) => Math.round(n * 100) / 100;

/** lower case, single spaces, no surrounding punctuation; "3.0" and "3" are the same */
export function normalise(s: string): string {
  const t = String(s ?? '').toLowerCase().normalize('NFKC').replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').trim()
    .replace(/^[\s"'“”.,;:!?()-]+|[\s"'“”.,;:!?()-]+$/g, '');
  if (/^-?\d+(\.\d+)?$/.test(t)) return String(Number(t));
  return t;
}

export const BLANK = /_{3,}/g;
export function blankCount(text: string): number { return (String(text || '').match(BLANK) || []).length; }

export function isBlankAnswer(a?: GradeAnswer | null): boolean {
  if (!a) return true;
  if (a.choice?.length) return false;
  if (typeof a.bool === 'boolean') return false;
  return !(a.text || []).some(x => String(x || '').trim());
}

export function grade(body: GradeBody, marks: number, a: GradeAnswer | null | undefined, partial = false): GradeResult {
  const blank = isBlankAnswer(a);
  switch (body.type) {
    case 'mcq': {
      const right = new Set((body.options || []).filter(o => o.correct).map(o => o.id));
      const picked = new Set((a?.choice || []).filter(Boolean));
      if (!right.size) return { pending: true, blank };
      if (!body.multi || right.size === 1) {
        const ok = picked.size === 1 && right.has([...picked][0]);
        return { marks: ok ? marks : 0, auto: true };
      }
      const good = [...picked].filter(x => right.has(x)).length;
      const bad = picked.size - good;
      if (!partial) return { marks: good === right.size && bad === 0 ? marks : 0, auto: true };
      return { marks: round2(Math.max(0, (good - bad) / right.size) * marks), auto: true };
    }
    case 'true_false': {
      if (typeof body.answerBool !== 'boolean') return { pending: true, blank };
      return { marks: typeof a?.bool === 'boolean' && a.bool === body.answerBool ? marks : 0, auto: true };
    }
    case 'fill_blank': {
      const n = Math.max(1, blankCount(body.text || ''));
      const acc = body.accepted || [];
      if (!acc.length) return { pending: true, blank };
      const given = a?.text || [];
      let right = 0;
      for (let i = 0; i < n; i++) {
        const options = String(acc[i] ?? (n === 1 ? acc.join('|') : '')).split('|').map(normalise).filter(Boolean);
        if (options.length && options.includes(normalise(given[i] ?? ''))) right++;
      }
      return { marks: round2((right / n) * marks), auto: true };
    }
    case 'short': {
      if (blank) return { marks: 0, auto: true };
      const acc = (body.accepted || []).flatMap(x => String(x).split('|')).map(normalise).filter(Boolean);
      if (acc.length && acc.includes(normalise((a?.text || [])[0] ?? ''))) return { marks, auto: true };
      return { pending: true, blank };
    }
    case 'long':
    default:
      if (blank) return { marks: 0, auto: true };
      return { pending: true, blank };
  }
}

/** Is the question complete enough to be marked automatically (or by a person)? Returns a problem, or null. */
export function problemWith(body: GradeBody & { text: string }, marks: number): string | null {
  if (!String(body.text || '').trim()) return 'The question has no text.';
  if (!(marks >= 0)) return 'Marks must be 0 or more.';
  if (body.type === 'mcq') {
    const opts = (body.options || []).filter(o => String((o as any).text || '').trim() || (o as any).image);
    if (opts.length < 2) return 'A multiple-choice question needs at least 2 options.';
    const right = opts.filter(o => o.correct).length;
    if (!right) return 'Mark the right answer.';
    if (!body.multi && right > 1) return 'Only one option can be right (or allow several right answers).';
  }
  if (body.type === 'true_false' && typeof body.answerBool !== 'boolean') return 'Choose whether the answer is True or False.';
  if (body.type === 'fill_blank') {
    if (!blankCount(body.text)) return 'Put ___ where the blank goes.';
    if (!(body.accepted || []).some(x => String(x).trim())) return 'Write the answer for the blank.';
  }
  return null;
}
