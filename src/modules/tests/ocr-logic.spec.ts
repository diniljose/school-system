import { doubtfulWords, OcrEngine } from './ocr-engine';
import { turn, resize, sharpen, toPgm } from './ocr-image';
import { questionsFromNotes } from './notes-to-questions';

describe('reading pages: helpers', () => {
  it('flags misread words but not real words, names, British spellings or numbers', () => {
    const w = doubtfulWords('To find 15% of 240, mubkiply it. The centre of the Earth; the oesophagus and xylem. Mawsynram gets rain. A by-product, run-off; Babur won in 1526.');
    expect(w).toEqual(['mubkiply']);
  });
  it('turns a picture the right way', () => {
    const g = Uint8Array.from([1, 2, 3, 4, 5, 6]);                      // 3 wide, 2 high
    expect(Array.from(turn({ g, W: 3, H: 2 }, 90).g)).toEqual([4, 1, 5, 2, 6, 3]);
    expect(Array.from(turn({ g, W: 3, H: 2 }, 270).g)).toEqual([3, 6, 2, 5, 1, 4]);
    expect(Array.from(turn({ g, W: 3, H: 2 }, 180).g)).toEqual([6, 5, 4, 3, 2, 1]);
  });
  it('resizes, sharpens and packs a grey picture', () => {
    const g = new Uint8Array(16).fill(200);
    expect(resize(g, 4, 4, 8, 8).every(v => v === 200)).toBe(true);
    expect(sharpen(g, 4, 4).every(v => v === 200)).toBe(true);
    expect(toPgm(g, 4, 4).subarray(0, 11).toString()).toBe('P5\n4 4\n255\n');
  });
  it('drops junk lines and keeps real ones, numbers in tables included', () => {
    const e = new OcrEngine();
    const line = (text: string, confidence: number, words: [string, number][]) => ({ text, confidence, words: words.map(([t, c]) => ({ text: t, confidence: c })) });
    const d = { blocks: [{ paragraphs: [{ lines: [
      line('Photosynthesis makes food.', 95, [['Photosynthesis', 96], ['makes', 95], ['food.', 95]]),
      line('~ ;: ,', 20, [['~', 20], [';:', 20], [',', 20]]),
      line('Jupiter 95', 92, [['Jupiter', 93], ['95', 91]]),
      line('pes', 35, [['pes', 35]]),
      line('Plants need water and light.', 94, [['Plants', 95], ['need', 94], ['water', 94], ['and', 95], ['light.', 93]]),
    ] }] }] };
    expect(e.keepRealLines(d)).toBe('Photosynthesis makes food.\nJupiter 95\nPlants need water and light.');
  });
  it('a picture with a few stray letters gives no text', () => {
    const e = new OcrEngine();
    expect(e.keepRealLines({ blocks: [{ paragraphs: [{ lines: [{ text: 'VG ad', confidence: 85, words: [{ text: 'VG', confidence: 85 }, { text: 'ad', confidence: 85 }] }] }] }] })).toBe('');
  });
  it('does not build questions on sentences with misread words when there is enough else', () => {
    const text = 'Photosynthesis takes place in the leaves. Chlorophyll is a green pigment. To find the answer, mubkiply the numbers. Water travels up through the xylem.';
    const q = questionsFromNotes(text, { max: 20, unsure: ['mubkiply'] });
    expect(q.length).toBeGreaterThan(0);
    expect(q.some(x => JSON.stringify(x).includes('mubkiply'))).toBe(false);
  });
});
