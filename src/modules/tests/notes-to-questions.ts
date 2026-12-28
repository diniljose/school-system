/**
 * "Make questions from my notes": turns a lesson text a teacher pastes in into draft questions.
 * Runs on our own server: no outside service, no key, no cost. The teacher always reviews before using them.
 *
 * How: split the text into sentences, find the key term of each sentence (names, numbers, and words that
 * matter in this text), then make
 *   - fill in the blank   (the key term becomes ___)
 *   - multiple choice      (the key term plus 3 other terms of the same kind from the same text)
 *   - true / false         (the sentence as it is, or with the key term swapped for another one)
 *   - short answer         (from "X is / means / refers to …" sentences: "What is X?")
 */
export interface DraftQuestion {
  type: 'fill_blank' | 'mcq' | 'true_false' | 'short';
  text: string;
  options?: { id: string; text: string; correct: boolean }[];
  answerBool?: boolean;
  accepted?: string[];
  guide?: string;
  from: string;
  term?: string;
}

const STOP = new Set(('a an the and or but if then than so of to in on at by for with from into onto over under about as is are was were be been being '
  + 'this that these those it its it\'s they them their there here which who whom whose what when where why how can could should would may might '
  + 'will shall do does did done has have had having not no nor only also very more most less least much many some any each every other another '
  + 'such same both all few own one two up down out off again further once we you he she his her our your my me us i also called known used use '
  + 'make made like just because while during before after above below between through until against among within without upon').split(' '));

const DESCRIBE = new Set(('small tiny large big great little green important different various several certain common general main mainly '
  + 'inside outside always often usually sometimes takes place takes given gives found finds known shows called become becomes '
  + 'among around across along usually really quite whole first second third last next early later new old high low long short').split(' '));

const WORD = /[A-Za-z][A-Za-z'-]*[A-Za-z]|[A-Za-z]/g;

function sentences(text: string): string[] {
  return String(text || '')
    .replace(/\r/g, '')
    .split(/(?<=[.!?])\s+|\n+/)
    .map(s => s.replace(/\s+/g, ' ').trim())
    .filter(s => { const n = s.split(' ').length; return n >= 5 && n <= 45 && /[a-z]/i.test(s); });
}

type Kind = 'number' | 'name' | 'word';
interface Term { text: string; kind: Kind; key: string }

/** key terms in one sentence: numbers (with a unit), capitalised names (not the first word), and content words */
function termsIn(s: string): Term[] {
  const out: Term[] = [];
  for (const m of s.matchAll(/\b\d{1,4}(?:[.,]\d+)?(?:\s?(?:%|percent|km|kg|cm|mm|m|g|l|ml|years?|degrees?|°C|°F))?/g)) {
    out.push({ text: m[0].trim(), kind: 'number', key: m[0].trim().toLowerCase() });
  }
  const words = [...s.matchAll(WORD)];
  for (let i = 0; i < words.length; i++) {
    const w = words[i][0];
    const first = words[i].index === 0 || /[.!?:]\s*$/.test(s.slice(0, words[i].index));
    if (/^[A-Z]/.test(w) && !first && !STOP.has(w.toLowerCase())) {
      // join following capitalised words: "Indian Ocean", "Mahatma Gandhi"
      let j = i; let t = w;
      while (j + 1 < words.length && /^[A-Z]/.test(words[j + 1][0]) && words[j + 1].index === words[j].index! + words[j][0].length + 1) { j++; t += ' ' + words[j][0]; }
      out.push({ text: t, kind: 'name', key: t.toLowerCase() });
      i = j;
      continue;
    }
    const lw = w.toLowerCase();
    // content words only: leave out adverbs (-ly), most verb forms (-ed, -ing) and everyday describing words
    if (lw.length >= 5 && !STOP.has(lw) && !DESCRIBE.has(lw) && !/(ly|ed|ing)$/.test(lw)) out.push({ text: w, kind: 'word', key: lw });
  }
  return out;
}

/** small seeded random so the same notes give the same drafts */
function rng(seed: number) {
  let x = seed || 1;
  return () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return ((x >>> 0) % 100000) / 100000; };
}
function hash(s: string) { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }

