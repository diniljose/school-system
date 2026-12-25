import { band, clamp, mean, monthLabel, round1, stdDev, trendOf, weighted, Trend } from './stats';
import { forecastStudentPerformance } from '../results/student-performance-forecast';

/**
 * Student assessment: how a student is doing, where they are strong, and which study and career paths
 * their results point to. Pure function over plain data, so every case can be tested.
 */

export interface ExamInfo { id: string; name: string; type: string; date: Date | null; yearName: string; yearId?: string }
export interface SubjectInfo { id: string; name: string; code: string }
export interface StudentMark { examId: string; subjectId: string; pct: number }
export interface AttendanceCounts { total: number; present: number; late: number; absent: number; halfDay: number; excused: number }
export interface StudentInput {
  student: { id: string; name: string; firstName: string; className: string; section: string; photo?: string };
  passMark: number;
  exams: ExamInfo[];
  marks: StudentMark[];
  subjects: Map<string, SubjectInfo>;
  /** class average per exam and subject: `${examId}|${subjectId}` */
  classSubjectAvg: Map<string, number>;
  /** class average overall per exam */
  classExamAvg: Map<string, number>;
  /** this student's place in the class for each exam */
  rank: Map<string, { rank: number; size: number }>;
  attendance: AttendanceCounts | null;
}

export type DomainKey = 'math' | 'science' | 'tech' | 'language' | 'social' | 'commerce' | 'creative' | 'sport' | 'other';
const DOMAIN_LABEL: Record<DomainKey, string> = {
  math: 'Maths & logic', science: 'Science', tech: 'Computers', language: 'Languages', social: 'Social studies',
  commerce: 'Commerce', creative: 'Arts & music', sport: 'Sports', other: 'Other',
};
const DOMAIN_WORDS: [DomainKey, RegExp][] = [
  ['tech', /comput|\bict\b|\bit\b|coding|program|robot|informatics/i],
  ['math', /math|algebra|geometr|statist|arithmetic|\bmath\b/i],
  ['sport', /physical|\bp\.?e\b|sport|yoga|games|athlet/i], // before science: "Physical Education" is not Physics
  ['science', /scien|physics|chemi|biolog|\bevs\b|environment|botany|zoology/i],
  ['commerce', /account|business|commerce|economic|finance/i],
  ['social', /social|histor|geograph|civic|politic|sociolog|psycholog|\bsst\b/i],
  ['creative', /\bart\b|arts|draw|paint|music|danc|craft|design|drama|theat/i],
  ['language', /english|hindi|arabic|malayalam|french|urdu|tamil|sanskrit|telugu|kannada|german|spanish|language|literat|grammar|\beng\b|\bhin\b|\barb\b/i],
];
export function domainOf(s: { name: string; code?: string }): DomainKey {
  const text = `${s.name} ${s.code || ''}`;
  for (const [k, rx] of DOMAIN_WORDS) if (rx.test(text)) return k;
  return 'other';
}

