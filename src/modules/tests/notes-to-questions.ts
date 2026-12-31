/**
 * "Make questions from my notes": turns lesson text (typed, pasted, or read from a PDF / photo) into
 * draft questions. Runs on our own server: no outside service, no key, no cost. The teacher reviews
 * every draft before using it.
 *
 * Every question is asked as a real question; a blank only appears in "Fill in the blank":
 *  - definitions ("X is the …", "X. The …" in a list, "X: …")  → "What is X?" / "Which of these is …?"
 *  - "X occurs / takes place / is found in Y"                    → "Where does X take place?"
 *  - "… pores called stomata"                                    → "What are these pores called?"
 *  - "X was founded in 1526 by Babur"                            → "When was X founded?" / "Who founded X?"
 *  - "Y is absorbed by roots", "Chlorophyll absorbs light"       → "What absorbs Y?" / "What absorbs light?"
 *  - "The heart has four chambers"                               → "How many chambers does the heart have?"
 *  - "X is measured in newtons"                                  → "What is X measured in?"
 *  - true / false: a clear statement as it is, or with one key word swapped for a word of the same kind
 *  - fill in the blank: the key word of a sentence becomes ___
 * Wrong options are words of the same kind from the same notes (terms with terms, names with names,
 * years with years), never words already in the question; if there are not three good ones the
 * question is left out rather than padded with poor choices.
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
type QType = DraftQuestion['type'];

const STOP = new Set(('a an the and or but if then than so of to in on at by for with from into onto over under about as is are was were be been being '
  + 'this that these those it its it\'s they them their there here which who whom whose what when where why how can could should would may might '
  + 'will shall do does did done has have had having not no nor only also very more most less least much many some any each every other another '
  + 'such same both all few own one two up down out off again further once we you he she his her our your my me us i also called known used use '
  + 'make made like just because while during before after above below between through until against among within without upon via per').split(' '));

const DESCRIBE = new Set(('small tiny large big great little green important different various several certain common general main mainly '
  + 'inside outside always often usually sometimes takes place takes given gives found finds known shows called become becomes '
  + 'among around across along usually really quite whole first second third last next early later new old high low long short '
  + 'part parts kind kinds type types example examples thing things way ways lot lots number numbers process form forms side sides '
  + 'rest minute minutes size top end time times day days year years place places area amount half piece pieces walls wall line lines '
  + 'value values total group groups people person anything something everything nothing').split(' '));

/** verbs a sentence's subject is often followed by (present and past) */
const VERBS = new Set(('absorbs absorb absorbed produces produce produced releases release released contains contain contained carries carry carried '
  + 'makes make made stores store stored converts convert converted protects protect protected pumps pump pumped controls control controlled '
  + 'causes cause caused forms form formed uses use used needs need needed gives give gave takes take took helps help helped allows allow allowed '
  + 'moves move moved flows flow flowed connects connect connected supplies supply supplied breaks break broke changes change changed '
  + 'covers cover covered surrounds surround surrounded reflects reflect reflected traps trap trapped built builds build founded found defeated defeat defeats '
  + 'ruled rules rule invented invents invent discovered discovers discover wrote writes write led leads lead won wins win fought fights fight '
  + 'introduced introduces introduce established establishes establish captured captures capture conquered conquers conquer started starts start '
  + 'became becomes become joined joins join signed signs sign declared declares declare described describes describe shows show showed '
  + 'measures measure measured divides divide divided multiplies multiply multiplied equals equal equaled lies lie lay rises rise rose sets set '
  + 'orbits orbit orbited attracts attract attracted repels repel repelled heats heat heated cools cool cooled melts melt melted boils boil boiled '
  + 'eats eat ate digests digest digested breathes breathe breathed lives live lived grows grow grew feeds feed fed provides provide provided '
  + 'receives receive received sends send sent carries transports transport transported filters filter filtered regulates regulate regulated '
  + 'occurs occur occurred happens happen happened began begins begin went goes came comes fell falls spread spreads kept keeps '
  + 'stormed adopted adopts crowned crowns abolished abolishes declined declines remembered visited visits observed observes '
  + 'is are was were has have had').split(' '));
/** names of things and places, not people: not used as wrong options for "Who …?" */
const NOT_PERSON = /\b(?:Battle|Empire|Ocean|Sea|River|Mountains?|Desert|Kingdom|Dynasty|Revolution|Assembly|Declaration|Rights|Act|War|Treaty|Asia|Europe|Africa|America|Australia|India|France|Britain|England|China|Sun|Moon|Earth|Planet|System|Mahal|Fort|Temple|Church|Company|Party|Congress|University|School|Day|Law|Laws|Plateau|Plains?|Valley|Island|Islands|Lake|Gulf|Bay|Coast|Delhi|Agra|Paris|London|Rome|Egypt|Bastille)\b/;

