import { mean, round1 } from './stats';

/**
 * Year-by-year comparison: each academic year with data, oldest first, and what changed from one year to the next.
 * Pure functions over plain data (unit tested in insights.spec.ts).
 */

export interface YearInfo { id: string; name: string; startDate: Date | null; endDate: Date | null; stage: 'past' | 'current' | 'next' | 'later' }
export interface YearPlace { yearId: string; className: string; section: string; outcome: string }
export interface AttendanceByYear { yearId: string; total: number; present: number; late: number; halfDay: number }

const attPct = (a?: AttendanceByYear) => (a && a.total ? round1(((a.present + a.late + 0.5 * a.halfDay) / a.total) * 100) : null);
const delta = (a: number | null, b: number | null) => (a == null || b == null ? null : round1(a - b));

/** A student's years: class, outcome, average, class average, attendance, best and weakest subject, change. */
export function studentYears(inp: {
  years: YearInfo[];
  examYear: Map<string, string>; // examId -> yearId
  marks: { examId: string; subjectId: string; pct: number }[];
  subjectName: Map<string, string>;
  classExamAvg: Map<string, number>;
  rank: Map<string, { rank: number; size: number }>;
  attendance: AttendanceByYear[];
  places: YearPlace[];
  examDate: Map<string, number>;
}) {
  const rows = inp.years.map((y) => {
    const marks = inp.marks.filter((m) => inp.examYear.get(m.examId) === y.id);
    const examIds = [...new Set(marks.map((m) => m.examId))].sort((a, b) => (inp.examDate.get(a) || 0) - (inp.examDate.get(b) || 0));
    const perExam = examIds.map((e) => mean(marks.filter((m) => m.examId === e).map((m) => m.pct)));
    const average = perExam.length ? round1(mean(perExam)) : null;
    const cls = examIds.map((e) => inp.classExamAvg.get(e)).filter((v): v is number => v != null);
    const classAverage = cls.length ? round1(mean(cls)) : null;
    const subj = new Map<string, number[]>();
    for (const m of marks) (subj.get(m.subjectId) || subj.set(m.subjectId, []).get(m.subjectId)!).push(m.pct);
    const subjects = [...subj.entries()].map(([id, v]) => ({ id, name: inp.subjectName.get(id) || 'Subject', average: round1(mean(v)) })).sort((a, b) => b.average - a.average);
    const lastExam = examIds[examIds.length - 1];
    const r = lastExam ? inp.rank.get(lastExam) : undefined;
    const place = inp.places.find((p) => p.yearId === y.id);
    const att = inp.attendance.find((a) => a.yearId === y.id);
    return {
      yearId: y.id, year: y.name, stage: y.stage,
      className: place?.className || '', section: place?.section || '', outcome: place?.outcome || '',
      exams: examIds.length, average, classAverage, vsClass: delta(average, classAverage),
      rank: r ? { rank: r.rank, size: r.size } : null,
      attendance: attPct(att), attendanceDays: att?.total || 0,
      best: subjects[0] || null, weakest: subjects.length > 1 ? subjects[subjects.length - 1] : null,
      subjects,
      change: null as number | null,
    };
  }).filter((r) => r.exams || r.attendanceDays || r.className);

  for (let i = 1; i < rows.length; i++) rows[i].change = delta(rows[i].average, rows[i - 1].average);

  // subject averages per year, for subjects seen in at least one year
  const subjectIds = [...new Set(rows.flatMap((r) => r.subjects.map((s) => s.id)))];
  const bySubject = subjectIds.map((id) => ({
    subject: inp.subjectName.get(id) || 'Subject',
    values: rows.map((r) => r.subjects.find((s) => s.id === id)?.average ?? null),
  })).sort((a, b) => a.subject.localeCompare(b.subject));

  return { rows: rows.map(({ subjects, ...r }) => r), bySubject, summary: studentSummary(rows, bySubject) };
}