interface CareerDef { key: string; title: string; icon: string; weights: Partial<Record<DomainKey, number>>; paths: string[]; study: string }
const CAREERS: CareerDef[] = [
  { key: 'engineering', title: 'Engineering & technology', icon: 'settings', weights: { math: 0.45, science: 0.35, tech: 0.2 }, paths: ['Engineer', 'Architect', 'Pilot', 'Robotics'], study: 'Science stream with Maths (PCM)' },
  { key: 'medicine', title: 'Medicine & life sciences', icon: 'shield', weights: { science: 0.6, math: 0.15, language: 0.25 }, paths: ['Doctor', 'Nurse', 'Pharmacist', 'Biotechnologist'], study: 'Science stream with Biology (PCB)' },
  { key: 'computing', title: 'Computing & data', icon: 'grid', weights: { tech: 0.4, math: 0.5, language: 0.1 }, paths: ['Software developer', 'Data analyst', 'Cyber security', 'Game designer'], study: 'Science with Maths and Computer Science' },
  { key: 'business', title: 'Business & finance', icon: 'wallet', weights: { math: 0.35, commerce: 0.35, language: 0.15, social: 0.15 }, paths: ['Accountant', 'Banker', 'Business manager', 'Entrepreneur'], study: 'Commerce stream (with Maths if possible)' },
  { key: 'humanities', title: 'Law, humanities & public service', icon: 'book', weights: { language: 0.45, social: 0.45, math: 0.1 }, paths: ['Lawyer', 'Civil services', 'Journalist', 'Psychologist'], study: 'Humanities / Arts stream' },
  { key: 'languages', title: 'Languages & communication', icon: 'mail', weights: { language: 0.8, social: 0.2 }, paths: ['Writer', 'Translator', 'Media & PR', 'Teacher'], study: 'Humanities with languages' },
  { key: 'creative', title: 'Creative arts & design', icon: 'star', weights: { creative: 0.7, language: 0.15, tech: 0.15 }, paths: ['Designer', 'Animator', 'Musician', 'Architect'], study: 'Any stream, with a design or fine-arts course' },
  { key: 'sports', title: 'Sports & fitness', icon: 'trending-up', weights: { sport: 0.8, science: 0.2 }, paths: ['Coach', 'Physiotherapist', 'Sports scientist', 'Athlete'], study: 'Any stream, plus sports training' },
];

const LEVELS: [number, string][] = [[85, 'Excellent'], [70, 'Good'], [55, 'Average'], [40, 'Below average']];
const level = (p: number) => band(p, LEVELS, 'Struggling');

