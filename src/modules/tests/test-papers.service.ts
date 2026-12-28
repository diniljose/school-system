import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { SchoolStructureService } from '../school-structure/school-structure.service';
import { QuestionBankService } from './question-bank.service';
import { assertPaperAccess, assertTeaches, cleanBody, isLeader, marksOf, oid, sameId, totalMarks, uid } from './tests-access';
import { problemWith } from './grading';

export const DEFAULT_TEST_SETTINGS = {
  duration: 30, shuffleQuestions: true, shuffleOptions: true, attempts: 1,
  showResult: 'on_release', showAnswers: false, fullscreen: false, leaveLimit: 0,
};
const SETTING_KEYS = Object.keys(DEFAULT_TEST_SETTINGS);

/** Question papers: making, saving as you go, linking to an exam paper, printing and locking. */
@Injectable()
export class TestPapersService {
  constructor(
    private readonly tenants: TenantDatabaseService,
    private readonly structure: SchoolStructureService,
    private readonly bank: QuestionBankService,
  ) {}
  private m(code: string, name: string) { return this.tenants.getTenantModel<any>(code, name); }

  places(code: string, user: any) { return this.structure.teachingPlaces(code, user); }

  // ───────────────────────── school defaults for online tests ─────────────────────────

  async defaults(code: string) {
    const Settings = await this.m(code, 'Settings');
    const s: any = await Settings.findOne({}).select('testDefaults').lean();
    return { ...DEFAULT_TEST_SETTINGS, ...this.cleanSettings(s?.testDefaults || {}, true) };
  }

  async setDefaults(code: string, user: any, dto: any) {
    if (!isLeader(user)) throw new ForbiddenException('Only the principal can change the school defaults.');
    const Settings = await this.m(code, 'Settings');
    const next = { ...(await this.defaults(code)), ...this.cleanSettings(dto, true) };
    await Settings.updateOne({}, { $set: { testDefaults: next } }, { upsert: false });
    return next;
  }

