import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { InsightsService } from '../insights/insights.service';
import { MyClassService, familyStudentIds } from './my-class.service';
import { ACHIEVEMENT_CATEGORIES, ACHIEVEMENT_LEVELS } from '../../database/schemas/student-growth.schema';

const DAY = 86_400_000;
const round1 = (n: number) => Math.round(n * 10) / 10;
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dayStart = (d: Date | string) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };

/** Kind words for a family reading about their own child (the staff page keeps the plain teacher words). */
const SUBJECT_WORDS: Record<string, string> = {
  strength: 'A strong subject', good: 'Doing well', watch: 'Worth a little extra time', support: 'Needs some support',
};

/**
 * Progress, goals, a calm revision plan and achievements for one child,
 * seen by the family (one shared sign-in, or the student's own). Everything speaks about the child by name.
 */
@Injectable()
export class MyGrowthService {
  constructor(
    private readonly tenants: TenantDatabaseService,
    private readonly insights: InsightsService,
    private readonly myClass: MyClassService,
  ) {}

  private m(code: string, name: string) { return this.tenants.getTenantModel<any>(code, name); }

  /** The child this request is about, after checking it belongs to the family. */
  async childOf(user: any, studentId?: string): Promise<string> {
    const ids = await familyStudentIds(this.tenants, user);
    if (!ids.length) throw new ForbiddenException('This page is for students and parents.');
    const sid = studentId && Types.ObjectId.isValid(studentId) ? studentId : ids[0];
    if (!ids.includes(String(sid))) throw new ForbiddenException('You can only see your own family’s records');
    return String(sid);
  }

  // ───────────────────────── progress + goals ─────────────────────────

  async progress(user: any, studentId?: string) {
    const code = user.schoolCode;
    const sid = await this.childOf(user, studentId);
    const a: any = await this.insights.student(code, sid, { publishedOnly: true });
    const cls: any = await this.myClass.get(user, sid);
    const first = a.student?.firstName || cls.student?.name?.split(' ')[0] || 'Your child';
    const goals = await this.goals(code, sid, cls, a);
    if (!a.summary) {
      // marks may be entered but still waiting for the school to publish them
      const Result = await this.m(code, 'Result');
      const waiting = (await Result.distinct('exam', { student: new Types.ObjectId(sid), isPublished: { $ne: true } })).length;
      const message = waiting
        ? `Marks for ${waiting} ${waiting === 1 ? 'exam are' : 'exams are'} entered but not published by the school yet. ${first}’s progress shows here once they are.`
        : `${first}’s progress shows here after the first marks are published.`;
      return { student: a.student, children: cls.children, academicYear: cls.academicYear, hasResults: false, message, goals };
    }
    const s = a.summary;
    const headline = s.trend === 'up' ? `${first} is improving: ${s.latest}% in ${s.latestExam}.`
      : s.trend === 'down' ? `${first} scored ${s.latest}% in ${s.latestExam}, a little lower than before. A few small steps can help.`
      : s.trend === 'steady' ? `${first} is steady at around ${s.latest}%.`
      : `${first} scored ${s.latest}% in ${s.latestExam}.`;
    const best = a.strengths?.[0];
    return {
      hasResults: true,
      student: a.student,
      children: cls.children,
      academicYear: cls.academicYear,
      data: a.data,
      headline: best ? `${headline} Strongest in ${best}.` : headline,
      summary: {
        latest: s.latest, latestExam: s.latestExam, change: s.change, previousExam: s.previousExam, trend: s.trend,
        classAvg: s.classAvg, passed: s.passed, total: s.total,
        // only an encouraging position is shown; families are not told they are in the bottom of the class
        standing: s.standing && s.standing.top <= 50 ? s.standing.label : null,
      },
      attendance: a.attendance ? { percent: a.attendance.percent, days: a.attendance.days } : null,
      timeline: a.timeline,
      subjects: (a.subjects || []).map((x: any) => ({
        id: x.id, name: x.name, recent: x.recent, latest: x.latest, latestExam: x.latestExam, best: x.best, exams: x.exams,
        trend: x.trend, change: x.change, classAvg: x.classAvg, status: x.status, label: SUBJECT_WORDS[x.status] || '',
        history: (x.history || []).map((h: any) => ({ name: h.name, month: h.month, pct: h.pct, classAvg: h.classAvg })),
      })),
      careers: (a.careers || []).filter((c: any) => c.fit >= 52).slice(0, 3)
        .map((c: any) => ({ title: c.title, icon: c.icon, level: c.level === 'Possible' ? 'Worth exploring' : c.level, why: Array.isArray(c.why) ? c.why.join(', ') : c.why, paths: c.paths, study: c.study })),
      tips: (a.actions || []).filter((t: any) => t.who !== 'Teacher').map((t: any) => t.text).slice(0, 4),
      goals,
    };
  }

