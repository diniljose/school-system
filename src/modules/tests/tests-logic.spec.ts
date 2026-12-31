import { grade, normalise, blankCount, problemWith } from './grading';
import { questionsFromNotes, searchWords } from './notes-to-questions';

const mcq = { type: 'mcq', options: [{ id: 'a', correct: false }, { id: 'b', correct: true }, { id: 'c' }] };
const multi = { type: 'mcq', multi: true, options: [{ id: 'a', correct: true }, { id: 'b', correct: true }, { id: 'c' }, { id: 'd' }] };

describe('grading', () => {
  it('single-answer mcq: right / wrong / two picks', () => {
    expect(grade(mcq, 2, { choice: ['b'] })).toEqual({ marks: 2, auto: true });
    expect(grade(mcq, 2, { choice: ['a'] })).toEqual({ marks: 0, auto: true });
    expect(grade(mcq, 2, { choice: ['a', 'b'] })).toEqual({ marks: 0, auto: true });
    expect(grade(mcq, 2, null)).toEqual({ marks: 0, auto: true });
  });
  it('multi-answer mcq: all or nothing, or part marks', () => {
    expect(grade(multi, 4, { choice: ['a', 'b'] })).toEqual({ marks: 4, auto: true });
    expect(grade(multi, 4, { choice: ['a'] })).toEqual({ marks: 0, auto: true });
    expect(grade(multi, 4, { choice: ['a'] }, true)).toEqual({ marks: 2, auto: true });
    expect(grade(multi, 4, { choice: ['a', 'c'] }, true)).toEqual({ marks: 0, auto: true });
    expect(grade(multi, 4, { choice: ['a', 'b', 'c'] }, true)).toEqual({ marks: 2, auto: true });
  });
  it('true/false', () => {
    expect(grade({ type: 'true_false', answerBool: false }, 1, { bool: false })).toEqual({ marks: 1, auto: true });
    expect(grade({ type: 'true_false', answerBool: false }, 1, { bool: true })).toEqual({ marks: 0, auto: true });
    expect(grade({ type: 'true_false', answerBool: false }, 1, {})).toEqual({ marks: 0, auto: true });
  });
  it('fill in the blank: case, spaces, alternatives, numbers, several blanks', () => {
    const one = { type: 'fill_blank', text: 'The capital of France is ___.', accepted: ['Paris'] };
    expect(grade(one, 1, { text: ['  paris. '] })).toEqual({ marks: 1, auto: true });
    expect(grade(one, 1, { text: ['Lyon'] })).toEqual({ marks: 0, auto: true });
    const two = { type: 'fill_blank', text: '___ + 2 = ___', accepted: ['2|two', '4'] };
    expect(grade(two, 2, { text: ['Two', '4.0'] })).toEqual({ marks: 2, auto: true });
    expect(grade(two, 2, { text: ['2', '5'] })).toEqual({ marks: 1, auto: true });
  });
  it('short and long answers wait for the teacher unless clearly right or empty', () => {
    expect(grade({ type: 'short', accepted: ['H2O|water'] }, 2, { text: ['Water'] })).toEqual({ marks: 2, auto: true });
    expect(grade({ type: 'short', accepted: ['H2O'] }, 2, { text: ['it is water'] })).toEqual({ pending: true, blank: false });
    expect(grade({ type: 'short' }, 2, { text: ['  '] })).toEqual({ marks: 0, auto: true });
    expect(grade({ type: 'long' }, 5, { text: ['An essay'] })).toEqual({ pending: true, blank: false });
  });
  it('normalise and blanks', () => {
    expect(normalise('“Hello,  World!”')).toBe('hello, world');
    expect(normalise('3.50')).toBe('3.5');
    expect(blankCount('a ___ b _____ c __')).toBe(2);
  });
  it('finds incomplete questions', () => {
    expect(problemWith({ type: 'mcq', text: 'Q', options: [{ id: 'a', text: 'x' } as any, { id: 'b', text: 'y' } as any] }, 1)).toMatch(/right answer/);
    expect(problemWith({ type: 'fill_blank', text: 'No blank', accepted: ['x'] }, 1)).toMatch(/___/);
    expect(problemWith({ type: 'true_false', text: 'Q' }, 1)).toMatch(/True or False/);
    expect(problemWith({ type: 'long', text: 'Describe' }, 5)).toBeNull();
  });
});

const NOTES = `Photosynthesis is the process by which green plants make their own food using sunlight.
It takes place mainly in the leaves, inside tiny structures called chloroplasts.
Chloroplasts contain a green pigment called chlorophyll, which absorbs light energy.
Plants take in carbon dioxide from the air through small pores called stomata.
Water is absorbed by the roots and carried to the leaves through the xylem.
During photosynthesis, oxygen is released into the air as a by-product.
The Indian scientist Jagadish Chandra Bose studied how plants respond to their surroundings in 1901.
About 70 percent of the oxygen in the atmosphere is produced by marine plants and algae.`;

