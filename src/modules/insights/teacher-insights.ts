import { band, clamp, mean, monthLabel, round1, weighted } from './stats';
import { ExamInfo } from './student-insights';

/**
 * Teaching impact: for every subject a teacher teaches in a class section, how the students did
 * while this teacher taught them, how much the same students improved since the teacher took over,
 * and how that compares with the other sections of the same class over the same time.
 * Pure function over plain data.
 */

export interface TeachingSlot { classId: string; className: string; section: string; subjectId: string; subjectName: string; from: Date; to: Date | null; current: boolean }
export interface SubjectMark { studentId: string; examId: string; subjectId: string; classId: string; section: string; pct: number }
export interface TeacherInput {
  teacher: { id: string; name: string; firstName: string; department?: string; designation?: string; photo?: string };
  passMark: number;
  slots: TeachingSlot[];
  exams: ExamInfo[];
  /** marks in the subjects this teacher teaches, for every student who was ever in one of the teacher's sections */
  marks: SubjectMark[];
  studentNames: Map<string, string>;
}

const BANDS: { key: string; label: string; min: number; max: number }[] = [
  { key: 'fail', label: 'Below pass', min: -1, max: 0 },
  { key: 'c', label: 'Pass to 50', min: 0, max: 50 },
  { key: 'b', label: '50 to 65', min: 50, max: 65 },
  { key: 'a', label: '65 to 80', min: 65, max: 80 },
  { key: 'top', label: '80 and above', min: 80, max: 101 },
];
const SCORE_LEVEL: [number, string][] = [[80, 'Excellent'], [65, 'Good'], [50, 'Fair']];