  /** Each subject of the current year with its goal (if set) and what the remaining exams need. */
  private async goals(code: string, sid: string, cls: any, a: any) {
    const year = cls.academicYear?._id;
    if (!year || !cls.class) return { yearName: cls.academicYear?.name || '', subjects: [] };
    const [Goal, Result] = await Promise.all([this.m(code, 'StudentGoal'), this.m(code, 'Result')]);
    const [goals, results] = await Promise.all([
      Goal.find({ student: new Types.ObjectId(sid), academicYear: new Types.ObjectId(year) }).lean(),
      Result.find({ student: new Types.ObjectId(sid), academicYear: new Types.ObjectId(year), isPublished: true }).select('exam subjects').lean(),
    ]);
    const goalBy = new Map((goals as any[]).map(g => [String(g.subject), g.target]));
    const doneExams = new Set((results as any[]).map(r => String(r.exam)));
    const today = dayStart(new Date());
    // subjects: those of the class, plus any that already have marks this year
    const names = new Map<string, string>((cls.subjects || []).map((s: any) => [String(s._id), s.name]));
    for (const x of a.subjects || []) if (!names.has(x.id)) names.set(x.id, x.name);
    const out = [...names.entries()].map(([subjectId, name]) => {
      let got = 0, max = 0;
      for (const r of results as any[]) for (const p of r.subjects || []) {
        if (String(p.subject) === subjectId && p.maxMarks > 0 && Number.isFinite(p.obtainedMarks)) { got += p.obtainedMarks; max += p.maxMarks; }
      }
      const papers = (cls.exams || []).filter((e: any) => !doneExams.has(e._id)).flatMap((e: any) =>
        (e.papers || []).filter((p: any) => this.sameSubject(p, subjectId, name) && dayStart(p.date) >= today)
          .map((p: any) => ({ exam: e.name, date: p.date, maxMarks: Number(p.maxMarks) > 0 ? Number(p.maxMarks) : 100 })));
      const remMax = papers.reduce((n: number, p: any) => n + p.maxMarks, 0);
      const current = max ? round1((got / max) * 100) : null;
      const target = goalBy.get(subjectId) ?? null;
      const suggested = Math.min(100, Math.max(40, Math.ceil(((current ?? 60) + 5) / 5) * 5));
      return { subjectId, name, current, marksSoFar: max ? { got: round1(got), max } : null, target, suggested, papers, need: target != null ? this.need(target, got, max, papers, remMax) : null };
    });
    return { yearName: cls.academicYear?.name || '', subjects: out.sort((x, y) => Number(y.target != null) - Number(x.target != null) || x.name.localeCompare(y.name)) };
  }

  private sameSubject(p: any, subjectId: string, name: string) {
    return (p.subjectId && String(p.subjectId) === subjectId) || String(p.subject || '').trim().toLowerCase() === name.trim().toLowerCase();
  }

  /** What the remaining papers need for a goal. Marks are added up over the year (every paper counts by its marks). */
  private need(target: number, got: number, max: number, papers: any[], remMax: number) {
    const total = max + remMax;
    if (!total) return { state: 'waiting', text: 'What is needed shows here once exams are scheduled.' };
    if (!remMax) {
      const pct = round1((got / max) * 100);
      return pct >= target
        ? { state: 'reached', text: `Goal reached: ${pct}% this year.` }
        : { state: 'no_more', text: `${pct}% so far. No more exams are scheduled yet; this updates when one is added.` };
    }
    const needed = (target / 100) * total - got;
    const pct = (needed / remMax) * 100;
    if (pct <= 0) return { state: 'safe', text: 'Already on track for this goal. Keep going as now.' };
    const per = papers.map(p => ({ exam: p.exam, date: p.date, maxMarks: p.maxMarks, marks: Math.ceil((pct / 100) * p.maxMarks) }));
    if (pct <= 100) {
      const one = per.length === 1 ? `about ${per[0].marks} out of ${per[0].maxMarks} in ${per[0].exam}` : `about ${Math.ceil(pct)}% in each of the next ${per.length} papers`;
      return { state: pct > 90 ? 'stretch' : 'reachable', percent: Math.ceil(pct), papers: per, text: `Needs ${one}.` };
    }
    const best = Math.floor(((got + remMax) / total) * 100);
    return { state: 'too_high', best, text: `This goal is out of reach this year. Aiming for ${Math.max(best - 5, 0)}% is a great next step.` };
  }

