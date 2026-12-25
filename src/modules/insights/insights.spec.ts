import { analyseStudent, domainOf, ExamInfo, StudentInput } from './student-insights';
import { analyseTeacher, SubjectMark, TeacherInput } from './teacher-insights';
import { trendOf, weighted } from './stats';

const exams: ExamInfo[] = [
  { id: 'e1', name: 'Final 25-26', type: 'final', date: new Date('2026-03-10'), yearName: '2025-26' },
  { id: 'e2', name: 'Unit Test 1', type: 'unit_test', date: new Date('2026-06-20'), yearName: '2026-27' },
  { id: 'e3', name: 'Mid Term', type: 'midterm', date: new Date('2026-09-15'), yearName: '2026-27' },
  { id: 'e4', name: 'Unit Test 2', type: 'unit_test', date: new Date('2026-10-25'), yearName: '2026-27' },
];
const subjects = new Map([
  ['m', { id: 'm', name: 'Mathematics', code: 'MATH' }], ['s', { id: 's', name: 'Science', code: 'SCI' }],
  ['e', { id: 'e', name: 'English', code: 'ENG' }], ['a', { id: 'a', name: 'Art', code: 'ART' }],
]);
function student(marks: [string, string, number][], extra: Partial<StudentInput> = {}): StudentInput {
  return {
    student: { id: 'x', name: 'Sara Ali', firstName: 'Sara', className: 'Class 5', section: 'A' }, passMark: 40, exams, subjects,
    marks: marks.map(([examId, subjectId, pct]) => ({ examId, subjectId, pct })),
    classSubjectAvg: new Map(), classExamAvg: new Map(), rank: new Map(), attendance: null, ...extra,
  };
}

describe('stats', () => {
  it('needs three exams for a trend', () => {
    expect(trendOf([50, 70]).trend).toBe('new');
    expect(trendOf([50, 60, 70]).trend).toBe('up');
    expect(trendOf([70, 60, 50]).trend).toBe('down');
    expect(trendOf([60, 61, 60]).trend).toBe('steady');
  });
  it('weighted ignores missing parts but refuses when too little is known', () => {
    expect(weighted([{ value: 80, weight: 1 }, { value: null, weight: 1 }])).toBe(80);
    expect(weighted([{ value: 80, weight: 1 }, { value: null, weight: 3 }])).toBeNull();
  });
  it('maps subject names to skill areas', () => {
    expect(domainOf({ name: 'Mathematics' })).toBe('math');
    expect(domainOf({ name: 'Computer Science' })).toBe('tech');
    expect(domainOf({ name: 'Biology' })).toBe('science');
    expect(domainOf({ name: 'Hindi' })).toBe('language');
    expect(domainOf({ name: 'Physical Education' })).toBe('sport');
    expect(domainOf({ name: 'Business Studies' })).toBe('commerce');
    expect(domainOf({ name: 'Moral values' })).toBe('other');
  });
});