export function analyseTeacher(inp: TeacherInput) {
  const { passMark } = inp;
  const examDate = new Map(inp.exams.map(e => [e.id, e.date ? new Date(e.date).getTime() : 0]));
  const examOrder = new Map(inp.exams.map((e, i) => [e.id, i]));
  const name = (id: string) => inp.studentNames.get(id) || 'Student';

  const everyone = new Set<string>();
  const slots = inp.slots.map(slot => analyseSlot(slot));
  const withData = slots.filter(s => s.status === 'ok');

  function analyseSlot(slot: TeachingSlot) {
    const from = new Date(slot.from).getTime();
    const to = slot.to ? new Date(slot.to).getTime() : Infinity;
    const during = (examId: string) => { const d = examDate.get(examId) ?? 0; return d >= from && d <= to; };
    const subj = inp.marks.filter(m => m.subjectId === slot.subjectId);
    // the students this teacher taught here: in this class section, in an exam while the teacher taught it
    const under = subj.filter(m => m.classId === slot.classId && m.section === slot.section && during(m.examId));
    const cohort = new Set(under.map(m => m.studentId));
    cohort.forEach(id => everyone.add(id));
    const label = `${slot.className}${slot.section ? ' ' + slot.section : ''} · ${slot.subjectName}`;
    const baseOut = { ...slot, key: `${slot.classId}|${slot.section}|${slot.subjectId}`, label, since: slot.from, until: slot.to };
    if (!cohort.size) {
      return { ...baseOut, status: 'no-exams' as const, students: 0, message: `No ${slot.subjectName} exam results in ${slot.className}${slot.section ? ' ' + slot.section : ''} since ${monthLabel(slot.from)} yet.` };
    }

    // exam-by-exam: the same students (wherever they were), and the other sections of the class they were in
    const examIds = [...new Set(subj.filter(m => cohort.has(m.studentId)).map(m => m.examId))].sort((a, b) => (examOrder.get(a)! - examOrder.get(b)!));
    const series = examIds.map(eid => {
      const mine = subj.filter(m => m.examId === eid && cohort.has(m.studentId));
      // the class those students were in for this exam (usually one), so "other sections" compares like with like
      const cls = mode(mine.map(m => m.classId));
      const secs = new Set(mine.filter(m => m.classId === cls).map(m => m.section));
      const others = subj.filter(m => m.examId === eid && m.classId === cls && !secs.has(m.section) && !cohort.has(m.studentId));
      const e = inp.exams.find(x => x.id === eid)!;
      return {
        // counts for this teacher only when the students were in this teacher's class at the time
        examId: eid, name: e.name, month: monthLabel(e.date), date: e.date, withTeacher: during(eid) && cls === slot.classId,
        otherSections: new Set(others.map(m => m.section)).size,
        avg: round1(mean(mine.map(m => m.pct))!), students: mine.length,
        passRate: round1((mine.filter(m => m.pct >= passMark).length / mine.length) * 100),
        others: others.length >= 3 ? round1(mean(others.map(m => m.pct))!) : null,
      };
    });
    const withT = series.filter(s => s.withTeacher);
    // "before" = exams of the same students before their first exam with this teacher
    const firstWith = withT.length ? (examDate.get(withT[0].examId) ?? 0) : from;
    const beforeT = series.filter(s => !s.withTeacher && (examDate.get(s.examId) ?? 0) < Math.min(firstWith, Math.max(from, firstWith)));
    const underMarks = under;
    const average = round1(mean(underMarks.map(m => m.pct))!);
    const passRate = round1((underMarks.filter(m => m.pct >= passMark).length / underMarks.length) * 100);
    const latest = withT[withT.length - 1];

    // growth of the same students: last exam before this teacher → latest exam with this teacher
    // (or first → latest exam with this teacher, when there is nothing before)
    const startExam = beforeT.length ? beforeT[beforeT.length - 1] : withT.length >= 2 ? withT[0] : null;
    const growthKind: 'before-after' | 'during' | 'none' = beforeT.length ? 'before-after' : startExam ? 'during' : 'none';
    let growth: number | null = null, othersGrowth: number | null = null, paired = 0;
    const movers: { studentId: string; name: string; from: number; to: number; change: number }[] = [];
    if (startExam && latest && startExam.examId !== latest.examId) {
      const a = new Map(subj.filter(m => m.examId === startExam.examId && cohort.has(m.studentId)).map(m => [m.studentId, m.pct]));
      const b = new Map(subj.filter(m => m.examId === latest.examId && cohort.has(m.studentId)).map(m => [m.studentId, m.pct]));
      const diffs: number[] = [];
      for (const [sid, p2] of b) if (a.has(sid)) { const d = p2 - a.get(sid)!; diffs.push(d); movers.push({ studentId: sid, name: name(sid), from: round1(a.get(sid)!), to: round1(p2), change: round1(d) }); }
      paired = diffs.length;
      if (paired) growth = round1(mean(diffs)!);
      if (startExam.others != null && latest.others != null) othersGrowth = round1(latest.others - startExam.others);
    }
    // fair growth = how much more (or less) these students grew than the other sections over the same time
    const fairGrowth = growth != null && othersGrowth != null ? round1(growth - othersGrowth) : null;
    const gaps = withT.filter(s => s.others != null).map(s => s.avg - (s.others as number));
    const vsOthers = gaps.length ? round1(mean(gaps)!) : null;

    const score = weighted([
      { value: average, weight: 0.35 },
      { value: passRate, weight: 0.2 },
      { value: fairGrowth != null ? clamp(50 + fairGrowth * 3) : growth != null ? clamp(50 + growth * 3) : null, weight: 0.3 },
      { value: vsOthers != null ? clamp(50 + vsOthers * 3) : null, weight: 0.15 },
    ], 0.5)!;
    const nStudents = cohort.size;
    const confidence = withT.length >= 2 && nStudents >= 15 ? 'high' : withT.length >= 1 && nStudents >= 8 ? 'medium' : 'low';

    const latestMarks = latest ? subj.filter(m => m.examId === latest.examId && cohort.has(m.studentId)) : [];
    const distribution = BANDS.map(b => ({ key: b.key, label: b.label, count: latestMarks.filter(m => (b.key === 'fail' ? m.pct < passMark : m.pct >= Math.max(b.min, passMark) && m.pct < b.max)).length }));
    const needHelp = latestMarks.filter(m => m.pct < passMark).sort((x, y) => x.pct - y.pct).slice(0, 8).map(m => ({ studentId: m.studentId, name: name(m.studentId), pct: round1(m.pct) }));
    movers.sort((x, y) => y.change - x.change);

    return {
      ...baseOut, status: 'ok' as const, students: nStudents, examsWithTeacher: withT.length,
      average, passRate, latest: latest ? { exam: latest.name, avg: latest.avg, passRate: latest.passRate, others: latest.others, otherSections: latest.otherSections } : null,
      growth, growthKind, growthFrom: startExam?.name || null, growthTo: latest?.name || null, paired, othersGrowth, fairGrowth, vsOthers,
      score: Math.round(score), level: band(Math.round(score), SCORE_LEVEL, 'Needs support'), confidence,
      series, distribution, improved: movers.filter(m => m.change > 0).slice(0, 5), declined: movers.filter(m => m.change < 0).slice(-5).reverse(), needHelp,
      story: storyOf(label, average, passRate, growth, growthKind, fairGrowth, vsOthers, startExam?.name, latest?.name),
    };
  }

  // ── overall ──
  type Ok = Extract<ReturnType<typeof analyseSlot>, { status: 'ok' }>;
  const ok = withData as Ok[];
  const studentsTaught = everyone.size;
  const wavg = (f: (s: Ok) => number | null) => {
    const xs = ok.filter(s => f(s) != null);
    const w = xs.reduce((a, s) => a + s.students, 0);
    return w ? round1(xs.reduce((a, s) => a + (f(s) as number) * s.students, 0) / w) : null;
  };
  const overall = ok.length ? {
    score: Math.round(wavg(s => s.score)!), level: band(Math.round(wavg(s => s.score)!), SCORE_LEVEL, 'Needs support'),
    average: wavg(s => s.average), passRate: wavg(s => s.passRate), growth: wavg(s => s.growth), fairGrowth: wavg(s => s.fairGrowth), vsOthers: wavg(s => s.vsOthers),
    students: studentsTaught, sections: ok.length,
    confidence: ok.some(s => s.confidence === 'high') ? 'high' : ok.some(s => s.confidence === 'medium') ? 'medium' : 'low',
  } : null;

  const highlights: { tone: 'good' | 'warn' | 'info'; text: string }[] = [];
  if (ok.length) {
    const best = [...ok].sort((a, b) => b.score - a.score)[0];
    highlights.push({ tone: 'good', text: `Best results: ${best.label}, ${best.average}% average and ${best.passRate}% passing.` });
    const grew = [...ok].filter(s => (s.fairGrowth ?? s.growth ?? 0) >= 3).sort((a, b) => (b.fairGrowth ?? b.growth!) - (a.fairGrowth ?? a.growth!))[0];
    if (grew) highlights.push({ tone: 'good', text: `${grew.label}: students improved by ${grew.growth} marks ${grew.growthKind === 'before-after' ? `since ${inp.teacher.firstName} took over` : 'over the year'}${grew.fairGrowth != null ? `, ${grew.fairGrowth > 0 ? grew.fairGrowth + ' more' : Math.abs(grew.fairGrowth) + ' less'} than the other sections` : ''}.` });
    const weak = [...ok].sort((a, b) => a.score - b.score)[0];
    if (weak && weak !== best && (weak.score < 55 || (weak.fairGrowth ?? 0) <= -4)) {
      const one = weak.latest?.otherSections === 1 ? ' (compared with only one other section, so read this with care)' : '';
      highlights.push({ tone: 'warn', text: `Needs attention: ${weak.label}, ${weak.average}% average${weak.fairGrowth != null && weak.fairGrowth < 0 ? `, improving ${Math.abs(weak.fairGrowth)} marks less than the other sections${one}` : ''}.` });
    }
    const help = ok.reduce((a, s) => a + s.needHelp.length, 0);
    if (help) highlights.push({ tone: 'warn', text: `${help} ${help === 1 ? 'student is' : 'students are'} below the pass mark in the latest exam.` });
  }
  const noData = slots.filter(s => s.status !== 'ok');
  if (noData.length) highlights.push({ tone: 'info', text: `${noData.length} of ${slots.length} classes have no exam results with ${inp.teacher.firstName} yet.` });

  // grouped by subject for the subject summary
  const bySubject = [...new Set(ok.map(s => s.subjectName))].map(n => {
    const xs = ok.filter(s => s.subjectName === n);
    const w = xs.reduce((a, s) => a + s.students, 0);
    return { subject: n, sections: xs.length, students: w, average: round1(xs.reduce((a, s) => a + s.average * s.students, 0) / w), score: Math.round(xs.reduce((a, s) => a + s.score * s.students, 0) / w) };
  }).sort((a, b) => b.score - a.score);

  const beforeAfter = ok.filter(s => s.growthKind === 'before-after' && s.growth != null).map(s => {
    const b = s.series.filter(x => !x.withTeacher).slice(-1)[0];
    return { label: s.label, before: b?.avg ?? null, after: s.latest?.avg ?? null, othersBefore: b?.others ?? null, othersAfter: s.latest?.others ?? null, change: s.growth, fairGrowth: s.fairGrowth };
  });

  /** why there is nothing yet: no marks at all, or only marks from before this teacher started */
  function noneMessage() {
    const first = inp.teacher.firstName;
    const starts = inp.slots.map(x => new Date(x.from).getTime());
    const earliest = Math.min(...starts);
    const earlier = inp.marks.some(m => inp.slots.some(sl => sl.classId === m.classId && sl.section === m.section && sl.subjectId === m.subjectId
      && (examDate.get(m.examId) ?? 0) < new Date(sl.from).getTime()));
    return earlier
      ? `${first}'s classes have marks only from before ${first} started teaching them (${monthLabel(new Date(earliest))}). Those count for the teacher who taught them then; ${first}'s analysis starts with the next exam.`
      : `There are no exam marks yet in ${first}'s subjects for the classes ${first} teaches. The analysis appears after the first exam marks are entered.`;
  }

  return {
    teacher: inp.teacher, passMark,
    data: {
      level: ok.length ? (overall!.confidence === 'low' ? 'early' : 'good') : 'none',
      message: !inp.slots.length ? `${inp.teacher.firstName} has no subjects or classes assigned, so there is nothing to analyse yet.`
        : !ok.length ? noneMessage()
          : overall!.confidence === 'low' ? 'Only a little exam data so far: read this as a first look.' : `Based on ${ok.reduce((a, s) => a + s.examsWithTeacher, 0)} exam papers across ${ok.length} ${ok.length === 1 ? 'class' : 'classes'}.`,
    },
    overall, highlights, slots, bySubject, beforeAfter, studentsTaught,
    method: [
      'Score out of 100 = average mark (35%) + students passing (20%) + growth of the same students (30%) + compared with the other sections (15%).',
      'Growth compares the same students: their last exam before this teacher took over against their latest exam with this teacher. When this teacher has taught them from the start, it compares their first and latest exam.',
      'Fair growth takes away how much the other sections of the same class changed over the same time, so an easier or harder exam does not count for or against the teacher.',
    ],
  };
}

function storyOf(label: string, avg: number, pass: number, growth: number | null, kind: string, fair: number | null, vs: number | null, fromExam?: string | null, toExam?: string | null): string {
  const parts = [`${avg}% average, ${pass}% passing`];
  if (growth != null) parts.push(`${growth >= 0 ? 'up' : 'down'} ${Math.abs(growth)} marks ${kind === 'before-after' ? `from ${fromExam} (before) to ${toExam}` : `from ${fromExam} to ${toExam}`}`);
  if (fair != null) parts.push(fair >= 1 ? `${fair} marks more growth than the other sections` : fair <= -1 ? `${Math.abs(fair)} marks less growth than the other sections` : 'same growth as the other sections');
  else if (vs != null) parts.push(vs >= 1 ? `${vs} marks above the other sections` : vs <= -1 ? `${Math.abs(vs)} marks below the other sections` : 'level with the other sections');
  return `${label}: ${parts.join('; ')}.`;
}

function mode<T>(xs: T[]): T {
  const c = new Map<T, number>(); let best = xs[0], n = 0;
  for (const x of xs) { const k = (c.get(x) || 0) + 1; c.set(x, k); if (k > n) { n = k; best = x; } }
  return best;
}