  async setGoal(user: any, studentId: string | undefined, subjectId: string, target: number | null) {
    const code = user.schoolCode;
    const sid = await this.childOf(user, studentId);
    if (!Types.ObjectId.isValid(subjectId)) throw new BadRequestException('That subject is not valid.');
    const cls: any = await this.myClass.get(user, sid);
    if (!cls.academicYear?._id) throw new BadRequestException('There is no current school year yet.');
    const Goal = await this.m(code, 'StudentGoal');
    const key = { student: new Types.ObjectId(sid), academicYear: new Types.ObjectId(cls.academicYear._id), subject: new Types.ObjectId(subjectId) };
    if (target == null) { await Goal.deleteOne(key); return { removed: true }; }
    const t = Math.round(Number(target));
    if (!Number.isFinite(t) || t < 1 || t > 100) throw new BadRequestException('A goal is a percentage from 1 to 100.');
    await Goal.updateOne(key, { $set: { target: t, setBy: user.id || user.sub ? new Types.ObjectId(String(user.id || user.sub)) : undefined } }, { upsert: true });
    return { target: t };
  }

  // ───────────────────────── revision plan ─────────────────────────

  /**
   * A calm plan for the coming exams: up to two short sessions a day, Sundays off, a light look the day before
   * a paper, nothing on exam days. Subjects that need more care get a few more sessions.
   * Missed sessions are never shown as failures: the days ahead simply share out what is left.
   */
  async revision(user: any, studentId?: string, now = new Date()) {
    const code = user.schoolCode;
    const sid = await this.childOf(user, studentId);
    const cls: any = await this.myClass.get(user, sid);
    const first = cls.student?.name?.split(' ')[0] || 'Your child';
    const today = dayStart(now);
    const exams = (cls.exams || [])
      .map((e: any) => ({ ...e, papers: (e.papers || []).filter((p: any) => p.date).map((p: any) => ({ ...p, day: dayStart(p.date) })) }))
      .filter((e: any) => e.papers.some((p: any) => p.day >= today))
      .sort((a: any, b: any) => +new Date(a.papers[0]?.day || a.startDate) - +new Date(b.papers[0]?.day || b.startDate));
    const base = { student: cls.student, children: cls.children, firstName: first };
    if (!exams.length) return { ...base, exam: null, later: [], message: `No exams are coming up for ${first} right now. A plan appears here when the school schedules one.` };

    const exam = exams[0];
    // how much care each subject gets, from published marks (unknown = in the middle)
    const a: any = await this.insights.student(code, sid, { publishedOnly: true }).catch(() => null);
    const recentBy = new Map<string, number>((a?.subjects || []).map((s: any) => [String(s.name).toLowerCase(), s.recent]));
    const subjects = new Map<string, { key: string; name: string; paperDay: Date; weight: number; recent: number | null }>();
    for (const p of exam.papers) {
      const name = p.subject || 'Subject';
      const key = (cls.subjects || []).find((s: any) => s.name.toLowerCase() === name.toLowerCase())?._id || name.toLowerCase().replace(/\s+/g, '-');
      const recent = recentBy.get(name.toLowerCase()) ?? null;
      const weight = recent == null ? 1.5 : Math.min(3, Math.max(1, (88 - recent) / 12));
      if (!subjects.has(key) || p.day < subjects.get(key)!.paperDay) subjects.set(key, { key, name, paperDay: p.day, weight, recent });
    }
    const paperDays = new Set(exam.papers.map((p: any) => iso(p.day)));
    const firstPaper = exam.papers.reduce((m: Date, p: any) => (p.day < m ? p.day : m), exam.papers[0].day);
    const lastPaper = exam.papers.reduce((m: Date, p: any) => (p.day > m ? p.day : m), exam.papers[0].day);
    const start = new Date(firstPaper.getTime() - 21 * DAY);

    // the days of the plan, and what kind of day each one is
    const days: { date: string; d: Date; kind: 'study' | 'rest' | 'light' | 'exam' }[] = [];
    for (let d = new Date(start); d <= lastPaper; d = new Date(d.getTime() + DAY)) {
      const k = iso(d);
      const tomorrow = iso(new Date(d.getTime() + DAY));
      const kind = paperDays.has(k) ? 'exam' : paperDays.has(tomorrow) ? 'light' : d.getDay() === 0 ? 'rest' : 'study';
      days.push({ date: k, d: new Date(d), kind });
    }
    // sessions each subject should get over the whole plan (shared by weight, at most two a study day)
    const studyDays = days.filter(x => x.kind === 'study');
    const slots = studyDays.length * 2;
    const totalW = [...subjects.values()].reduce((n, s) => n + s.weight, 0) || 1;
    const want = new Map([...subjects.values()].map(s => [s.key, Math.max(2, Math.round((s.weight / totalW) * slots))]));

    const Progress = await this.m(code, 'RevisionProgress');
    const prog: any = await Progress.findOne({ student: new Types.ObjectId(sid), exam: new Types.ObjectId(exam._id) }).lean();
    const done = new Set<string>(prog?.done || []);

    // past days keep the first plan (so they do not change); days from today share out what is still left
    const plan = new Map<string, string[]>();
    const fill = (from: Date, left: Map<string, number>) => {
      for (const day of studyDays.filter(x => x.d >= from)) {
        const pick: string[] = [];
        for (let slot = 0; slot < 2; slot++) {
          let bestKey = ''; let bestScore = 0;
          for (const s of subjects.values()) {
            if (pick.includes(s.key) || day.d >= s.paperDay) continue;
            const need = left.get(s.key) || 0;
            if (need <= 0) continue;
            const daysLeft = Math.max(1, Math.round((s.paperDay.getTime() - day.d.getTime()) / DAY));
            const score = need / daysLeft + s.weight * 0.01;
            if (score > bestScore) { bestScore = score; bestKey = s.key; }
          }
          if (bestKey) { pick.push(bestKey); left.set(bestKey, (left.get(bestKey) || 0) - 1); }
        }
        plan.set(day.date, pick);
      }
    };
    fill(start, new Map(want));
    if (today > start) {
      const doneBy = new Map<string, number>();
      for (const k of done) { const sub = k.split('|')[1]; doneBy.set(sub, (doneBy.get(sub) || 0) + 1); }
      const left = new Map([...want.entries()].map(([k, v]) => [k, Math.max(0, v - (doneBy.get(k) || 0))]));
      fill(today, left);
    }

    const out = days.map(x => {
      const past = x.d < today;
      const sessions = x.kind === 'study'
        ? (plan.get(x.date) || []).map(k => ({ key: `${x.date}|${k}`, subjectId: k, subject: subjects.get(k)!.name, minutes: 30, done: done.has(`${x.date}|${k}`) }))
        : x.kind === 'light'
          ? exam.papers.filter((p: any) => iso(new Date(p.day.getTime() - DAY)) === x.date).map((p: any) => {
              const k = [...subjects.values()].find(s => s.name === (p.subject || 'Subject'))?.key || 'paper';
              return { key: `${x.date}|${k}`, subjectId: k, subject: p.subject, minutes: 20, light: true, done: done.has(`${x.date}|${k}`) };
            })
          : [];
      const papers = x.kind === 'exam' ? exam.papers.filter((p: any) => iso(p.day) === x.date).map((p: any) => ({ subject: p.subject, startTime: p.startTime, endTime: p.endTime, room: p.room })) : [];
      return { date: x.date, kind: x.kind, past, today: x.date === iso(today), sessions, papers };
    });
    const planned = out.flatMap(d => d.sessions);
    const daysTo = Math.max(0, Math.round((firstPaper.getTime() - today.getTime()) / DAY));
    return {
      ...base,
      exam: { _id: exam._id, name: exam.name, startDate: firstPaper, endDate: lastPaper, daysTo, papers: exam.papers.map((p: any) => ({ subject: p.subject, date: p.day, startTime: p.startTime, endTime: p.endTime })) },
      days: out,
      subjects: [...subjects.values()].map(s => ({ key: s.key, name: s.name, paperDate: s.paperDay, sessions: want.get(s.key) || 0, done: [...done].filter(k => k.endsWith('|' + s.key)).length, moreCare: s.weight >= 2 })),
      doneCount: planned.filter(s => s.done).length,
      totalCount: planned.length,
      later: exams.slice(1, 4).map((e: any) => ({ _id: e._id, name: e.name, startDate: e.papers[0]?.day || e.startDate })),
      message: daysTo === 0 ? `${exam.name} starts today. Good luck, ${first}!` : `${exam.name} starts in ${daysTo} ${daysTo === 1 ? 'day' : 'days'}. Small, steady steps are enough.`,
    };
  }