describe('student assessment', () => {
  it('explains when there are no results', () => {
    const r: any = analyseStudent(student([]));
    expect(r.data.level).toBe('none');
    expect(r.data.message).toMatch(/no exam results for Sara/);
    expect(r.summary).toBeUndefined();
  });

  it('gives a first look after one exam, without trends or forecast', () => {
    const r: any = analyseStudent(student([['e2', 'm', 80], ['e2', 's', 70], ['e2', 'e', 60]]));
    expect(r.data.level).toBe('early');
    expect(r.summary.trend).toBe('new');
    expect(r.summary.change).toBeNull();
    expect(r.forecast).toBeNull();
    expect(r.subjects.map((s: any) => s.name)).toEqual(['Mathematics', 'Science', 'English']);
  });

  it('finds strengths, subjects needing help, and a science/maths career fit', () => {
    const m: [string, string, number][] = [];
    for (const e of ['e1', 'e2', 'e3', 'e4']) m.push([e, 'm', 92], [e, 's', 88], [e, 'e', 55], [e, 'a', 35]);
    const r: any = analyseStudent(student(m));
    expect(r.data.level).toBe('good');
    expect(r.strengths).toEqual(expect.arrayContaining(['Mathematics', 'Science']));
    expect(r.supportSubjects).toEqual(['Art']);
    expect(r.careers[0].key).toMatch(/engineering|computing|medicine/);
    expect(r.careers.find((c: any) => c.key === 'creative')?.fit ?? 0).toBeLessThan(r.careers[0].fit);
    expect(r.risks.some((x: any) => /Art/.test(x.text))).toBe(true);
    expect(r.actions.some((a: any) => a.who === 'Teacher' && /Art/.test(a.text))).toBe(true);
    expect(r.forecast).not.toBeNull();
  });

  it('spots a falling student with poor attendance', () => {
    const r: any = analyseStudent(student([['e1', 'm', 75], ['e2', 'm', 66], ['e3', 'm', 55], ['e4', 'm', 44], ['e1', 'e', 70], ['e2', 'e', 62], ['e3', 'e', 52], ['e4', 'e', 41]],
      { attendance: { total: 40, present: 24, late: 2, absent: 14, halfDay: 0, excused: 0 } }));
    expect(r.summary.trend).toBe('down');
    expect(r.summary.headline).toMatch(/slipping/);
    expect(r.attendance.percent).toBe(65);
    expect(r.risks.some((x: any) => /Attendance/.test(x.text))).toBe(true);
    expect(r.actions.some((a: any) => a.who === 'Parent')).toBe(true);
  });

  it('counts a missed paper only when the class wrote it', () => {
    const avg = new Map([['e2|m', 60], ['e2|s', 60], ['e3|m', 60], ['e3|s', 60]]);
    const r: any = analyseStudent(student([['e2', 'm', 70], ['e2', 's', 70], ['e3', 'm', 70]], { classSubjectAvg: avg }));
    expect(r.subjects.find((s: any) => s.name === 'Science').exams).toBe(1);
    expect(r.habits.some((h: any) => /Missed/.test(h.text))).toBe(false); // only one missed: not worth a warning
  });

  it('shows class rank and comparison with the class', () => {
    const r: any = analyseStudent(student([['e2', 'm', 80]], { classExamAvg: new Map([['e2', 60]]), rank: new Map([['e2', { rank: 3, size: 40 }]]), classSubjectAvg: new Map([['e2|m', 62]]) }));
    expect(r.summary.vsClass).toBe(20);
    expect(r.summary.standing.label).toBe('Top 10% of the class');
    expect(r.subjects[0].vsClass).toBe(18);
  });
});