/** past participles that are not verb+ed, with the present (3rd person) and past forms */
const IRREGULAR: Record<string, [string, string]> = {
  made: ['makes', 'made'], built: ['builds', 'built'], written: ['writes', 'wrote'], taken: ['takes', 'took'], given: ['gives', 'gave'],
  drawn: ['draws', 'drew'], shown: ['shows', 'showed'], known: ['knows', 'knew'], seen: ['sees', 'saw'], begun: ['begins', 'began'],
  chosen: ['chooses', 'chose'], driven: ['drives', 'drove'], eaten: ['eats', 'ate'], sung: ['sings', 'sang'], spoken: ['speaks', 'spoke'],
  broken: ['breaks', 'broke'], stolen: ['steals', 'stole'], frozen: ['freezes', 'froze'], grown: ['grows', 'grew'], thrown: ['throws', 'threw'],
  found: ['finds', 'found'], held: ['holds', 'held'], led: ['leads', 'led'], won: ['wins', 'won'], fought: ['fights', 'fought'],
  caught: ['catches', 'caught'], brought: ['brings', 'brought'], bought: ['buys', 'bought'], sold: ['sells', 'sold'], told: ['tells', 'told'],
  kept: ['keeps', 'kept'], left: ['leaves', 'left'], lost: ['loses', 'lost'], paid: ['pays', 'paid'], sent: ['sends', 'sent'], spent: ['spends', 'spent'],
  fed: ['feeds', 'fed'], felt: ['feels', 'felt'], heard: ['hears', 'heard'], laid: ['lays', 'laid'], ruled: ['rules', 'ruled'], set: ['sets', 'set'],
  put: ['puts', 'put'], cut: ['cuts', 'cut'], split: ['splits', 'split'], spread: ['spreads', 'spread'], struck: ['strikes', 'struck'], torn: ['tears', 'tore'],
  worn: ['wears', 'wore'], born: ['bears', 'bore'], hidden: ['hides', 'hid'], ridden: ['rides', 'rode'], risen: ['rises', 'rose'], shaken: ['shakes', 'shook'],
};

const NUMBER_WORDS: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };

// ── 1. clean the text ────────────────────────────────────────────────
/** turn formula markup (LaTeX from AI answers and web pages) and markdown into plain words */
export function plainText(raw: string): string {
  let s = String(raw || '').replace(/\r/g, '');
  for (let i = 0; i < 3; i++) {                                     // nested markup
    s = s.replace(/\\(?:text|mathrm|textbf|textit|mathbf|operatorname|ce)\s*\{([^{}]*)\}/g, '$1')
      .replace(/\\x?(?:right|left)arrow\s*(?:\[[^\]]*\])?\s*(?:\{[^{}]*\})?/g, ' → ')
      .replace(/\\(?:to|longrightarrow|Rightarrow)\b/g, ' → ')
      .replace(/\\frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '$1/$2')
      .replace(/[_^]\{([^{}]*)\}/g, '$1')
      .replace(/[_^]([A-Za-z0-9])/g, '$1');
  }
  s = s.replace(/\\(?:times)\b/g, '×').replace(/\\(?:cdot)\b/g, '·').replace(/\\(?:degree|circ)\b/g, '°')
    .replace(/\\[()[\]]/g, ' ').replace(/\$+/g, ' ')
    .replace(/\\[A-Za-z]+/g, ' ').replace(/[{}]/g, '')
    .replace(/\*\*|__(?!_)|`/g, '')
    .replace(/^[ \t]*(?:[•◦▪●■\-*–]|\d{1,2}[.)])[ \t]+/gm, '')        // list bullets and "1." numbering
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/\(\s+/g, '(').replace(/\s+\)/g, ')')
    .replace(/\s?\((?:[A-Z][a-z]?\d*){1,6}\)(?=[\s,.;])/g, (m) => /\d/.test(m) ? '' : m)   // "(CO2)", "(C6H12O6)" — a formula aside
    .replace(/\(\s*\)/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/ +([,.;:!?])/g, '$1');
  return s.split('\n').map(l => l.trim()).join('\n');
}

interface Sent { text: string; term?: string; def?: string; heading?: string; art?: string; listed?: boolean }

/** a line with no full stop and only a few words is a heading, not a sentence */
const isHeading = (l: string) => !/[.!?;:]$/.test(l) && l.split(/\s+/).length <= 8;
/** formula lines (6CO2 + 6H2O → …) are not sentences to ask about */
const isFormula = (s: string) => /[=→+×]/.test(s) && (s.match(/[A-Za-z]/g) || []).length / Math.max(1, s.replace(/\s/g, '').length) < 0.75 || /[→=]/.test(s) && /\d/.test(s);
const looksLikeDefinition = (d: string) => /^(?:the|a|an|one|any|this|these)\s/i.test(d) || /^[a-z-]+(?:ed|ing|al|ar|ous|ic|ive|y)\s/i.test(d);

function splitSentences(text: string): Sent[] {
  const out: Sent[] = [];
  let heading = '';
  for (const line of plainText(text).split('\n')) {
    if (!line) continue;
    if (isHeading(line)) { if (!/^(?:ai overview|overview|summary|notes?)$/i.test(line)) heading = line; continue; }
    // glossary line: "Chlorophyll. The green pigment …", "Stroma: the fluid …", "Xylem – tubes that …"
    const g = line.match(/^([A-Z][A-Za-z'-]*(?:\s[A-Za-z'-]+){0,2})\s*(?:\.|:|\s[–—-])\s+(.+)$/);
    let rest = line;
    if (g) {
      const desc = g[2].trim();
      if (looksLikeDefinition(desc) && !new RegExp(`\\b${esc(g[1])}\\b`, 'i').test(desc.split(/[.;]/)[0])) {
        const first = desc.split(/(?<=[.!?])\s+/)[0];
        const art = /^an?\s/i.test(first) && !/s$/.test(g[1]) ? (/^[aeiou]/i.test(g[1]) ? 'an' : 'a') : undefined;
        out.push({ text: `${art ? upperFirst(art) + ' ' + lowerFirst(g[1]) : g[1]} ${plural(g[1]) ? 'are' : 'is'} ${lowerFirst(first).replace(/[.!?]$/, '')}.`, term: g[1], def: first.replace(/[.!?]$/, ''), heading, art, listed: true });
        rest = desc.slice(first.length).trim();
      } else rest = g[1].split(/\s+/).length <= 2 && /^[A-Z]/.test(desc) ? desc : line;   // a label: "Reactants. Carbon dioxide …"
    }
    for (const s of rest.split(/(?<=[.!?])\s+(?=[A-Z0-9"“(])/)) {
      const t = s.replace(/\s+/g, ' ').trim();
      const n = t.split(' ').length;
      if (n >= 5 && n <= 50 && /[a-z]/.test(t) && !isFormula(t)) {
        // "Photosynthesis is the process …", "A force is a push …", "Per cent means …"
        const d = t.match(/^(An?\s|The\s)?([A-Za-z][\w-]*(?:\s[a-z][\w-]*){0,2})\s(?:is|are|means|refers to|is defined as|are defined as)\s((?:a|an|the|one|any)\s.{6,})$/);
        const ok = d && !d[2].split(' ').some(w => STOP.has(w.toLowerCase()) || VERBS.has(w.toLowerCase()) || DESCRIBE.has(w.toLowerCase())) && !/^(?:It|This|That|There|These|Those|They)$/i.test(d[2]);
        out.push(ok ? { text: t, term: d![2], def: d![3].replace(/[.!?]$/, ''), heading, art: /^an?\s/i.test(d![1] || '') ? d![1].trim().toLowerCase() : undefined } : { text: t, heading });
      }
    }
  }
  return out;
}

// ── helpers ──────────────────────────────────────────────────────────
function esc(s: string) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function lowerFirst(s: string) {
  if (/^(?:The|A|An)\s/.test(s)) return s[0].toLowerCase() + s.slice(1);
  return /^[A-Z][a-z]/.test(s) && !/^[A-Z][a-z]+\s[A-Z]/.test(s) && !properNames.has(s.split(/\s/)[0]) ? s[0].toLowerCase() + s.slice(1) : s;
}
/** words written with a capital in the middle of a sentence somewhere in the notes (Venus, Paris, Babur) */
let properNames = new Set<string>();
function upperFirst(s: string) { return s ? s[0].toUpperCase() + s.slice(1) : s; }
const plural = (w: string) => /s$/i.test(w) && !/(ss|us|is|sis)$/i.test(w) && !properNames.has(w.split(' ').pop()!) || /^(?:mitochondria|bacteria|data|criteria|phenomena|grana|stomata|people|children|teeth|feet|mice)$/i.test(w);
const has = (hay: string, w: string) => new RegExp(`(^|[^A-Za-z0-9])${esc(w)}(?![A-Za-z0-9])`, 'i').test(hay);
function rng(seed: number) { let x = seed || 1; return () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return ((x >>> 0) % 100000) / 100000; }; }
function hash(s: string) { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }

/** the short answer inside a longer phrase: "the chloroplasts of green plant cells" → "chloroplasts" */
function headOf(phrase: string): string | null {
  // "a group of senators", "a pair of …": keep the "of" part
  const grp = phrase.match(/^(?:the\s|a\s|an\s)?((?:group|team|band|number|pair|army|crowd|family|council|committee)\sof\s[a-z]+)/i);
  if (grp) return grp[1];
  let p = phrase.replace(/\(.*?\)/g, ' ').replace(/\s+/g, ' ').trim()
    .split(/,|;|\s(?:of|in|on|at|with|that|which|who|where|when|while|and|or|to|for|from|by|as|after|before|during|because|so|but|using|[a-z]+ing)\s/)[0]
    .replace(/^(?:the|a|an|its|their|his|her|this|these|those|some|all|each|every)\s+/i, '').replace(/[.!?:]+$/, '').trim();
  const words = p.split(' ').filter(Boolean);
  if (!words.length || words.length > 3) return null;
  if (words.some(w => STOP.has(w.toLowerCase()))) return null;
  if (!/[A-Za-z0-9]/.test(p) || p.length < 2) return null;
  return p;
}

/** subject: "The heart", "Carbon dioxide", "Shah Jahan" — 1 to 3 words before the verb */
function splitSubject(s: string): { subj: string; verb: string; rest: string; name: boolean } | null {
  const proper = s.match(/^((?:The)\s)?([A-Z][A-Za-z'-]*(?:\s(?:of\s(?:the\s)?|and\s)?[A-Z][A-Za-z'-]*){1,5})\s(?:[a-z]+ly\s)?([a-z]+)\s(.+?)[.!?]?$/);
  const m = proper && VERBS.has(proper[3]) ? proper : s.match(/^((?:The|A|An)\s)?([A-Za-z][A-Za-z'-]*(?:\s[A-Za-z][A-Za-z'-]*){0,2}?)\s(?:[a-z]+ly\s)?([a-z]+)\s(.+?)[.!?]?$/);
  if (!m) return null;
  const subj = m[2], verb = m[3];
  if (!VERBS.has(verb)) return null;
  const sw = subj.split(' ').filter(w => !/^(?:of|the|and)$/.test(w));
  if (sw.some(w => STOP.has(w.toLowerCase()) || DESCRIBE.has(w.toLowerCase()))) return null;
  if (sw.length > 1 && sw.slice(1).some(w => VERBS.has(w))) return null;
  // a person: written as a name ("Shah Jahan", "Akbar") and not a place or thing
  const name = !m[1] && sw.every(w => /^[A-Z]/.test(w)) && !NOT_PERSON.test(subj) && (sw.length > 1 || properNames.has(subj));
  return { subj: (m[1] || '') + subj, verb, rest: m[4], name };
}

interface Cand { kind: 'q' | 'cloze'; text: string; answer: string; answerKind: 'term' | 'name' | 'number' | 'place'; from: string; why: string; tfTrue?: string; guide?: string }

// ── 2. make the questions ─────────────────────────────────────────────
export function questionsFromNotes(notes: string, opts: { max?: number; types?: QType[]; unsure?: string[] } = {}): DraftQuestion[] {
  const max = Math.min(Math.max(opts.max ?? 12, 1), 40);
  const enabled: QType[] = (opts.types?.length ? opts.types : ['mcq', 'short', 'true_false', 'fill_blank']).filter((t, i, a) => a.indexOf(t) === i) as QType[];
  let sents = splitSentences(String(notes || '').slice(0, 20000));
  // words the page reader was not sure of (blurry photo): do not build questions on those sentences
  if (opts.unsure?.length) {
    const bad = new Set(opts.unsure.map(w => w.toLowerCase()));
    const sure = sents.filter(s => !s.text.toLowerCase().split(/[^a-z0-9'-]+/).some(w => bad.has(w)));
    if (sure.length >= 2) sents = sure;
  }
  if (!sents.length) return [];
  const all = sents.map(s => s.text).join(' ');
  const r = rng(hash(notes));

  // pools of same-kind words, for wrong options
  const terms = new Map<string, string>();   // other words: nouns of the notes
  const concepts = new Map<string, string>(); // key terms: defined words, subjects, named things, places in the topic
  const defined = new Map<string, string>();  // words the notes define ("Stroma: …", "A stanza is …")
  const names = new Map<string, string>();
  const numbers = new Map<string, string>();
  const addTerm = (t: string) => { const k = t.toLowerCase(); if (k.length >= 3 && !STOP.has(k) && !DESCRIBE.has(k) && !/(ly|ing)$/.test(k) && !terms.has(k)) terms.set(k, t); };
  properNames = new Set<string>();
  for (const s of sents) for (const m of s.text.matchAll(/(?<=\s)([A-Z][a-z]+)/g)) if (!/^(?:The|A|An|In|On|At|It|This|When|While|For|But)$/.test(m[1])) properNames.add(m[1]);
  const people = new Map<string, string>();
  const addConcept = (t: string | null | undefined) => { if (!t) return; const k = t.toLowerCase(); if (k.length >= 3 && !STOP.has(k) && !DESCRIBE.has(k) && !concepts.has(k)) concepts.set(k, t); };
  for (const s of sents) {
    if (s.term) { addTerm(s.term); addConcept(s.term); defined.set(s.term.toLowerCase(), s.term); }
    const sub = splitSubject(s.text); if (sub) { const b = sub.subj.replace(/^(The|A|An)\s/, ''); if (sub.name) names.set(b.toLowerCase(), b); else addConcept(b); }
    for (const m of s.text.matchAll(/\b(?:called|named|known as)\s([a-z][\w-]+)/gi)) addConcept(m[1]);
    for (const m of s.text.matchAll(/\b(?:in|into|through|via|by)\s(?:the\s)?([a-z][\w-]{4,})\b/g)) if (/s$|um$|em$|ma$|ta$|on$/.test(m[1]) && !/(ing|ed|ly|ous|al|ive)$/.test(m[1])) addConcept(m[1]);
    for (const m of s.text.matchAll(/\b(\d{1,4}(?:[.,]\d+)?)(\s?(?:%|percent|km|kg|cm|mm|m|g|l|ml|N|years?|degrees?|°C|°F))?\b/g)) numbers.set(m[0].trim(), m[0].trim());
    // whole names only ("Shah Jahan", not "Jahan"): the word before must be a small word
    for (const m of s.text.matchAll(/(?<=(?:^|[\s(])[a-z][\w']*[,;]?\s)([A-Z][a-z]+(?:\s(?:of\s(?:the\s)?)?[A-Z][a-z]+){0,4})/g)) if (!STOP.has(m[1].toLowerCase())) names.set(m[1].toLowerCase(), m[1]);
    if (sub?.name) { const b = sub.subj; people.set(b.toLowerCase(), b); }
    for (const m of s.text.matchAll(/\bby\s([A-Z][a-z]+(?:\s[A-Z][a-z]+){0,2})/g)) if (!NOT_PERSON.test(m[1])) people.set(m[1].toLowerCase(), m[1]);
    for (const m of s.text.matchAll(/\b(?:king|queen|emperor|wife|son|daughter|father|mother|leader|scientist)\s([A-Z][a-z]+(?:\s[A-Z][a-z]+){0,2})/g)) people.set(m[1].toLowerCase(), m[1]);
    // nouns: words after "the / a / of / called / through / via …" (an adjective in between is skipped)
    for (const m of s.text.matchAll(/\b(?:the|a|an|of|called|named|through|via|into|as|in|by|its|their)\s+(?:[a-z]+\s)?([a-z][a-z-]{3,})\b/g)) addTerm(m[1]);
  }

  /** three wrong options of the same kind as the answer, none of them already in the question */
  const wrongOptions = (answer: string, kind: Cand['answerKind'], question: string): string[] | null => {
    let pool: string[];
    if (kind === 'number') {
      pool = [...numbers.values()];
      const n = parseFloat(answer.replace(/,/g, '')), unit = answer.replace(/^[\d.,]+\s?/, '');
      if (!isNaN(n)) for (const f of (Number.isInteger(n) && n > 1000 && n < 2100 ? [-30, -12, 18, 45, -50] : [0.5, 2, 1.5, 0.75, 3])) {
        const v = Number.isInteger(n) && n > 1000 && n < 2100 ? n + f : Math.round(n * f * 100) / 100;
        if (v > 0 && v !== n) pool.push(`${v}${unit ? (answer.includes(' ') ? ' ' : '') + unit : ''}`);
      }
      pool = pool.filter(p => p.replace(/^[\d.,]+\s?/, '') === unit);
    } else if (kind === 'name') {
      const persons = [...people.values()].filter(p => !NOT_PERSON.test(p));
      pool = /^Who\s/.test(question) ? persons : [...names.values()].filter(p => NOT_PERSON.test(p) === NOT_PERSON.test(answer) || !persons.includes(p));
    }
    else {
      // key terms of the topic first, then other nouns of the notes (same singular / plural first)
      const adjectiveLike = (p: string) => /-(?:filled|dependent|based|like|shaped|free)$|(?:ous|ive|ful|less|able|ible|ical|ary)$/i.test(p);
      const near = (list: string[]) => list.filter(p => !adjectiveLike(p))
        .sort((a, b) => (+(plural(a) !== plural(answer)) - +(plural(b) !== plural(answer))) || Math.abs(a.length - answer.length) - Math.abs(b.length - answer.length));
      const key = near([...concepts.values()]);
      const more = near([...terms.values()].filter(p => !concepts.has(p.toLowerCase())));
      pool = [...key, ...more];
    }
    const a = answer.toLowerCase();
    const seen = new Set<string>([a]);
    const ok = pool.filter(p => {
      const k = p.toLowerCase();
      if (seen.has(k) || k.includes(a) || a.includes(k) || has(question, p) || has(question, p.replace(/s$/, ''))) return false;
      seen.add(k); return true;
    });
    const keyFirst = kind === 'term' ? ok.filter(p => concepts.has(p.toLowerCase())) : [];
    if (kind === 'term' && keyFirst.length < 2 && concepts.size >= 4) return null;
    const top = keyFirst.length >= 3 ? keyFirst.slice(0, 6) : kind === 'term' ? [...keyFirst, ...ok.filter(p => !concepts.has(p.toLowerCase()))].slice(0, Math.max(5, keyFirst.length + 2)) : ok;
    const pick = keyFirst.length >= 3 || kind !== 'term' ? [...top].sort(() => r() - 0.5).slice(0, 3) : [...keyFirst, ...top.filter(p => !keyFirst.includes(p)).sort(() => r() - 0.5)].slice(0, 3);
    return pick.length === 3 ? pick : null;
  };

  /** the real questions one sentence can give */
  let lastSubject = '';
  const fromSentence = (s: Sent): Cand[] => {
    let t = s.text; const c: Cand[] = [];
    // "It takes place in the leaves" → "Photosynthesis takes place in the leaves"
    if (/^(?:It|This)\s/.test(t) && lastSubject) t = t.replace(/^(?:It|This)\s/, lastSubject + ' ');
    else if (/^(?:It|This|They|These|He|She)\s/.test(t)) return c;
    const sj = s.term ? (/^The\s/.test(s.text) ? 'The ' + lowerFirst(s.term) : s.art ? upperFirst(s.art) + ' ' + lowerFirst(s.term) : upperFirst(s.term)) : splitSubject(t)?.subj;
    if (sj) lastSubject = upperFirst(sj).replace(/^An?\s/, 'The ');
    // definitions
    if (s.term && s.def) {
      const def = s.def.split(/;|\swhile\s/)[0].trim();
      const be = plural(s.term) ? 'are' : 'is';
      // a word from a list keeps its capital ("Venus") unless the notes also write it in small letters
      const word = s.listed && !new RegExp(`\\b${esc(s.term.toLowerCase())}\\b`).test(all) ? s.term : lowerFirst(s.term);
      c.push({ kind: 'q', text: `What ${be} ${s.art ? s.art + ' ' : ''}${word}?`, answer: s.term, answerKind: 'term', from: t, why: 'def-short', guide: upperFirst(s.def) });
      c.push({ kind: 'q', text: /^(?:the|a|an)\s/i.test(def) ? `Which of these ${be} ${lowerFirst(def)}?` : `Which of these is described here: “${upperFirst(def)}”?`, answer: s.term, answerKind: 'term', from: t, why: 'def-mcq', tfTrue: t });
    }
    let m: RegExpMatchArray | null;
    // "X occurs / takes place / is found in Y"
    if ((m = t.match(/^((?:The\s)?[A-Za-z][\w-]*(?:\s[\w-]+){0,3}?)\s(occurs?|takes? place|happens?|(?:is|are) (?:found|located|stored|made|produced))\s(?:mainly\s|mostly\s|only\s)?in\s(.+?)[.!?]?$/))) {
      const where = headOf(m[3]);
      if (where) {
        const v = m[2];
        const q = /^(?:is|are)\s/.test(v) ? `Where ${v.split(' ')[0]} ${lowerFirst(m[1])} ${v.split(' ')[1]}?` : `Where does ${lowerFirst(m[1])} ${v.startsWith('take') ? 'take place' : v.replace(/s$/, '')}?`;
        c.push({ kind: 'q', text: q, answer: where, answerKind: /^[A-Z]/.test(where) ? 'name' : 'term', from: t, why: 'where' });
      }
    }
    // "… leaf pores called stomata" → "What are these leaf pores called?"
    if ((m = t.match(/^(.*?\b(?:the\s|a\s|an\s)?((?:[a-z-]+\s){0,2}[a-z-]+))\s(?:is |are )?(?:called|known as|named)\s([A-Za-z][\w-]*(?:\s[A-Za-z][\w-]*)?)/i))) {
      const tail = m[1].trim().split(' '); const tw: string[] = [];
      while (tail.length && tw.length < 2 && !STOP.has(tail[tail.length - 1].toLowerCase())) tw.unshift(tail.pop()!);
      const thing = tw.join(' '), name = m[3];
      if (thing && !STOP.has(name.toLowerCase()) && m[1].split(' ').length >= 3) {
        const lead = m[1].replace(/,\s*$/, '').replace(/\s(?:is|are)$/, '');
        c.push({ kind: 'q', text: `${upperFirst(lead)}. What ${plural(thing) ? 'are these' : 'is this'} ${thing.toLowerCase()} called?`, answer: name, answerKind: /^[A-Z]/.test(name) && !/^[A-Z][a-z]+$/.test(name) ? 'name' : 'term', from: t, why: 'called' });
      }
    }
    // "X is measured in newtons"
    if ((m = t.match(/^((?:The\s)?[A-Za-z][\w-]*(?:\s[\w-]+){0,2}?)\s(is|are)\smeasured\sin\s(.+?)[.!?]?$/))) {
      const unit = headOf(m[3]); if (unit) c.push({ kind: 'q', text: `What ${m[2]} ${lowerFirst(m[1])} measured in?`, answer: unit, answerKind: 'term', from: t, why: 'measured' });
    }
    // "The heart has four chambers"
    if ((m = t.match(/^((?:The\s)?[A-Za-z][\w-]*(?:\s[\w-]+){0,2}?)\s(has|have|had)\s(?:about\s)?(\d+|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s([a-z][\w-]*)/))) {
      const n = NUMBER_WORDS[m[3]] ?? Number(m[3]);
      c.push({ kind: 'q', text: `How many ${m[4].replace(/:$/, '')} ${m[2] === 'had' ? 'did' : m[2] === 'has' ? 'does' : 'do'} ${lowerFirst(m[1])} have?`, answer: String(n), answerKind: 'number', from: t, why: 'how-many' });
    }
    const sub = splitSubject(t);
    if (sub) {
      const S = sub.subj, sBare = S.replace(/^(?:The|A|An)\s/, ''), who = sub.name ? 'Who' : 'What';
      const rest = sub.rest.replace(/[.!?]$/, '').split(/,\s(?:and|but|while|so|which|where|when|who)\s|;\s|:\s/)[0];
      const passive = /^(is|are|was|were)$/.test(sub.verb) && (m = rest.match(/^((?:first|also|often|mainly|widely|usually|later|largely|mostly|slowly|finally)\s)?((?!first|most|just|almost|about|not)[a-z]+(?:ed|en|t)|made|built|found|held|led|won|fought|sent|set|put|cut|born)\b\s?(.*)$/));
      if (passive && m) {
        const adv = m[1] || '', part = m[2], after = m[3];
        const beforeBy = after.split(/(?:^|\s)by\s/)[0];
        const byM = /,|\b(?:when|while|because|that|which|if|where|after|before|until|as)\b/.test(beforeBy) ? null : after.match(/(?:^|\s)by\s(.+)$/), inYear = after.match(/(?:^|\s)in\s(?:(?:January|February|March|April|May|June|July|August|September|October|November|December)\s)?(\d{3,4})\b/);
        const pres = part;
        const past = IRREGULAR[part]?.[1] || part;
        if (byM) {
          const agent = headOf(byM[1].replace(/\s(?:in|on)\s(?:[A-Z][a-z]+\s)?\d{3,4}.*$/, ''));
          const obj = lowerFirst(S);
          if (agent) {
            const agentName = /^[A-Z]/.test(agent) || /\b(?:people|senators|soldiers|scientists|workers|farmers|leaders|rulers|kings?|queens?|members|citizens|students|teachers|doctors|traders|merchants|monks|priests|explorers|sailors|rebels|nobles)\b/i.test(agent);
            c.push({ kind: 'q', text: `${agentName ? 'Who' : 'What'} ${adv}${/^(was|were)$/.test(sub.verb) ? past : presentForm(part, pres)} ${obj}?`, answer: agent, answerKind: agentName ? 'name' : 'term', from: t, why: 'by-agent' });
          }
        }
        if (inYear) c.push({ kind: 'q', text: `In which year ${sub.verb} ${lowerFirst(S)} ${adv}${part}?`, answer: inYear[1], answerKind: 'number', from: t, why: 'year' });
        if (!byM && !inYear && sBare.split(' ').length <= 2 && rest.length < 120) {
          c.push({ kind: 'q', text: `${who === 'Who' ? 'Who' : 'What'} ${sub.verb === 'are' ? 'is' : sub.verb === 'were' ? 'was' : sub.verb} ${rest}?`, answer: sBare, answerKind: sub.name ? 'name' : 'term', from: t, why: 'subject-passive' });
        }
      } else if (sub.name && /^(is|was)$/.test(sub.verb) && /^(?:the|a|an)\s/.test(rest) && rest.length < 120) {
        c.push({ kind: 'q', text: `Who ${sub.verb} ${rest}?`, answer: sBare, answerKind: 'name', from: t, why: 'who-was' });     // "Who was the king of France?"
      } else if (!/^(is|are|was|were|has|have|had)$/.test(sub.verb) && rest.length < 140 && !has(rest, sBare)) {
        // "Chlorophyll absorbs light", "Shah Jahan built the Taj Mahal in Agra"
        const place = /^[A-Z]/.test(sBare) && (NOT_PERSON.test(sBare) || properNames.has(sBare.split(' ')[0]));
        c.push({ kind: 'q', text: `${who} ${sub.verb} ${rest}?`, answer: sBare, answerKind: sub.name || place ? 'name' : 'term', from: t, why: 'subject' });
      }
    }
    return c;
  };

  /** fill in the blank: the most telling word of the sentence becomes ___ */
  const cloze = (s: Sent, used: Set<string>): Cand | null => {
    const t = s.text;
    const cands: { w: string; kind: Cand['answerKind']; score: number }[] = [];
    if (s.term && has(t, s.term)) cands.push({ w: s.term, kind: 'term', score: 5 });
    for (const [, v] of names) if (has(t, v) && t.indexOf(v) > 0) cands.push({ w: v, kind: 'name', score: 4 });
    for (const [, v] of numbers) if (has(t, v)) cands.push({ w: v, kind: 'number', score: 3.5 });
    for (const [k, v] of terms) if (has(t, v) && k.length >= 5) cands.push({ w: v, kind: 'term', score: 1 + Math.min(k.length, 12) / 12 });
    const best = cands.filter(x => !used.has(x.w.toLowerCase())).sort((a, b) => b.score - a.score)[0];
    if (!best) return null;
    return { kind: 'cloze', text: t.replace(new RegExp(`(^|[^A-Za-z0-9])${esc(best.w)}(?![A-Za-z0-9])`, 'i'), (_x, p) => `${p}___`), answer: best.w, answerKind: best.kind, from: t, why: 'cloze' };
  };

  /** true/false: only clear statements (a subject and a verb), swapped with a word of the same kind */
  const trueFalse = (s: Sent, used: Set<string>): DraftQuestion | null => {
    const t = s.text;
    if (!/^[A-Z]/.test(t) || !/[.!]$/.test(t) || t.split(' ').length > 30 || /^(?:It|This|That|They|These|Those|He|She)\s/.test(t)) return null;
    if (!/\s(?:is|are|was|were|has|have|had|can|will|[a-z]+(?:s|ed))\s/.test(t)) return null;   // no verb: a fragment
    // the word to swap for a false statement: a key term, a name or a number in this sentence
    const keys: { w: string; kind: Cand['answerKind'] }[] = [];
    for (const v of defined.values()) if (has(t, v)) keys.push({ w: v, kind: 'term' });     // words the notes define: a list of the same kind
    for (const v of names.values()) if (has(t, v) && t.indexOf(v) > 0) keys.push({ w: v, kind: 'name' });
    for (const v of numbers.values()) if (has(t, v) && !/^[0-9]$/.test(v)) keys.push({ w: v, kind: 'number' });
    const key = keys.filter(k => !used.has(k.w.toLowerCase())).sort((a, b) => b.w.length - a.w.length)[0];
    if (!key) return null;
    const truth = r() < 0.5;
    if (truth) return { type: 'true_false', text: t, answerBool: true, from: t, term: key.w };
    const w = (key.kind === 'term'
      ? [...defined.values()].filter(x => x.toLowerCase() !== key.w.toLowerCase() && !has(t, x)).sort(() => r() - 0.5)
      : wrongOptions(key.w, key.kind, t) || []).filter(x =>
      key.kind === 'number' ? true
        : key.kind === 'name' ? NOT_PERSON.test(x) === NOT_PERSON.test(key.w) && people.has(x.toLowerCase()) === people.has(key.w.toLowerCase())
          : defined.has(x.toLowerCase()) && plural(x) === plural(key.w));             // "Stroma is …", not "Stomata is …"
    if (!w.length) return { type: 'true_false', text: t, answerBool: true, from: t, term: key.w };
    const key2 = { answer: key.w };
    const at = t.search(new RegExp(`(^|[^A-Za-z0-9])${esc(key2.answer)}(?![A-Za-z0-9])`, 'i'));
    const swapped = t.replace(new RegExp(`(^|[^A-Za-z0-9])${esc(key2.answer)}(?![A-Za-z0-9])`, 'i'), (_x, p) => p + (at <= 0 ? upperFirst(w[0]) : key.kind === 'term' ? lowerFirst(w[0]) : w[0]));
    return { type: 'true_false', text: swapped, answerBool: false, from: t, term: key2.answer, guide: `False. Correct: ${t}` };
  };

  const shown = (a: string, kind: Cand['answerKind']) => kind === 'term' ? upperFirst(a) : a;
  const out: DraftQuestion[] = [];
  const usedAnswers = new Set<string>(), usedText = new Set<string>();
  let turn = 0;
  for (const s of sents) {
    if (out.length >= max) break;
    const qs = fromSentence(s).filter(q => !usedAnswers.has(q.answer.toLowerCase() + '|' + q.why.split('-')[0]));
    // try the question types in turn, so a mix comes out
    for (let k = 0; k < enabled.length; k++) {
      const type = enabled[(turn + k) % enabled.length];
      let made: DraftQuestion | null = null;
      if (type === 'mcq') {
        for (const q of qs.filter(x => x.why !== 'def-short')) {
          const w = wrongOptions(q.answer, q.answerKind, q.text); if (!w) continue;
          const options = [q.answer, ...w].sort(() => r() - 0.5).map((o, j) => ({ id: String.fromCharCode(97 + j), text: shown(o, q.answerKind), correct: o === q.answer }));
          made = { type, text: q.text, options, from: q.from, term: q.answer }; usedAnswers.add(q.answer.toLowerCase() + '|' + q.why.split('-')[0]); break;
        }
      } else if (type === 'short') {
        const q = qs.find(x => x.why !== 'def-mcq');
        if (q) {
          made = q.why === 'def-short'
            ? { type, text: q.text, accepted: [], guide: q.guide || q.from, from: q.from, term: q.answer }        // the teacher marks the meaning
            : { type, text: q.text, accepted: [q.answer], guide: q.from, from: q.from, term: q.answer };
          usedAnswers.add(q.answer.toLowerCase() + '|' + q.why.split('-')[0]);
        }
      } else if (type === 'true_false') {
        made = trueFalse(s, usedAnswers);
      } else if (type === 'fill_blank') {
        const c = cloze(s, usedAnswers);
        if (c) { made = { type, text: c.text, accepted: [c.answer], from: c.from, term: c.answer }; usedAnswers.add(c.answer.toLowerCase()); }
      }
      if (made && !usedText.has(made.text)) { usedText.add(made.text); out.push(made); turn = (turn + k + 1) % enabled.length; break; }
    }
  }
  return out.slice(0, max);
}

/** "absorbed" → "absorbs", "carried" → "carries", "produced" → "produces" */
function presentForm(part: string, guess: string): string {
  if (IRREGULAR[part]) return IRREGULAR[part][0];
  if (part.endsWith('ied')) return part.slice(0, -3) + 'ies';
  if (/(?:ss|sh|ch|x|z)ed$/.test(part)) return part.slice(0, -2) + 'es';
  if (/([^aeiou])\1ed$/.test(part)) return part.slice(0, -3) + 's';          // "controlled" → "controls"
  if (/(?:[^aeiou]e|[aeiou][^aeiouw]e|ue|ge|ce|se|ze|ve)d$/.test(part) && !/(?:er|or|en)ed$/.test(part)) {
    // produced → produces, released → releases, but absorbed → absorbs, pumped → pumps
    const base = part.slice(0, -1);
    if (/(?:c|s|g|v|z|u)e$/.test(base) || /[aeiou][^aeiou]e$/.test(base)) return base + 's';
  }
  if (part.endsWith('ed')) return part.slice(0, -2) + 's';
  return guess;
}

/** lower-case search words for a question (used by the bank's suggestions) */
export function searchWords(...parts: (string | undefined | null)[]): string[] {
  const set = new Set<string>();
  for (const p of parts) for (const m of String(p || '').toLowerCase().matchAll(/[a-z0-9]{3,}/g)) if (!STOP.has(m[0])) set.add(m[0]);
  return [...set].slice(0, 80);
}