  async tick(user: any, studentId: string | undefined, examId: string, key: string, done: boolean) {
    const code = user.schoolCode;
    const sid = await this.childOf(user, studentId);
    if (!Types.ObjectId.isValid(examId)) throw new BadRequestException('That exam is not valid.');
    if (!/^\d{4}-\d{2}-\d{2}\|[\w-]{1,60}$/.test(String(key || ''))) throw new BadRequestException('That session is not valid.');
    const Progress = await this.m(code, 'RevisionProgress');
    await Progress.updateOne(
      { student: new Types.ObjectId(sid), exam: new Types.ObjectId(examId) },
      done ? { $addToSet: { done: key } } : { $pull: { done: key } },
      { upsert: true },
    );
    return { key, done };
  }

  // ───────────────────────── achievements ─────────────────────────

  async familyAchievements(user: any, studentId?: string) {
    const sid = await this.childOf(user, studentId);
    const cls: any = await this.myClass.get(user, sid);
    return { student: cls.student, children: cls.children, ...(await this.achievements(user.schoolCode, sid, true)) };
  }

  /**
   * Everything a student has done well: added by staff, plus found automatically in school records
   * (events they took part in or led, top-3 class places, big improvements, months of full attendance).
   */
  async achievements(code: string, sid: string, familyView = false) {
    const id = new Types.ObjectId(sid);
    const [Achievement, Event, Result, Attendance, Exam, Subject] = await Promise.all(['Achievement', 'SchoolEvent', 'Result', 'Attendance', 'Exam', 'Subject'].map(n => this.m(code, n)));
    const now = new Date();
    const [manual, events, results, att] = await Promise.all([
      Achievement.find({ student: id }).sort({ date: -1 }).lean(),
      Event.find({ $or: [{ assignedStudents: id }, { leaders: id }], startDate: { $lte: now }, status: { $ne: 'cancelled' }, isActive: { $ne: false } })
        .select('title type startDate leaders').lean(),
      Result.find({ student: id, isPublished: true }).select('exam class subjects percentage createdAt').lean(),
      Attendance.aggregate([
        { $match: { 'records.student': id, subject: { $in: [null] } } },
        { $unwind: '$records' }, { $match: { 'records.student': id } },
        { $group: { _id: { y: { $year: '$date' }, m: { $month: '$date' } }, days: { $sum: 1 }, missed: { $sum: { $cond: [{ $eq: ['$records.status', 'absent'] }, 1, 0] } } } },
      ]),
    ]);
    const items: any[] = (manual as any[]).map(m => ({
      _id: String(m._id), source: 'staff', title: m.title, category: m.category, level: m.level, position: m.position, date: m.date,
      description: m.description, certificateUrl: m.certificateUrl, addedBy: familyView ? undefined : m.addedByName,
    }));
    const evCat: Record<string, string> = { sports: 'sports', cultural: 'arts', celebration: 'arts', competition: 'competition', academic: 'academic' };
    for (const e of events as any[]) {
      const lead = (e.leaders || []).some((x: any) => String(x) === sid);
      items.push({ _id: `event-${e._id}`, source: 'events', title: e.title, category: evCat[e.type] || 'other', level: 'school', position: lead ? 'Led a team' : 'Took part', date: e.startDate });
    }
    // class places and improvements, from published results only
    const examIds = (results as any[]).map(r => r.exam);
    const [exams, subjects] = await Promise.all([
      Exam.find({ _id: { $in: examIds } }).select('name startDate').lean(),
      Subject.find({}).select('name').lean(),
    ]);
    const examBy = new Map((exams as any[]).map(e => [String(e._id), e]));
    const subjName = new Map((subjects as any[]).map(s => [String(s._id), s.name]));
    for (const r of results as any[]) {
      const ex = examBy.get(String(r.exam)); if (!ex) continue;
      const mates: any[] = await Result.find({ exam: r.exam, class: r.class, isPublished: true }).select('student percentage').lean();
      const me = Number(r.percentage);
      if (mates.length >= 5 && Number.isFinite(me)) {
        const place = 1 + mates.filter(m => Number(m.percentage) > me + 1e-9).length;
        if (place <= 3) items.push({ _id: `rank-${r._id}`, source: 'results', title: `${['1st', '2nd', '3rd'][place - 1]} in class`, category: 'academic', level: 'class', position: `${ex.name}`, date: ex.startDate || r.createdAt });
      }
    }
    const ordered = (results as any[]).map(r => ({ r, ex: examBy.get(String(r.exam)) })).filter(x => x.ex).sort((a, b) => +new Date(a.ex.startDate) - +new Date(b.ex.startDate));
    for (let i = 1; i < ordered.length; i++) {
      const prev = new Map<string, number>((ordered[i - 1].r.subjects || []).filter((p: any) => p.maxMarks > 0).map((p: any) => [String(p.subject), (p.obtainedMarks / p.maxMarks) * 100]));
      for (const p of ordered[i].r.subjects || []) {
        if (!(p.maxMarks > 0)) continue;
        const was = prev.get(String(p.subject)); const nowPct = (p.obtainedMarks / p.maxMarks) * 100;
        if (was != null && nowPct - was >= 15 && nowPct >= 50) {
          items.push({ _id: `up-${ordered[i].r._id}-${p.subject}`, source: 'results', title: `Big improvement in ${subjName.get(String(p.subject)) || 'a subject'}`, category: 'academic', level: 'class', position: `+${Math.round(nowPct - was)}% in ${ordered[i].ex.name}`, date: ordered[i].ex.startDate });
        }
      }
    }
    const thisMonth = `${now.getFullYear()}-${now.getMonth() + 1}`;
    for (const m of att as any[]) {
      if (`${m._id.y}-${m._id.m}` === thisMonth) continue; // only finished months
      if (m.days >= 12 && m.missed === 0) {
        const d = new Date(m._id.y, m._id.m - 1, 1);
        items.push({ _id: `att-${m._id.y}-${m._id.m}`, source: 'attendance', title: 'Full attendance', category: 'other', level: 'class', position: d.toLocaleString('en-GB', { month: 'long', year: 'numeric' }), date: new Date(m._id.y, m._id.m, 0) });
      }
    }
    items.sort((a, b) => +new Date(b.date) - +new Date(a.date));
    const count = (src: string) => items.filter(i => i.source === src).length;
    return { items, counts: { total: items.length, staff: count('staff'), events: count('events'), results: count('results'), attendance: count('attendance') } };
  }