describe('questions from notes', () => {
  const qs = questionsFromNotes(NOTES, { max: 12 });
  it('makes a mix of question types', () => {
    const kinds = new Set(qs.map(q => q.type));
    expect(qs.length).toBeGreaterThanOrEqual(6);
    expect(kinds.has('fill_blank')).toBe(true);
    expect(kinds.has('mcq')).toBe(true);
    expect(kinds.has('true_false')).toBe(true);
    expect(kinds.has('short')).toBe(true);
  });
  it('every draft can be marked', () => {
    for (const q of qs) {
      if (q.type === 'fill_blank') { expect(q.text).toContain('___'); expect(q.accepted![0]).toBeTruthy(); }
      if (q.type === 'mcq') { expect(q.options!.filter(o => o.correct)).toHaveLength(1); expect(q.options!.length).toBeGreaterThanOrEqual(3); expect(new Set(q.options!.map(o => o.text.toLowerCase())).size).toBe(q.options!.length); }
      if (q.type === 'true_false') expect(typeof q.answerBool).toBe('boolean');
    }
  });
  it('a definition becomes a short question', () => {
    expect(questionsFromNotes(NOTES, { types: ['short'] }).map(q => q.text)).toContain('What is photosynthesis?');
  });
  it('same notes give the same drafts; empty notes give none', () => {
    expect(questionsFromNotes(NOTES, { max: 12 })).toEqual(qs);
    expect(questionsFromNotes('  ')).toEqual([]);
  });
  it('can limit to chosen types', () => {
    expect(questionsFromNotes(NOTES, { types: ['mcq'] }).every(q => q.type === 'mcq')).toBe(true);
  });
  it('search words drop small and common words', () => {
    expect(searchWords('The Water cycle', 'and evaporation')).toEqual(['water', 'cycle', 'evaporation']);
  });
});

describe('questions from notes: real questions (pasted AI answer with formulas)', () => {
  const PASTED = [
    'AI Overview',
    'Photosynthesis is the biochemical process by which plants, algae, and certain bacteria convert light energy into chemical energy stored in glucose.',
    '1. Overall Chemical Equation',
    '6\\text{CO}_2 + 6\\text{H}_2\\text{O} \\xrightarrow{\\text{Light energy & Chlorophyll}} \\text{C}_6\\text{H}_{12}\\text{O}_6 + 6\\text{O}_2',
    '• Reactants. Carbon dioxide (\\(\\text{CO}_{2}\\)) enters through leaf pores called stomata, and water (\\(\\text{H}_2\\text{O}\\)) is absorbed by roots and transported via xylem.',
    '2. Site of Photosynthesis',
    'Photosynthesis occurs in the chloroplasts of green plant cells (primarily in the leaf mesophyll).',
    '• Chlorophyll. The green pigment inside chloroplasts that absorbs red and blue wavelengths of light while reflecting green light.',
    '• Thylakoids. Flattened membrane sacs stacked into grana; site of the light-dependent reactions.',
    '• Stroma. The fluid-filled space surrounding the thylakoids; site of the Calvin cycle.',
  ].join('\n');
  const all = questionsFromNotes(PASTED, { max: 20 });
  it('no formula code anywhere', () => {
    expect(JSON.stringify(all)).not.toMatch(/\\\\|text\{|xrightarrow|_\{/);
  });
  it('multiple choice is always a real question with four different options, the answer among them', () => {
    const mcq = questionsFromNotes(PASTED, { types: ['mcq'], max: 20 });
    expect(mcq.length).toBeGreaterThanOrEqual(4);
    for (const q of mcq) {
      expect(q.text).toMatch(/\?$/);
      expect(q.text).not.toContain('___');
      expect(new Set(q.options!.map(o => o.text.toLowerCase())).size).toBe(4);
      expect(q.options!.filter(o => o.correct)).toHaveLength(1);
    }
    expect(mcq.map(q => q.text)).toEqual(expect.arrayContaining(['Where does photosynthesis occur?', 'Which of these is the green pigment inside chloroplasts that absorbs red and blue wavelengths of light?']));
    expect(mcq.find(q => q.text === 'Where does photosynthesis occur?')!.options!.find(o => o.correct)!.text).toBe('Chloroplasts');
  });
  it('"called" sentences ask for the name', () => {
    const q = questionsFromNotes(PASTED, { types: ['short'], max: 20 }).find(x => /called\?$/.test(x.text))!;
    expect(q.text).toBe('Carbon dioxide enters through leaf pores. What are these leaf pores called?');
    expect(q.accepted).toEqual(['stomata']);
  });
  it('no blanks unless "fill in the blank" is chosen', () => {
    const qs = questionsFromNotes(PASTED, { types: ['mcq', 'short', 'true_false'], max: 20 });
    expect(qs.length).toBeGreaterThan(3);
    expect(qs.every(q => q.type !== 'fill_blank' && !q.text.includes('___'))).toBe(true);
  });
  it('history: who, when', () => {
    const t = 'The Mughal Empire was founded in 1526 by Babur after he defeated Ibrahim Lodi. Shah Jahan built the Taj Mahal in Agra. Louis XVI was the king of France at that time. The monarchy was abolished in 1792.';
    const texts = questionsFromNotes(t, { types: ['short'], max: 20 }).map(q => q.text);
    expect(texts).toEqual(expect.arrayContaining(['Who founded the Mughal Empire?', 'Who built the Taj Mahal in Agra?', 'Who was the king of France at that time?', 'In which year was the monarchy abolished?']));
  });
  it('"It …" uses the subject of the sentence before; "how many"', () => {
    const t = 'The heart is a muscular organ about the size of a closed fist. It has four chambers: the right atrium, the right ventricle, the left atrium and the left ventricle.';
    expect(questionsFromNotes(t, { types: ['short'], max: 5 }).map(q => q.text)).toContain('How many chambers does the heart have?');
  });
});