describe('teacher analysis', () => {
  const tExams: ExamInfo[] = exams;
  function marksFor(section: string, cls: string, ids: string[], byExam: Record<string, number>, subject = 'm'): SubjectMark[] {
    return ids.flatMap((sid, i) => Object.entries(byExam).map(([examId, base]) => ({ studentId: sid, examId, subjectId: subject, classId: cls, section, pct: base + (i % 5) - 2 })));
  }
  const A = Array.from({ length: 20 }, (_, i) => `a${i}`), B = Array.from({ length: 20 }, (_, i) => `b${i}`);
  function input(extra: Partial<TeacherInput> = {}): TeacherInput {
    return {
      teacher: { id: 't', name: 'Anita Rao', firstName: 'Anita' }, passMark: 40, exams: tExams, studentNames: new Map(),
      slots: [{ classId: 'c5', className: 'Class 5', section: 'A', subjectId: 'm', subjectName: 'Maths', from: new Date('2026-08-01'), to: null, current: true }],
      // section A: weak before Aug, strong after; section B: flat
      marks: [...marksFor('A', 'c5', A, { e2: 50, e3: 62, e4: 70 }), ...marksFor('B', 'c5', B, { e2: 60, e3: 61, e4: 60 })],
      ...extra,
    };
  }

  it('measures growth of the same students since the teacher took over, fairly against other sections', () => {
    const r: any = analyseTeacher(input());
    const s = r.slots[0];
    expect(s.status).toBe('ok');
    expect(s.growthKind).toBe('before-after');
    expect(s.growthFrom).toBe('Unit Test 1');
    expect(s.growth).toBe(20);
    expect(s.othersGrowth).toBe(0);
    expect(s.fairGrowth).toBe(20);
    expect(s.examsWithTeacher).toBe(2);
    expect(s.series.map((x: any) => x.withTeacher)).toEqual([false, true, true]);
    expect(r.overall.level).toMatch(/Good|Excellent/);
    expect(r.beforeAfter[0]).toMatchObject({ before: 50, after: 70 });
  });

  it('takes away growth that every section had (easier exam is not the teacher)', () => {
    const r: any = analyseTeacher(input({ marks: [...marksFor('A', 'c5', A, { e2: 50, e3: 62, e4: 70 }), ...marksFor('B', 'c5', B, { e2: 50, e3: 62, e4: 70 })] }));
    expect(r.slots[0].growth).toBe(20);
    expect(r.slots[0].fairGrowth).toBe(0);
  });

  it('uses first and latest exam when the teacher taught from the start', () => {
    const r: any = analyseTeacher(input({ slots: [{ classId: 'c5', className: 'Class 5', section: 'A', subjectId: 'm', subjectName: 'Maths', from: new Date('2026-04-01'), to: null, current: true }] }));
    expect(r.slots[0].growthKind).toBe('during');
    expect(r.slots[0].growthFrom).toBe('Unit Test 1');
  });

  it('does not credit a teacher with exams the students wrote in another class', () => {
    const marks = [...marksFor('A', 'c4', A, { e1: 40 }), ...marksFor('A', 'c5', A, { e2: 60, e3: 61 })];
    const r: any = analyseTeacher(input({ marks, slots: [{ classId: 'c5', className: 'Class 5', section: 'A', subjectId: 'm', subjectName: 'Maths', from: new Date('2025-04-01'), to: null, current: true }] }));
    const s = r.slots[0];
    expect(s.series.find((x: any) => x.examId === 'e1').withTeacher).toBe(false);
    expect(s.growthKind).toBe('before-after');
    expect(s.growth).toBe(21);
  });

  it('says so when there is no data', () => {
    expect((analyseTeacher(input({ slots: [] })) as any).data.message).toMatch(/no subjects or classes/);
    const r: any = analyseTeacher(input({ marks: [] }));
    expect(r.slots[0].status).toBe('no-exams');
    expect(r.overall).toBeNull();
    expect(r.data.level).toBe('none');
  });

  it('lists students below the pass mark and the most improved', () => {
    const marks = marksFor('A', 'c5', A, { e2: 50, e3: 62, e4: 70 });
    marks.push({ studentId: 'weak', examId: 'e2', subjectId: 'm', classId: 'c5', section: 'A', pct: 45 }, { studentId: 'weak', examId: 'e4', subjectId: 'm', classId: 'c5', section: 'A', pct: 20 });
    const r: any = analyseTeacher(input({ marks, studentNames: new Map([['weak', 'Omar']]) }));
    expect(r.slots[0].needHelp[0]).toMatchObject({ name: 'Omar', pct: 20 });
    expect(r.slots[0].declined[0].name).toBe('Omar');
    expect(r.slots[0].distribution.find((d: any) => d.key === 'fail').count).toBe(1);
  });
});

import { studentYears, teacherYears, YearInfo } from './yearly';