  async addAchievement(user: any, body: any) {
    const code = user.schoolCode;
    if (!Types.ObjectId.isValid(body?.student)) throw new BadRequestException('Choose the student.');
    const Student = await this.m(code, 'Student');
    const st: any = await Student.findById(body.student).select('_id currentAcademicYear').lean();
    if (!st) throw new NotFoundException('Student not found');
    const title = String(body.title || '').trim();
    if (title.length < 3) throw new BadRequestException('Give the achievement a name (at least 3 letters).');
    const date = new Date(body.date || Date.now());
    if (isNaN(+date)) throw new BadRequestException('That date is not valid.');
    if (date.getTime() > Date.now() + DAY) throw new BadRequestException('The date can’t be in the future.');
    if (body.category && !(ACHIEVEMENT_CATEGORIES as readonly string[]).includes(body.category)) throw new BadRequestException('Pick a type from the list.');
    if (body.level && !(ACHIEVEMENT_LEVELS as readonly string[]).includes(body.level)) throw new BadRequestException('Pick a level from the list.');
    const url = String(body.certificateUrl || '').trim();
    if (url && !/^https?:\/\/\S+$/i.test(url)) throw new BadRequestException('The certificate link must start with http:// or https://');
    const User = await this.m(code, 'User');
    const me: any = await User.findById(user.id || user.sub).select('firstName lastName').lean().catch(() => null);
    const A = await this.m(code, 'Achievement');
    const doc = await A.create({
      student: st._id, title, category: body.category || 'other', level: body.level || 'school', position: String(body.position || '').trim(),
      date, description: String(body.description || '').trim(), certificateUrl: url, academicYear: st.currentAcademicYear,
      addedBy: user.id || user.sub, addedByName: me ? `${me.firstName || ''} ${me.lastName || ''}`.trim() : '',
    });
    return doc.toObject();
  }

  async removeAchievement(user: any, id: string) {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException('Only achievements added by staff can be removed.');
    const A = await this.m(user.schoolCode, 'Achievement');
    const r = await A.deleteOne({ _id: new Types.ObjectId(id) });
    if (!r.deletedCount) throw new NotFoundException('Achievement not found');
    return { removed: true };
  }
}