export function analyseStudent(inp: StudentInput) {
  const { student, passMark } = inp;
  const examById = new Map(inp.exams.map(e => [e.id, e]));
  const marks = inp.marks.filter(m => examById.has(m.examId) && Number.isFinite(m.pct));
  const examsDone = inp.exams.filter(e => marks.some(m => m.examId === e.id));
  const base = { student, passMark };

  if (!examsDone.length) {
    return {
      ...base, data: { level: 'none' as const, exams: 0, subjects: 0, message: `There are no exam results for ${student.firstName} yet. The assessment appears after the first exam results are entered.` },
      attendance: attendanceView(inp.attendance),
    };
  }

  // ── overall line, exam by exam ──
  const timeline = examsDone.map(e => {
    const ms = marks.filter(m => m.examId === e.id);
    const p = mean(ms.map(m => m.pct))!;
    const r = inp.rank.get(e.id);
    return {
      examId: e.id, name: e.name, type: e.type, date: e.date, label: `${e.name}`, month: monthLabel(e.date), yearName: e.yearName,
      pct: round1(p), classAvg: inp.classExamAvg.has(e.id) ? round1(inp.classExamAvg.get(e.id)!) : null,
      rank: r?.rank ?? null, classSize: r?.size ?? null, papers: ms.length,
    };
  });
  const overallSeries = timeline.map(t => t.pct);
  const latest = timeline[timeline.length - 1];
  const previous = timeline.length > 1 ? timeline[timeline.length - 2] : null;
  const overallTrend = trendOf(overallSeries);

  // ── subjects ──
  const subjIds = [...new Set(marks.map(m => m.subjectId))];
  const subjects = subjIds.map(sid => {
    const info = inp.subjects.get(sid) || { id: sid, name: 'Subject', code: '' };
    const hist = examsDone
      .map(e => { const m = marks.find(x => x.examId === e.id && x.subjectId === sid); return m ? { examId: e.id, name: e.name, month: monthLabel(e.date), pct: round1(m.pct), classAvg: nz(inp.classSubjectAvg.get(`${e.id}|${sid}`)) } : null; })
      .filter(Boolean) as { examId: string; name: string; month: string; pct: number; classAvg: number | null }[];
    const series = hist.map(h => h.pct);
    const recent = mean(series.slice(-3))!;
    const last = hist[hist.length - 1];
    const tr = trendOf(series);
    const vsClass = last.classAvg != null ? round1(last.pct - last.classAvg) : null;
    return {
      id: sid, name: info.name, code: info.code, domain: domainOf(info),
      average: round1(mean(series)!), recent: round1(recent), latest: last.pct, latestExam: last.name,
      classAvg: last.classAvg, vsClass, best: Math.max(...series), lowest: Math.min(...series),
      trend: tr.trend, perExam: tr.perExam, change: hist.length > 1 ? round1(last.pct - hist[hist.length - 2].pct) : null,
      exams: hist.length, belowPass: series.filter(x => x < passMark).length, history: hist,
      status: '' as 'strength' | 'good' | 'watch' | 'support', note: '',
    };
  });
  const overallRecent = mean(subjects.map(s => s.recent))!;
  for (const s of subjects) {
    if (s.latest < passMark || s.recent < passMark + 5) { s.status = 'support'; s.note = s.latest < passMark ? `Below the pass mark (${passMark}%) in ${s.latestExam}.` : `Only just above the pass mark recently (${s.recent}%).`; }
    else if ((s.trend === 'down' && (s.perExam ?? 0) <= -4) || (s.vsClass != null && s.vsClass <= -12)) { s.status = 'watch'; s.note = s.trend === 'down' ? `Dropping by about ${Math.abs(s.perExam!)} marks each exam.` : `${Math.abs(s.vsClass!)} marks below the class average.`; }
    else if (s.recent >= Math.max(75, overallRecent + 4)) { s.status = 'strength'; s.note = s.vsClass != null && s.vsClass > 0 ? `${s.vsClass} marks above the class average.` : `One of ${student.firstName}'s best subjects.`; }
    else { s.status = 'good'; s.note = s.trend === 'up' ? 'Getting better.' : 'Steady.'; }
  }
  subjects.sort((a, b) => b.recent - a.recent);

  // ── skill areas and career paths ──
  const dom = new Map<DomainKey, { scores: number[]; names: string[] }>();
  for (const s of subjects) { const d = dom.get(s.domain) || { scores: [], names: [] }; d.scores.push(s.recent); d.names.push(s.name); dom.set(s.domain, d); }
  const domains = [...dom.entries()].filter(([k]) => k !== 'other').map(([k, v]) => ({ key: k, label: DOMAIN_LABEL[k], score: round1(mean(v.scores)!), subjects: v.names }))
    .sort((a, b) => b.score - a.score);
  const dScore = new Map(domains.map(d => [d.key, d.score]));
  const careers = CAREERS.map(c => {
    const parts = Object.entries(c.weights).map(([k, w]) => ({ value: dScore.get(k as DomainKey) ?? null, weight: w as number }));
    const absolute = weighted(parts, 0.6);
    if (absolute == null) return null;
    // 70% how good the marks are, 30% how they compare with the student's own average: points to real strengths
    const fit = clamp(0.7 * absolute + 0.3 * clamp(50 + (absolute - overallRecent) * 2.5));
    const used = Object.keys(c.weights).filter(k => dScore.has(k as DomainKey)).sort((a, b) => (c.weights as any)[b] - (c.weights as any)[a]);
    const why = used.flatMap(k => subjects.filter(s => s.domain === k).slice(0, 2)).slice(0, 3).map(s => `${s.name} ${s.recent}%`);
    return { key: c.key, title: c.title, icon: c.icon, fit: Math.round(fit), level: band(fit, [[78, 'Strong fit'], [65, 'Good fit'], [52, 'Possible']], 'Not a natural fit yet'), why, paths: c.paths, study: c.study };
  }).filter(Boolean).sort((a: any, b: any) => b.fit - a.fit) as any[];

  // ── habits and patterns ──
  const habits: { icon: string; tone: 'good' | 'warn' | 'info'; text: string }[] = [];
  const small = timeline.filter(t => /unit|weekly|monthly|class_test|test/i.test(t.type));
  const big = timeline.filter(t => /mid|final|half|quarter|term|annual/i.test(t.type));
  if (small.length && big.length) {
    const d = mean(small.map(t => t.pct))! - mean(big.map(t => t.pct))!;
    if (d >= 6) habits.push({ icon: 'exam', tone: 'warn', text: `Scores ${round1(d)} marks higher in unit tests than in big exams. Revising the whole syllabus earlier may help.` });
    else if (d <= -6) habits.push({ icon: 'exam', tone: 'good', text: `Does ${round1(-d)} marks better in big exams than in unit tests: prepares well for important exams.` });
  }
  const spread = stdDev(overallSeries);
  const consistency = spread == null ? null : { spread: round1(spread), label: band(-spread, [[-5, 'Very steady'], [-10, 'Fairly steady']], 'Up and down') };
  if (consistency && spread! > 10) habits.push({ icon: 'trending-up', tone: 'warn', text: `Results go up and down a lot (about ${Math.round(spread!)} marks between exams). A regular study routine usually helps.` });
  else if (consistency && spread! <= 5 && timeline.length >= 3) habits.push({ icon: 'check-circle', tone: 'good', text: 'Very consistent from exam to exam.' });
  const att = attendanceView(inp.attendance);
  if (att) {
    // low attendance is listed under risks; here only the good news
    if (att.percent >= 95) habits.push({ icon: 'attendance', tone: 'good', text: `Excellent attendance (${att.percent}%).` });
  }
  // a missed paper = the class wrote that subject in that exam, but there is no mark for this student
  const missed = examsDone.reduce((a, e) => a + subjIds.filter(sid => inp.classSubjectAvg.has(`${e.id}|${sid}`) && !marks.some(m => m.examId === e.id && m.subjectId === sid)).length, 0);
  if (missed >= 2) habits.push({ icon: 'alert', tone: 'warn', text: `Missed ${missed} papers across these exams.` });

  // ── standing ──
  const rk = latest.rank && latest.classSize ? { rank: latest.rank, size: latest.classSize, top: Math.max(1, Math.round((latest.rank / latest.classSize) * 100)) } : null;
  const standing = rk ? { ...rk, label: rk.top <= 10 ? 'Top 10% of the class' : rk.top <= 25 ? 'Top quarter of the class' : rk.top <= 50 ? 'Upper half of the class' : rk.top <= 75 ? 'Lower half of the class' : 'Bottom quarter of the class' } : null;

  // ── risks and next steps ──
  const strengths = subjects.filter(s => s.status === 'strength');
  const support = subjects.filter(s => s.status === 'support');
  const watch = subjects.filter(s => s.status === 'watch');
  const risks: { level: 'high' | 'medium'; text: string }[] = [];
  for (const s of support) risks.push({ level: 'high', text: `${s.name}: ${s.note}` });
  for (const s of watch) risks.push({ level: 'medium', text: `${s.name}: ${s.note}` });
  if (previous && latest.pct - previous.pct <= -8) risks.push({ level: 'medium', text: `Overall result fell from ${previous.pct}% to ${latest.pct}% in ${latest.name}.` });
  if (att && att.percent < 75) risks.push({ level: att.percent < 60 ? 'high' : 'medium', text: `Attendance is only ${att.percent}%. Missing classes is often why marks drop.` });

  const actions: { who: 'Student' | 'Teacher' | 'Parent'; text: string }[] = [];
  for (const s of support.slice(0, 2)) actions.push({ who: 'Teacher', text: `Give ${student.firstName} extra practice in ${s.name} and check progress every two weeks.` });
  for (const s of [...support, ...watch].slice(0, 2)) actions.push({ who: 'Student', text: `Spend 20 minutes a day on ${s.name}; redo the questions that went wrong in ${s.latestExam}.` });
  if (previous && latest.pct - previous.pct <= -8) actions.push({ who: 'Parent', text: `Talk with ${student.firstName} about what changed before ${latest.name}: sleep, screen time, friends or worries.` });
  if (att && att.percent < 85) actions.push({ who: 'Parent', text: `Help ${student.firstName} attend every day; aim for 90% attendance or more.` });
  if (strengths[0]) actions.push({ who: 'Teacher', text: `Stretch ${student.firstName} in ${strengths[0].name}: olympiads, clubs or a project.` });
  if (careers[0] && careers[0].fit >= 65) actions.push({ who: 'Parent', text: `Explore ${careers[0].title.toLowerCase()}: talk to someone who works as a ${careers[0].paths[0].toLowerCase()}, or try a workshop.` });
  if (!actions.length) actions.push({ who: 'Student', text: 'Keep the same routine: it is working.' });

  // ── forecast (needs 3+ exams) ──
  const fc = forecastStudentPerformance(overallSeries);
  const forecast = fc.status === 'projected' ? { next: fc.nextExamPercentage, low: fc.lowerBound, high: fc.upperBound, confidence: fc.confidence, perExam: fc.changePerExam } : null;

  // ── one-line summary ──
  const good = latest.pct >= 70;
  const trendWords: Record<Trend, string> = { up: good ? 'and improving' : 'but improving', down: good ? 'but slipping recently' : 'and slipping recently', steady: 'and steady', new: '' };
  const top = strengths[0] || subjects[0];
  const topText = strengths[0] ? `Strongest in ${strengths[0].name}.` : top && top.recent >= passMark + 10 ? `Best subject: ${top.name}.` : support.length ? `Needs help in ${support.slice(0, 2).map(s => s.name).join(' and ')}.` : '';
  const headline = `${`${level(latest.pct)} results ${trendWords[overallTrend.trend]}`.trim()}.${topText ? ' ' + topText : ''}`;
  const dataLevel = examsDone.length >= 3 ? 'good' : 'early';
  const first = examsDone[0], lastExam = examsDone[examsDone.length - 1];

  return {
    ...base,
    data: {
      level: dataLevel, exams: examsDone.length, subjects: subjects.length,
      from: first.date, to: lastExam.date,
      message: dataLevel === 'early' ? `Only ${examsDone.length} ${examsDone.length === 1 ? 'exam' : 'exams'} so far, so trends and career fit are a first look and will sharpen after more exams.` : `Based on ${examsDone.length} exams from ${monthLabel(first.date)} to ${monthLabel(lastExam.date)}.`,
    },
    summary: {
      headline, level: level(latest.pct),
      overall: round1(mean(overallSeries)!), latest: latest.pct, latestExam: latest.name,
      change: previous ? round1(latest.pct - previous.pct) : null, previousExam: previous?.name || null,
      trend: overallTrend.trend, perExam: overallTrend.perExam,
      classAvg: latest.classAvg, vsClass: latest.classAvg != null ? round1(latest.pct - latest.classAvg) : null,
      standing, consistency, passed: subjects.filter(s => s.latest >= passMark).length, total: subjects.length,
    },
    attendance: att, timeline, subjects, domains, careers: careers.slice(0, 4), habits, risks, actions: actions.slice(0, 6), forecast,
    strengths: strengths.map(s => s.name), supportSubjects: support.map(s => s.name),
  };
}

function nz(x: number | undefined | null): number | null { return x == null || !Number.isFinite(x) ? null : round1(x); }

export function attendanceView(a: AttendanceCounts | null) {
  if (!a || !a.total) return null;
  const attended = a.present + a.late + 0.5 * a.halfDay + a.excused;
  const percent = round1((attended / a.total) * 100);
  return { percent, days: a.total, absent: a.absent, late: a.late, label: band(percent, [[95, 'Excellent'], [90, 'Good'], [75, 'Needs care']], 'Low') };
}