describe('year by year', () => {
  const years: YearInfo[] = [
    { id: 'y1', name: '2024-25', startDate: new Date('2024-04-01'), endDate: new Date('2025-03-31'), stage: 'past' },
    { id: 'y2', name: '2025-26', startDate: new Date('2025-04-01'), endDate: new Date('2026-03-31'), stage: 'past' },
    { id: 'y3', name: '2026-27', startDate: new Date('2026-04-01'), endDate: new Date('2027-03-31'), stage: 'current' },
    { id: 'y4', name: '2027-28', startDate: new Date('2027-04-01'), endDate: new Date('2028-03-31'), stage: 'next' },
  ];
  const examYear = new Map([['e1', 'y1'], ['e2', 'y2'], ['e3', 'y3']]);
  const examDate = new Map([['e1', +new Date('2024-10-01')], ['e2', +new Date('2025-10-01')], ['e3', +new Date('2026-10-01')]]);

  it('compares a student year by year, oldest first, and skips years without anything', () => {
    const r = studentYears({
      years, examYear, examDate,
      marks: [
        { examId: 'e1', subjectId: 'm', pct: 50 }, { examId: 'e1', subjectId: 'a', pct: 70 },
        { examId: 'e2', subjectId: 'm', pct: 60 }, { examId: 'e2', subjectId: 'a', pct: 70 },
        { examId: 'e3', subjectId: 'm', pct: 80 }, { examId: 'e3', subjectId: 'a', pct: 64 },
      ],
      subjectName: new Map([['m', 'Maths'], ['a', 'Arabic']]),
      classExamAvg: new Map([['e1', 55], ['e2', 66], ['e3', 70]]),
      rank: new Map([['e3', { rank: 3, size: 30 }]]),
      attendance: [{ yearId: 'y3', total: 100, present: 90, late: 4, halfDay: 2 }],
      places: [{ yearId: 'y1', className: 'Class 3', section: 'A', outcome: 'Promoted' }, { yearId: 'y3', className: 'Class 5', section: 'B', outcome: 'In class now' }],
    });
    expect(r.rows.map(x => x.year)).toEqual(['2024-25', '2025-26', '2026-27']);
    expect(r.rows[0]).toMatchObject({ average: 60, classAverage: 55, vsClass: 5, className: 'Class 3', outcome: 'Promoted', change: null });
    expect(r.rows[1].change).toBe(5);
    expect(r.rows[2]).toMatchObject({ average: 72, change: 7, attendance: 95, rank: { rank: 3, size: 30 } });
    expect(r.rows[2].best?.name).toBe('Maths');
    expect(r.bySubject.find(s => s.subject === 'Maths')?.values).toEqual([50, 60, 80]);
    expect(r.summary).toContain('went up');
    expect(r.summary).toContain('Biggest improvement: Maths (+30)');
    expect(r.summary).toContain('Biggest drop: Arabic (-6)');
  });

  it('says there is nothing to compare with one year of results', () => {
    const r = studentYears({ years, examYear, examDate, marks: [{ examId: 'e3', subjectId: 'm', pct: 70 }], subjectName: new Map(), classExamAvg: new Map(), rank: new Map(), attendance: [], places: [] });
    expect(r.rows).toHaveLength(1);
    expect(r.summary).toContain('2026-27 only');
  });

  it('gives a teacher only the marks of their own sections in each year, and compares with other teachers', () => {
    const r = teacherYears({
      years, examYear, examDate, passMark: 40,
      slots: [{ classId: 'c5', className: 'Class 5', section: 'A', subjectId: 'm', subjectName: 'Maths', from: new Date('2025-04-01'), to: null }],
      marks: [
        { studentId: 's1', examId: 'e1', subjectId: 'm', classId: 'c5', section: 'A', pct: 90 }, // before the teacher came
        { studentId: 's1', examId: 'e2', subjectId: 'm', classId: 'c5', section: 'A', pct: 60 },
        { studentId: 's2', examId: 'e2', subjectId: 'm', classId: 'c5', section: 'A', pct: 30 },
        { studentId: 's3', examId: 'e2', subjectId: 'm', classId: 'c5', section: 'B', pct: 50 }, // another teacher's section
        { studentId: 's1', examId: 'e3', subjectId: 'm', classId: 'c6', section: 'A', pct: 70 }, // moved up, someone else teaches
        { studentId: 's4', examId: 'e3', subjectId: 'm', classId: 'c5', section: 'A', pct: 75 },
      ],
    });
    const y2 = r.rows.find(x => x.year === '2025-26')!;
    expect(y2).toMatchObject({ students: 2, average: 45, passRate: 50, othersAverage: 50, vsOthers: -5 });
    const y3 = r.rows.find(x => x.year === '2026-27')!;
    expect(y3).toMatchObject({ students: 1, average: 75, othersAverage: 70, change: 30 });
    expect(r.rows.find(x => x.year === '2024-25')?.average ?? null).toBeNull();
    expect(r.summary).toContain('45% in 2025-26 and 75% in 2026-27');
  });
});