function studentSummary(rows: { year: string; average: number | null; attendance: number | null }[], bySubject: { subject: string; values: (number | null)[] }[]) {
  const withMarks = rows.filter((r) => r.average != null);
  if (withMarks.length < 2) {
    return withMarks.length === 1 ? `Results so far are from ${withMarks[0].year} only, so there is nothing to compare yet.` : 'No exam results in any year yet.';
  }
  const first = withMarks[0], last = withMarks[withMarks.length - 1];
  const d = round1(last.average! - first.average!);
  const dir = d > 2 ? 'went up' : d < -2 ? 'went down' : 'stayed about the same';
  let s = `Average marks ${dir}: ${first.average}% in ${first.year}, ${last.average}% in ${last.year} (${d > 0 ? '+' : ''}${d}).`;
  const moves = bySubject.map((x) => {
    const v = x.values.filter((n): n is number => n != null);
    return v.length >= 2 ? { subject: x.subject, d: round1(v[v.length - 1] - v[0]) } : null;
  }).filter((m): m is { subject: string; d: number } => !!m).sort((a, b) => b.d - a.d);
  if (moves.length && moves[0].d > 2) s += ` Biggest improvement: ${moves[0].subject} (+${moves[0].d}).`;
  if (moves.length > 1 && moves[moves.length - 1].d < -2) s += ` Biggest drop: ${moves[moves.length - 1].subject} (${moves[moves.length - 1].d}).`;
  return s;
}

/** A teacher's years: what they taught, how their students did, and how that compares with other teachers' students. */
export function teacherYears(inp: {
  years: YearInfo[];
  examYear: Map<string, string>;
  passMark: number;
  slots: { classId: string; className: string; section: string; subjectId: string; subjectName: string; from: Date; to: Date | null }[];
  marks: { studentId: string; examId: string; subjectId: string; classId: string; section: string; pct: number }[];
  examDate: Map<string, number>;
}) {
  const inSlot = (m: { examId: string; subjectId: string; classId: string; section: string }) => {
    const t = inp.examDate.get(m.examId) ?? 0;
    return inp.slots.some((s) => s.subjectId === m.subjectId && s.classId === m.classId && (s.section || '') === (m.section || '')
      && t >= new Date(s.from).getTime() - 864e5 && (!s.to || t <= new Date(s.to).getTime() + 864e5));
  };
  const subjectIds = new Set(inp.slots.map((s) => s.subjectId));
  const rows = inp.years.map((y) => {
    const ys = y.startDate ? new Date(y.startDate).getTime() : -Infinity;
    const ye = y.endDate ? new Date(y.endDate).getTime() : Infinity;
    const taught = inp.slots.filter((s) => new Date(s.from).getTime() <= ye && (!s.to || new Date(s.to).getTime() >= ys));
    const yearMarks = inp.marks.filter((m) => inp.examYear.get(m.examId) === y.id && subjectIds.has(m.subjectId));
    const mine = yearMarks.filter(inSlot);
    const others = yearMarks.filter((m) => !inSlot(m));
    const students = new Set(mine.map((m) => m.studentId)).size;
    const average = mine.length ? round1(mean(mine.map((m) => m.pct))) : null;
    const othersAverage = others.length ? round1(mean(others.map((m) => m.pct))) : null;
    const passRate = mine.length ? Math.round((mine.filter((m) => m.pct >= inp.passMark).length / mine.length) * 100) : null;
    return {
      yearId: y.id, year: y.name, stage: y.stage,
      taught: [...new Set(taught.map((s) => `${s.subjectName}, ${s.className}${s.section ? ' ' + s.section : ''}`))],
      students, results: mine.length, average, passRate, othersAverage, vsOthers: delta(average, othersAverage),
      change: null as number | null,
    };
  }).filter((r) => r.taught.length || r.results);
  for (let i = 1; i < rows.length; i++) rows[i].change = delta(rows[i].average, rows[i - 1].average);
  const withMarks = rows.filter((r) => r.average != null);
  let summary: string;
  if (withMarks.length < 2) summary = withMarks.length === 1 ? `Results of this teacher's students are from ${withMarks[0].year} only, so there is nothing to compare yet.` : 'No exam results for this teacher’s classes in any year yet.';
  else {
    const f = withMarks[0], l = withMarks[withMarks.length - 1];
    const d = round1(l.average! - f.average!);
    summary = `Their students averaged ${f.average}% in ${f.year} and ${l.average}% in ${l.year} (${d > 0 ? '+' : ''}${d}).`;
    if (l.vsOthers != null) summary += ` In ${l.year} that is ${Math.abs(l.vsOthers)} points ${l.vsOthers >= 0 ? 'above' : 'below'} other teachers’ students in the same subjects.`;
  }
  return { rows, summary };
}