  private cleanSettings(s: any, defaultsOnly = false) {
    const out: any = {};
    if (!s || typeof s !== 'object') return out;
    const num = (v: any, lo: number, hi: number) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(Math.max(n, lo), hi) : undefined; };
    if (s.duration !== undefined) out.duration = num(s.duration, 0, 600);
    if (s.attempts !== undefined) out.attempts = num(s.attempts, 1, 5);
    if (s.leaveLimit !== undefined) out.leaveLimit = num(s.leaveLimit, 0, 20);
    for (const k of ['shuffleQuestions', 'shuffleOptions', 'showAnswers', 'fullscreen']) if (s[k] !== undefined) out[k] = !!s[k];
    if (s.showResult !== undefined) out.showResult = s.showResult === 'on_submit' ? 'on_submit' : 'on_release';
    if (!defaultsOnly) {
      for (const k of ['opensAt', 'closesAt']) {
        if (s[k] === null || s[k] === '') out[k] = null;
        else if (s[k] !== undefined) { const d = new Date(s[k]); if (isNaN(+d)) throw new BadRequestException('Check the opening and closing times.'); out[k] = d; }
      }
    }
    Object.keys(out).forEach(k => out[k] === undefined && delete out[k]);
    return out;
  }

  // ───────────────────────── exam papers a person can make a question paper for ─────────────────────────

  async examOptions(code: string, user: any) {
    const [Exam, Year, Paper] = await Promise.all([this.m(code, 'Exam'), this.m(code, 'AcademicYear'), this.m(code, 'TestPaper')]);
    const year: any = await Year.findOne({ isCurrent: true }).select('_id name').lean();
    const exams: any[] = await Exam.find({ ...(year ? { academicYear: year._id } : {}), status: { $nin: ['cancelled'] } })
      .select('name examType startDate endDate schedule scope createdBy').populate('schedule.class', 'name grade sections').populate('schedule.subject', 'name').sort({ startDate: 1 }).lean();
    const leader = isLeader(user);
    const places = leader ? [] : (await this.places(code, user)).places;
    const papers: any[] = await Paper.find({ exam: { $in: exams.map(e => e._id) }, ...(leader ? {} : { createdBy: oid(uid(user)) }) }).select('exam class subject sections title status').lean();
    const out: any[] = [];
    for (const e of exams) {
      for (const s of e.schedule || []) {
        const classId = String(s.class?._id || s.class); const subjectId = String(s.subject?._id || s.subject);
        if (!classId || !subjectId) continue;
        if (!leader && !places.some((p: any) => p.classId === classId && (!s.section || p.section === s.section) && p.subjects.some((x: any) => String(x._id) === subjectId))) continue;
        const existing = papers.find(p => sameId(p.exam, e._id) && sameId(p.class, classId) && sameId(p.subject, subjectId) && (!s.section || (p.sections || []).includes(s.section) || !(p.sections || []).length));
        out.push({
          examId: String(e._id), examName: e.name, examType: e.examType, scheduleId: String(s._id),
          classId, className: s.class?.name || '', grade: s.class?.grade ?? null, section: s.section || '',
          subjectId, subjectName: s.subject?.name || '', date: s.date, startTime: s.startTime, endTime: s.endTime,
          maxMarks: s.maxMarks, passingMarks: s.passingMarks,
          paperId: existing ? String(existing._id) : null, paperStatus: existing?.status || null,
        });
      }
    }
    return { academicYear: year ? { _id: String(year._id), name: year.name } : null, items: out };
  }

  // ───────────────────────── list / open ─────────────────────────

  async list(code: string, user: any, q: { status?: string; class?: string; subject?: string; search?: string; exam?: string }) {
    const Paper = await this.m(code, 'TestPaper');
    const filter: any = {};
    if (!isLeader(user)) filter.createdBy = oid(uid(user));
    if (q.status && ['draft', 'ready', 'closed'].includes(q.status)) filter.status = q.status;
    if (oid(q.class)) filter.class = oid(q.class);
    if (oid(q.subject)) filter.subject = oid(q.subject);
    if (oid(q.exam)) filter.exam = oid(q.exam);
    if (q.search) filter.title = { $regex: String(q.search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').slice(0, 60), $options: 'i' };
    const rows: any[] = await Paper.find(filter).select('-parts.items.body.guide -prints')
      .populate('class', 'name grade').populate('subject', 'name').sort({ updatedAt: -1 }).limit(300).lean();
    const Attempt = await this.m(code, 'TestAttempt');
    const counts: any[] = rows.length ? await Attempt.aggregate([
      { $match: { paper: { $in: rows.map(r => r._id) } } },
      { $group: { _id: '$paper', started: { $sum: 1 }, submitted: { $sum: { $cond: [{ $ne: ['$status', 'in_progress'] }, 1, 0] } }, pending: { $sum: { $cond: [{ $gt: ['$pending', 0] }, 1, 0] } } } },
    ]) : [];
    const byPaper = new Map(counts.map(c => [String(c._id), c]));
    return {
      items: rows.map(r => ({
        _id: String(r._id), title: r.title, status: this.liveStatus(r), mode: r.mode,
        class: String(r.class?._id || r.class), className: r.class?.name || '', sections: r.sections || [],
        subject: String(r.subject?._id || r.subject), subjectName: r.subject?.name || '',
        examName: r.examName || null, exam: r.exam ? String(r.exam) : null, date: r.date || null, maxMarks: r.maxMarks ?? null,
        total: totalMarks(r), questions: (r.parts || []).reduce((a: number, p: any) => a + (p.items || []).length, 0),
        createdByName: r.createdByName || '', mine: sameId(r.createdBy, uid(user)), updatedAt: r.updatedAt,
        opensAt: r.settings?.opensAt || null, closesAt: r.settings?.closesAt || null, released: !!r.released,
        attempts: byPaper.get(String(r._id)) || { started: 0, submitted: 0, pending: 0 }, sentToResultsAt: r.sentToResultsAt || null,
      })),
    };
  }

  /** draft | ready | live (online and open now) | closed */
  liveStatus(p: any): string {
    if (p.status !== 'ready') return p.status;
    if (p.mode === 'offline') return 'ready';
    const now = Date.now();
    const o = p.settings?.opensAt ? +new Date(p.settings.opensAt) : null;
    const c = p.settings?.closesAt ? +new Date(p.settings.closesAt) : null;
    if (c && now > c) return 'closed';
    if (o && now < o) return 'scheduled';
    if (o || c) return 'live';
    return 'ready';
  }

  async get(code: string, user: any, id: string) {
    const paper = await this.load(code, id);
    assertPaperAccess(user, paper, 'view');
    return this.full(code, user, paper);
  }

  private async load(code: string, id: string) {
    const Paper = await this.m(code, 'TestPaper');
    const p: any = oid(id) ? await Paper.findById(id).lean() : null;
    if (!p) throw new NotFoundException('Paper not found');
    return p;
  }

  private async full(code: string, user: any, p: any) {
    const [Class, Subject, Attempt] = await Promise.all([this.m(code, 'Class'), this.m(code, 'Subject'), this.m(code, 'TestAttempt')]);
    const [cls, subj, started]: any[] = await Promise.all([
      Class.findById(p.class).select('name grade sections').lean(), Subject.findById(p.subject).select('name code').lean(), Attempt.countDocuments({ paper: p._id }),
    ]);
    const problems: { item: string; text: string }[] = [];
    for (const part of p.parts || []) for (const it of part.items || []) {
      const pr = problemWith(it.body, it.marks);
      if (pr) problems.push({ item: String(it._id), text: pr });
    }
    const total = totalMarks(p);
    return {
      ...p, _id: String(p._id), status: this.liveStatus(p), savedStatus: p.status,
      className: cls?.name || '', grade: cls?.grade ?? null, classSections: (cls?.sections || []).map((s: any) => s.name || s),
      subjectName: subj?.name || '', total, problems, started,
      locked: started > 0, mine: sameId(p.createdBy, uid(user)), canEdit: isLeader(user) || sameId(p.createdBy, uid(user)),
      prints: isLeader(user) ? p.prints : undefined,
    };
  }

  // ───────────────────────── create / save ─────────────────────────

  async create(code: string, user: any, dto: any, byName: string) {
    const Paper = await this.m(code, 'TestPaper');
    let base: any = {};
    if (dto.scheduleId && dto.examId) {
      // from an exam paper: class, subject, date, time and marks come from the exam
      const opt = (await this.examOptions(code, user)).items.find(i => i.examId === String(dto.examId) && i.scheduleId === String(dto.scheduleId));
      if (!opt) throw new ForbiddenException('You can only make papers for exam papers of the classes and subjects you teach.');
      if (opt.paperId) throw new ConflictException({ message: 'There is already a question paper for this exam paper.', paperId: opt.paperId });
      base = {
        title: `${opt.examName} · ${opt.subjectName}`, exam: oid(opt.examId), examName: opt.examName, class: oid(opt.classId),
        sections: opt.section ? [opt.section] : await this.ownSections(code, user, opt.classId, opt.subjectId),
        subject: oid(opt.subjectId), date: opt.date, startTime: opt.startTime, endTime: opt.endTime, maxMarks: opt.maxMarks, passingMarks: opt.passingMarks,
        settings: { ...(await this.defaults(code)), duration: this.minutes(opt.startTime, opt.endTime) || (await this.defaults(code)).duration },
      };
    } else {
      const classId = oid(dto.class); const subjectId = oid(dto.subject);
      if (!classId || !subjectId) throw new BadRequestException('Choose the class and subject.');
      const sections = this.cleanSections(dto.sections);
      let use = sections;
      if (!isLeader(user)) {
        const r = assertTeaches((await this.places(code, user)).places, String(classId), String(subjectId), sections);
        if (r === 'own') use = await this.ownSections(code, user, String(classId), String(subjectId));
      }
      const title = String(dto.title || '').trim().slice(0, 200);
      base = { title: title || 'Class test', class: classId, subject: subjectId, sections: use, maxMarks: dto.maxMarks ? marksOf(dto.maxMarks, 0) : undefined, settings: await this.defaults(code) };
    }
    const Year = await this.m(code, 'AcademicYear');
    const year: any = await Year.findOne({ isCurrent: true }).select('_id').lean();
    const doc = await Paper.create({
      ...base, academicYear: year?._id, mode: ['online', 'both'].includes(dto.mode) ? dto.mode : 'offline',
      parts: [{ title: 'Section A', instructions: '', items: [] }], instructions: 'Answer all questions.',
      createdBy: oid(uid(user)), createdByName: byName, updatedBy: oid(uid(user)),
    });
    return this.full(code, user, doc.toObject());
  }

  private minutes(a?: string, b?: string) {
    const t = (s?: string) => { const m = String(s || '').match(/^(\d{1,2}):(\d{2})/); return m ? +m[1] * 60 + +m[2] : null; };
    const x = t(a), y = t(b);
    return x !== null && y !== null && y > x ? y - x : 0;
  }

  private cleanSections(v: any): string[] {
    return [...new Set((Array.isArray(v) ? v : []).map((s: any) => String(s).trim()).filter(Boolean))].slice(0, 30) as string[];
  }

  private async ownSections(code: string, user: any, classId: string, subjectId: string) {
    if (isLeader(user)) return [];
    const { places } = await this.places(code, user);
    return places.filter((p: any) => p.classId === classId && p.section && p.subjects.some((s: any) => String(s._id) === subjectId)).map((p: any) => p.section);
  }

  /**
   * Save the paper (called every few seconds while editing). `rev` must match the saved one,
   * so two open windows never overwrite each other's work.
   */
  async save(code: string, user: any, id: string, dto: any) {
    const Paper = await this.m(code, 'TestPaper');
    const cur = await this.load(code, id);
    assertPaperAccess(user, cur, 'edit');
    if (dto.rev !== undefined && Number(dto.rev) !== cur.rev) {
      throw new ConflictException({ message: 'This paper was changed in another window. Reload it to see the latest version.', rev: cur.rev });
    }
    const Attempt = await this.m(code, 'TestAttempt');
    const started = await Attempt.countDocuments({ paper: cur._id });
    const set: any = { updatedBy: oid(uid(user)) };

    if (dto.title !== undefined) { const t = String(dto.title).trim().slice(0, 200); if (!t) throw new BadRequestException('Give the paper a name.'); set.title = t; }
    if (dto.instructions !== undefined) set.instructions = String(dto.instructions).slice(0, 3000);
    if (dto.mode !== undefined && !started) set.mode = ['online', 'both'].includes(dto.mode) ? dto.mode : 'offline';
    if (dto.settings !== undefined) {
      const s = this.cleanSettings(dto.settings);
      // once students have started, only the closing time can change (to give more time)
      const allowed = started ? ['closesAt'] : [...SETTING_KEYS, 'opensAt', 'closesAt'];
      const next: any = { ...(cur.settings || {}) };
      for (const k of allowed) if (k in s) next[k] = s[k];
      if (next.opensAt && next.closesAt && +new Date(next.closesAt) <= +new Date(next.opensAt)) throw new BadRequestException('The test must close after it opens.');
      set.settings = next;
    }
    if (!cur.exam) {
      if (dto.maxMarks !== undefined) set.maxMarks = dto.maxMarks === null || dto.maxMarks === '' ? undefined : marksOf(dto.maxMarks, 0);
      if (dto.date !== undefined) set.date = dto.date ? new Date(dto.date) : undefined;
      if (dto.sections !== undefined && !started) {
        const sections = this.cleanSections(dto.sections);
        if (!isLeader(user)) assertTeaches((await this.places(code, user)).places, String(cur.class), String(cur.subject), sections.length ? sections : cur.sections);
        set.sections = sections;
      }
    }
    if (dto.parts !== undefined) {
      if (started) throw new BadRequestException('Students have already started this test, so its questions cannot change.');
      set.parts = this.cleanParts(dto.parts);
      const before = new Set((cur.parts || []).flatMap((p: any) => (p.items || []).map((i: any) => String(i.source || ''))).filter(Boolean));
      const added = set.parts.flatMap((p: any) => p.items.map((i: any) => String(i.source || ''))).filter((s: string) => s && !before.has(s));
      if (added.length) await this.bank.markUsed(code, added);
    }
    // any real change to a ready paper makes it a draft again until it is checked and marked ready
    if (cur.status === 'ready' && (set.parts || set.mode) && !started) set.status = 'draft';
    const saved: any = await Paper.findOneAndUpdate({ _id: cur._id, rev: cur.rev }, { $set: set, $inc: { rev: 1 } }, { new: true }).lean();
    if (!saved) throw new ConflictException({ message: 'This paper was changed in another window. Reload it to see the latest version.' });
    return this.full(code, user, saved);
  }

  private cleanParts(parts: any): any[] {
    if (!Array.isArray(parts)) throw new BadRequestException('The paper is incomplete.');
    if (parts.length > 20) throw new BadRequestException('A paper can have up to 20 sections.');
    let count = 0;
    return parts.map((p: any) => {
      const items = (Array.isArray(p?.items) ? p.items : []).map((it: any) => {
        count++;
        const out: any = { body: cleanBody(it?.body), marks: marksOf(it?.marks, 1), partial: !!it?.partial };
        if (oid(it?._id)) out._id = oid(it._id);
        if (oid(it?.source)) out.source = oid(it.source);
        return out;
      });
      const part: any = { title: String(p?.title || '').slice(0, 200), instructions: String(p?.instructions || '').slice(0, 2000), items };
      if (oid(p?._id)) part._id = oid(p._id);
      return part;
    }).map(p => { if (count > 300) throw new BadRequestException('A paper can have up to 300 questions.'); return p; });
  }

  /** Check and lock for use: every question complete, and marks add up to the exam's maximum. */
  async setReady(code: string, user: any, id: string, ready: boolean) {
    const Paper = await this.m(code, 'TestPaper');
    const cur = await this.load(code, id);
    assertPaperAccess(user, cur, 'edit');
    if (!ready) {
      const Attempt = await this.m(code, 'TestAttempt');
      if (await Attempt.exists({ paper: cur._id })) throw new BadRequestException('Students have already started this test, so it cannot go back to draft.');
      await Paper.updateOne({ _id: cur._id }, { $set: { status: 'draft' }, $inc: { rev: 1 } });
      return this.get(code, user, id);
    }
    const items = (cur.parts || []).flatMap((p: any) => p.items || []);
    if (!items.length) throw new BadRequestException('Add at least one question.');
    for (const it of items) {
      const pr = problemWith(it.body, it.marks);
      if (pr) throw new BadRequestException({ message: `A question is not finished: ${pr}`, item: String(it._id) });
    }
    const total = totalMarks(cur);
    if (cur.maxMarks && Math.abs(total - cur.maxMarks) > 0.001) {
      throw new BadRequestException(`The questions add up to ${total} marks, but this paper is out of ${cur.maxMarks}. Change some marks so they match.`);
    }
    if (cur.mode !== 'offline') {
      const s = cur.settings || {};
      if (!s.opensAt || !s.closesAt) throw new BadRequestException('Set when the online test opens and closes.');
      if (+new Date(s.closesAt) <= +new Date(s.opensAt)) throw new BadRequestException('The test must close after it opens.');
    }
    const set: any = { status: 'ready' };
    if (!cur.maxMarks) set.maxMarks = total;
    await Paper.updateOne({ _id: cur._id }, { $set: set, $inc: { rev: 1 } });
    return this.get(code, user, id);
  }

  async close(code: string, user: any, id: string) {
    const Paper = await this.m(code, 'TestPaper');
    const cur = await this.load(code, id);
    assertPaperAccess(user, cur, 'edit');
    await Paper.updateOne({ _id: cur._id }, { $set: { 'settings.closesAt': new Date() }, $inc: { rev: 1 } });
    return this.get(code, user, id);
  }

  async remove(code: string, user: any, id: string) {
    const [Paper, Attempt] = await Promise.all([this.m(code, 'TestPaper'), this.m(code, 'TestAttempt')]);
    const cur = await this.load(code, id);
    assertPaperAccess(user, cur, 'edit');
    if (await Attempt.exists({ paper: cur._id })) throw new BadRequestException('Students have taken this test, so it cannot be deleted. Close it instead.');
    await Paper.deleteOne({ _id: cur._id });
    return { removed: true };
  }

  /** Make a new draft from an existing paper (for another class, section or year). */
  async copy(code: string, user: any, id: string, dto: any, byName: string) {
    const src = await this.load(code, id);
    assertPaperAccess(user, src, 'view');
    const target = dto?.scheduleId ? { examId: dto.examId, scheduleId: dto.scheduleId } : { class: dto?.class || src.class, subject: dto?.subject || src.subject, sections: dto?.sections ?? src.sections, title: `${src.title} (copy)`, maxMarks: src.exam ? undefined : src.maxMarks };
    const made: any = await this.create(code, user, { ...target, mode: src.mode }, byName);
    const parts = (src.parts || []).map((p: any) => ({ title: p.title, instructions: p.instructions, items: (p.items || []).map((i: any) => ({ body: i.body, marks: i.marks, partial: i.partial, source: i.source })) }));
    return this.save(code, user, made._id, { rev: made.rev, parts, instructions: src.instructions });
  }

  /** Record a print (who and when) before the browser prints. Answer keys only for the author and leaders. */
  async logPrint(code: string, user: any, id: string, dto: any, byName: string) {
    const Paper = await this.m(code, 'TestPaper');
    const cur = await this.load(code, id);
    assertPaperAccess(user, cur, 'view');
    const withAnswers = !!dto?.withAnswers;
    const copies = Math.min(Math.max(Math.round(Number(dto?.copies) || 1), 1), 2000);
    const entry = { by: uid(user), byName, at: new Date(), copies, withAnswers };
    await Paper.updateOne({ _id: cur._id }, { $push: { prints: { $each: [entry], $slice: -200 } } });
    return { ok: true, printedAt: entry.at, byName };
  }
}

export const toObjectId = (v: any) => new Types.ObjectId(String(v));