export function questionsFromNotes(notes: string, opts: { max?: number; types?: DraftQuestion['type'][]; unsure?: string[] } = {}): DraftQuestion[] {
  const max = Math.min(Math.max(opts.max ?? 12, 1), 40);
  const types = new Set(opts.types?.length ? opts.types : ['fill_blank', 'mcq', 'true_false', 'short']);
  let sents = sentences(String(notes || '').slice(0, 20000));
  // words the page reader was not sure of (blurry photo): do not build questions on those sentences
  if (opts.unsure?.length) {
    const bad = new Set(opts.unsure.map(w => w.toLowerCase()));
    const sure = sents.filter(s => !s.toLowerCase().split(/[^a-z0-9'-]+/).some(w => bad.has(w)));
    if (sure.length >= 2) sents = sure;
  }
  if (!sents.length) return [];

  // how often each term appears in the whole text (repeated terms matter more, but not words in every sentence)
  const perSentence = sents.map(termsIn);
  const freq = new Map<string, number>();
  perSentence.forEach(ts => new Set(ts.map(t => t.key)).forEach(k => freq.set(k, (freq.get(k) || 0) + 1)));
  const pool: Record<Kind, Map<string, string>> = { number: new Map(), name: new Map(), word: new Map() };
  perSentence.flat().forEach(t => { if (!pool[t.kind].has(t.key)) pool[t.kind].set(t.key, t.text); });

  const score = (t: Term) => {
    const f = freq.get(t.key) || 1;
    const spread = f > sents.length * 0.6 ? 0.3 : 1;            // a word in nearly every sentence is the topic, not a detail
    return ({ name: 3, number: 2.5, word: 1 }[t.kind] + Math.min(f, 3) * 0.5 + Math.min(t.text.length, 12) / 12) * spread;
  };
  const r = rng(hash(notes));
  const out: DraftQuestion[] = [];
  const usedTerms = new Set<string>();
  const order: DraftQuestion['type'][] = ['fill_blank', 'mcq', 'true_false', 'short'];
  let turn = 0;

  const distractors = (t: Term, n: number) => {
    const others = [...pool[t.kind].entries()].filter(([k]) => k !== t.key).map(([, v]) => v);
    if (t.kind === 'word') {
      // words of similar length read as believable options
      others.sort((a, b) => Math.abs(a.length - t.text.length) - Math.abs(b.length - t.text.length));
      return others.slice(0, n * 2).sort(() => r() - 0.5).slice(0, n);
    }
    return others.sort(() => r() - 0.5).slice(0, n);
  };
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const blankOut = (s: string, term: string) => s.replace(new RegExp(`(^|[^A-Za-z0-9])${escape(term)}(?![A-Za-z0-9])`), (_m, p) => `${p}___`);

  for (let i = 0; i < sents.length && out.length < max; i++) {
    const s = sents[i];
    // short answer from a definition
    // a definition: "X is a/an/the …", "X means …", "X refers to …", "X is defined as …" (not "X is absorbed …")
    const def = s.match(/^(?:An?|The)?\s*([A-Za-z][A-Za-z -]{1,40}?)\s+(?:(?:is|are)\s+(?:a|an|the)\s|means\s|refers to\s|is defined as\s|are defined as\s)(.{6,})$/i);
    if (types.has('short') && def && out.length < max && !STOP.has(def[1].toLowerCase().trim())) {
      const subject = def[1].trim();
      if (subject.split(' ').length <= 4 && !usedTerms.has('def:' + subject.toLowerCase())) {
        usedTerms.add('def:' + subject.toLowerCase());
        const verb = /\s(are)\s/i.test(s.slice(0, subject.length + 6)) ? 'are' : 'is';
        // "Photosynthesis" at the start of a sentence becomes "photosynthesis"; names and short forms (DNA) stay
        const shown = /^[A-Z][a-z]+(?:\s[a-z]+)*$/.test(subject) ? subject[0].toLowerCase() + subject.slice(1) : subject;
        out.push({ type: 'short', text: `What ${verb} ${shown}?`, guide: s, accepted: [], from: s, term: subject });
        if (out.length >= max) break;
      }
    }
    const ts = perSentence[i].filter(t => !usedTerms.has(t.key) && new RegExp(`(^|[^A-Za-z0-9])${escape(t.text)}(?![A-Za-z0-9])`).test(s));
    if (!ts.length) continue;
    const best = ts.sort((a, b) => score(b) - score(a))[0];
    if (best.kind === 'word' && score(best) < 1.6 && ts.length < 2) continue;
    usedTerms.add(best.key);

    // pick the next type in turn that this sentence can make
    for (let k = 0; k < order.length; k++) {
      const type = order[(turn + k) % order.length];
      if (!types.has(type) || type === 'short') continue;
      if (type === 'fill_blank') {
        out.push({ type, text: blankOut(s, best.text), accepted: [best.text], from: s, term: best.text });
      } else if (type === 'mcq') {
        const d = distractors(best, 3);
        if (d.length < 2) continue;
        const opts = [best.text, ...d].sort(() => r() - 0.5).map((t, j) => ({ id: String.fromCharCode(97 + j), text: t, correct: t === best.text }));
        out.push({ type, text: blankOut(s, best.text).replace(/\s*$/, ''), options: opts, from: s, term: best.text });
      } else if (type === 'true_false') {
        const truth = r() < 0.5;
        if (truth) out.push({ type, text: s, answerBool: true, from: s, term: best.text });
        else {
          const d = distractors(best, 1)[0];
          if (!d) continue;
          out.push({ type, text: s.replace(new RegExp(`(^|[^A-Za-z0-9])${escape(best.text)}(?![A-Za-z0-9])`), (_m, p) => p + d), answerBool: false, from: s, term: best.text });
        }
      }
      turn = (turn + k + 1) % order.length;
      break;
    }
  }
  return out.slice(0, max);
}

/** lower-case search words for a question (used by the bank's suggestions) */
export function searchWords(...parts: (string | undefined | null)[]): string[] {
  const set = new Set<string>();
  for (const p of parts) for (const m of String(p || '').toLowerCase().matchAll(/[a-z0-9]{3,}/g)) if (!STOP.has(m[0])) set.add(m[0]);
  return [...set].slice(0, 80);
}
