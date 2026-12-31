import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { ResultsService } from '../results/results.service';
import { familyStudentIds } from '../my-class/my-class.service';
import { TestPapersService } from './test-papers.service';
import { assertPaperAccess, forStudent, isLeader, oid, seededShuffle, totalMarks, uid } from './tests-access';
import { grade } from './grading';

const GRACE_MS = 30_000;          // answers arriving up to 30 s after the end still count (slow networks)

/** Online tests: students taking them, automatic marking, teachers marking written answers, and sending marks on. */
@Injectable()
export class TestAttemptsService {
  constructor(
    private readonly tenants: TenantDatabaseService,
    private readonly papers: TestPapersService,
    private readonly results: ResultsService,
  ) {}
  private m(code: string, name: string) { return this.tenants.getTenantModel<any>(code, name); }

  // ───────────────────────── student ─────────────────────────

  private async me(code: string, user: any) {
    if (user?.role !== 'student') throw new ForbiddenException('Online tests are taken from the student’s own sign-in.');
    const [id] = await familyStudentIds(this.tenants, user);
    if (!id) throw new ForbiddenException('No student record is linked to this sign-in.');
    const Student = await this.m(code, 'Student');
    const s: any = await Student.findById(id).select('firstName lastName currentClass currentSection').lean();
    if (!s?.currentClass) throw new ForbiddenException('You are not in a class yet.');
    return s;
  }

  /** papers this student can see: online, ready, for their class and section */
  private forStudentFilter(s: any) {
    return {
      status: 'ready', mode: { $in: ['online', 'both'] }, class: s.currentClass,
      $or: [{ sections: { $size: 0 } }, { sections: s.currentSection || '' }],
    };
  }

  /** student: themselves; parent: one of their children (read only) */
  private async whose(code: string, user: any, studentId?: string) {
    if (user?.role === 'student') return this.me(code, user);
    if (user?.role !== 'parent') throw new ForbiddenException('Only students and their parents can see these tests.');
    const ids = (await familyStudentIds(this.tenants, user)).map(String);
    const id = studentId && ids.includes(String(studentId)) ? String(studentId) : ids[0];
    if (studentId && !ids.includes(String(studentId))) throw new ForbiddenException('You can only see your own children’s tests.');
    if (!id) throw new ForbiddenException('No child is linked to this sign-in.');
    const Student = await this.m(code, 'Student');
    const s: any = await Student.findById(id).select('firstName lastName currentClass currentSection').lean();
    if (!s?.currentClass) throw new ForbiddenException('Your child is not in a class yet.');
    return s;
  }

  async myList(code: string, user: any, studentId?: string) {
    const s = await this.whose(code, user, studentId);
    const [Paper, Attempt] = await Promise.all([this.m(code, 'TestPaper'), this.m(code, 'TestAttempt')]);
    const rows: any[] = await Paper.find(this.forStudentFilter(s)).select('title subject examName settings released maxMarks parts.items.marks mode')
      .populate('subject', 'name').sort({ 'settings.opensAt': -1 }).limit(100).lean();
    const attempts: any[] = rows.length ? await Attempt.find({ paper: { $in: rows.map(r => r._id) }, student: s._id }).select('paper number status score maxScore submittedAt pending deadline').lean() : [];
    const now = Date.now();
    const items = [];
    for (const r of rows) {
      const mine = attempts.filter(a => String(a.paper) === String(r._id)).sort((a, b) => b.number - a.number);
      const last = mine[0];
      const o = r.settings?.opensAt ? +new Date(r.settings.opensAt) : 0;
      const c = r.settings?.closesAt ? +new Date(r.settings.closesAt) : Infinity;
      if (last?.status === 'in_progress' && last.deadline && now > +new Date(last.deadline) + GRACE_MS) await this.finish(code, String(last._id), true);
      const left = (r.settings?.attempts || 1) - mine.filter(a => a.status !== 'in_progress').length;
      let state: string;
      if (last?.status === 'in_progress' && !(last.deadline && now > +new Date(last.deadline) + GRACE_MS)) state = 'in_progress';
      else if (now < o) state = 'upcoming';
      else if (now > c) state = mine.length ? 'done' : 'missed';
      else state = left > 0 ? (mine.length ? 'retake' : 'open') : 'done';
      items.push({
        _id: String(r._id), title: r.title, subjectName: r.subject?.name || '', examName: r.examName || null,
        opensAt: r.settings?.opensAt || null, closesAt: r.settings?.closesAt || null, duration: r.settings?.duration || 0,
        questions: (r.parts || []).reduce((a: number, p: any) => a + (p.items || []).length, 0), maxMarks: r.maxMarks ?? totalMarks(r),
        state, attemptsLeft: Math.max(0, left),
        result: last && last.status !== 'in_progress' ? this.showScore(r, last) : null,
      });
    }
    return { items, student: { _id: String(s._id), name: `${s.firstName || ''} ${s.lastName || ''}`.trim() }, canTake: user?.role === 'student' };
  }

  private showScore(paper: any, a: any) {
    const canShow = paper.released || (paper.settings?.showResult === 'on_submit' && !a.pending);
    return canShow ? { score: a.score, maxScore: a.maxScore, attemptId: String(a._id) } : { waiting: true, attemptId: String(a._id) };
  }

  /** Start (or carry on with) an attempt. Returns the questions without any answers. */
  async start(code: string, user: any, paperId: string) {
    const s = await this.me(code, user);
    const [Paper, Attempt] = await Promise.all([this.m(code, 'TestPaper'), this.m(code, 'TestAttempt')]);
    const paper: any = oid(paperId) ? await Paper.findOne({ _id: oid(paperId), ...this.forStudentFilter(s) }).lean() : null;
    if (!paper) throw new NotFoundException('This test is not available.');
    const now = Date.now();
    const o = paper.settings?.opensAt ? +new Date(paper.settings.opensAt) : 0;
    const c = paper.settings?.closesAt ? +new Date(paper.settings.closesAt) : Infinity;

    let a: any = await Attempt.findOne({ paper: paper._id, student: s._id, status: 'in_progress' }).lean();
    if (a && a.deadline && now > +new Date(a.deadline) + GRACE_MS) { await this.finish(code, String(a._id), true); a = null; }
    if (!a) {
      if (now < o) throw new BadRequestException('This test has not opened yet.');
      if (now > c) throw new BadRequestException('This test has closed.');
      const done = await Attempt.countDocuments({ paper: paper._id, student: s._id });
      if (done >= (paper.settings?.attempts || 1)) throw new BadRequestException('You have already taken this test.');
      const items = (paper.parts || []).flatMap((p: any) => (p.items || []).map((i: any) => i));
      const seed = `${s._id}:${paper._id}:${done + 1}`;
      const order = paper.settings?.shuffleQuestions
        ? (paper.parts || []).flatMap((p: any, pi: number) => seededShuffle((p.items || []).map((i: any) => String(i._id)), `${seed}:${pi}`))
        : items.map((i: any) => String(i._id));
      const optionOrder: Record<string, string[]> = {};
      for (const it of items) if (it.body.type === 'mcq') {
        const ids = (it.body.options || []).map((x: any) => x.id);
        optionOrder[String(it._id)] = paper.settings?.shuffleOptions ? seededShuffle(ids, `${seed}:${it._id}`) : ids;
      }
      const duration = Number(paper.settings?.duration) || 0;
      const deadline = duration ? Math.min(now + duration * 60_000, c) : (Number.isFinite(c) ? c : undefined);
      try {
        a = (await Attempt.create({
          paper: paper._id, student: s._id, number: done + 1, startedAt: new Date(now), deadline: deadline ? new Date(deadline) : undefined,
          order, optionOrder, answers: [], maxScore: totalMarks(paper), events: [{ at: new Date(now), kind: 'start' }],
        })).toObject();
      } catch (e: any) {
        // two taps on Start at once: use the attempt the first one made
        if (e?.code !== 11000) throw e;
        a = await Attempt.findOne({ paper: paper._id, student: s._id, status: 'in_progress' }).lean();
        if (!a) throw new BadRequestException('Could not start the test. Try again.');
      }
    }
    return this.studentView(paper, a, s);
  }

  private studentView(paper: any, a: any, s: any) {
    const byId = new Map<string, any>();
    const partOf = new Map<string, number>();
    (paper.parts || []).forEach((p: any, pi: number) => (p.items || []).forEach((i: any) => { byId.set(String(i._id), i); partOf.set(String(i._id), pi); }));
    const answers = new Map((a.answers || []).map((x: any) => [x.item, x]));
    const parts = (paper.parts || []).map((p: any, pi: number) => ({
      title: p.title, instructions: p.instructions,
      items: (a.order || []).filter((id: string) => partOf.get(id) === pi && byId.has(id)).map((id: string) => {
        const it = byId.get(id); const ans: any = answers.get(id);
        return { _id: id, marks: it.marks, ...forStudent(it.body, a.optionOrder?.[id]), answer: ans ? { choice: ans.choice, bool: ans.bool, text: ans.text } : null };
      }),
    })).filter((p: any) => p.items.length);
    return {
      attemptId: String(a._id), paperId: String(paper._id), title: paper.title, examName: paper.examName || null, instructions: paper.instructions,
      studentName: `${s.firstName || ''} ${s.lastName || ''}`.trim(), maxMarks: totalMarks(paper),
      startedAt: a.startedAt, deadline: a.deadline || null, serverNow: new Date(),
      settings: { fullscreen: !!paper.settings?.fullscreen, leaveLimit: paper.settings?.leaveLimit || 0 },
      leaves: a.leaves || 0, parts,
    };
  }

  private async ownAttempt(code: string, user: any, attemptId: string) {
    const s = await this.me(code, user);
    const Attempt = await this.m(code, 'TestAttempt');
    const a: any = oid(attemptId) ? await Attempt.findById(attemptId).lean() : null;
    if (!a || String(a.student) !== String(s._id)) throw new NotFoundException('Test not found');
    return { a, s };
  }

  /** an attempt the student, or a parent of that student, may look at */
  private async seeAttempt(code: string, user: any, attemptId: string) {
    const Attempt = await this.m(code, 'TestAttempt');
    const a: any = oid(attemptId) ? await Attempt.findById(attemptId).lean() : null;
    if (!a) throw new NotFoundException('Test not found');
    if (user?.role === 'student') { const s = await this.me(code, user); if (String(a.student) !== String(s._id)) throw new NotFoundException('Test not found'); return a; }
    if (user?.role === 'parent') { const ids = (await familyStudentIds(this.tenants, user)).map(String); if (!ids.includes(String(a.student))) throw new NotFoundException('Test not found'); return a; }
    throw new NotFoundException('Test not found');
  }

  /** Save answers as the student goes (only changed ones are sent). */
  async saveAnswers(code: string, user: any, attemptId: string, dto: any) {
    const { a } = await this.ownAttempt(code, user, attemptId);
    if (a.status !== 'in_progress') throw new BadRequestException('This test has already been submitted.');
    if (a.deadline && Date.now() > +new Date(a.deadline) + GRACE_MS) { await this.finish(code, attemptId, true); throw new BadRequestException('Time is up. Your answers were submitted.'); }
    const valid = new Set(a.order || []);
    const list: any[] = (Array.isArray(dto?.answers) ? dto.answers : []).slice(0, 400);
    const next = new Map((a.answers || []).map((x: any) => [x.item, x]));
    for (const x of list) {
      const item = String(x?.item || '');
      if (!valid.has(item)) continue;
      const clean: any = { item };
      if (Array.isArray(x.choice)) clean.choice = x.choice.slice(0, 10).map((c: any) => String(c).slice(0, 12));
      if (typeof x.bool === 'boolean') clean.bool = x.bool;
      if (Array.isArray(x.text)) clean.text = x.text.slice(0, 20).map((t: any) => String(t ?? '').slice(0, 20000));
      next.set(item, clean);
    }
    const Attempt = await this.m(code, 'TestAttempt');
    await Attempt.updateOne({ _id: a._id, status: 'in_progress' }, { $set: { answers: [...next.values()] } });
    return { saved: true, at: new Date() };
  }

  /** The student left the test screen (switched app or tab). Recorded; may hand the test in. */
  async leave(code: string, user: any, attemptId: string) {
    const { a } = await this.ownAttempt(code, user, attemptId);
    if (a.status !== 'in_progress') return { submitted: true };
    const [Attempt, Paper] = await Promise.all([this.m(code, 'TestAttempt'), this.m(code, 'TestPaper')]);
    const r: any = await Attempt.findOneAndUpdate({ _id: a._id, status: 'in_progress' }, { $inc: { leaves: 1 }, $push: { events: { $each: [{ at: new Date(), kind: 'leave' }], $slice: -100 } } }, { new: true }).lean();
    const paper: any = await Paper.findById(a.paper).select('settings').lean();
    const limit = paper?.settings?.leaveLimit || 0;
    if (limit && r && r.leaves >= limit) { await this.finish(code, attemptId, true); return { submitted: true, leaves: r.leaves, limit }; }
    return { submitted: false, leaves: r?.leaves || 0, limit };
  }

  async submit(code: string, user: any, attemptId: string) {
    await this.ownAttempt(code, user, attemptId);
    await this.finish(code, attemptId, false);
    return this.myResult(code, user, attemptId);
  }

  /** Submit and mark everything that can be marked automatically. Safe to call twice. */
  async finish(code: string, attemptId: string, auto: boolean) {
    const [Attempt, Paper] = await Promise.all([this.m(code, 'TestAttempt'), this.m(code, 'TestPaper')]);
    const a: any = await Attempt.findById(attemptId).lean();
    if (!a || a.status !== 'in_progress') return;
    const paper: any = await Paper.findById(a.paper).lean();
    const marked = this.markAll(paper, a.answers || [], a.order || []);
    await Attempt.updateOne({ _id: a._id, status: 'in_progress' }, {
      $set: { status: marked.pending ? 'submitted' : 'marked', submittedAt: new Date(), autoSubmitted: auto, answers: marked.answers, score: marked.score, pending: marked.pending },
      $push: { events: { at: new Date(), kind: auto ? 'auto_submit' : 'submit' } },
    });
  }

  /** marks for every question: automatic where possible, teacher's marks kept, the rest left waiting */
  private markAll(paper: any, answers: any[], order: string[]) {
    const items = new Map<string, any>();
    (paper.parts || []).forEach((p: any) => (p.items || []).forEach((i: any) => items.set(String(i._id), i)));
    const byItem = new Map(answers.map(x => [x.item, x]));
    const out: any[] = []; let score = 0; let pending = 0;
    for (const id of order.length ? order : [...items.keys()]) {
      const it = items.get(id); if (!it) continue;
      const ans: any = { ...(byItem.get(id) || { item: id }) };
      if (typeof ans.marks === 'number' && ans.auto === false) { score += ans.marks; out.push(ans); continue; }   // a teacher already marked it
      const g = grade(it.body, it.marks, ans, it.partial);
      if ('pending' in g) { delete ans.marks; ans.auto = undefined; pending++; }
      else { ans.marks = g.marks; ans.auto = true; score += g.marks; }
      out.push(ans);
    }
    return { answers: out, score: Math.round(score * 100) / 100, pending };
  }

  /** What a student sees after handing in. Answers and right answers only if the teacher allows it. */
  async myResult(code: string, user: any, attemptId: string) {
    const a = await this.seeAttempt(code, user, attemptId);
    const Paper = await this.m(code, 'TestPaper');
    const paper: any = await Paper.findById(a.paper).lean();
    const fresh: any = a.status === 'in_progress' ? a : await (await this.m(code, 'TestAttempt')).findById(a._id).lean();
    const visible = paper.released || (paper.settings?.showResult === 'on_submit' && !fresh.pending);
    const base = { attemptId: String(fresh._id), title: paper.title, submittedAt: fresh.submittedAt, autoSubmitted: fresh.autoSubmitted, status: fresh.status };
    if (!visible) return { ...base, waiting: true, message: fresh.pending ? 'Your teacher will mark the written answers. Your marks will show here.' : 'Your marks will show here when your teacher releases them.' };
    const showAnswers = !!paper.settings?.showAnswers;
    const items = new Map<string, any>();
    (paper.parts || []).forEach((p: any) => (p.items || []).forEach((i: any) => items.set(String(i._id), i)));
    const rows = (fresh.answers || []).map((x: any) => {
      const it = items.get(x.item); if (!it) return null;
      const row: any = { item: x.item, text: it.body.text, type: it.body.type, marks: x.marks ?? null, outOf: it.marks, feedback: x.feedback || null, yours: { choice: x.choice, bool: x.bool, text: x.text } };
      if (it.body.type === 'mcq') row.options = (it.body.options || []).map((o: any) => ({ id: o.id, text: o.text, ...(showAnswers ? { correct: !!o.correct } : {}) }));
      if (showAnswers) { if (it.body.type === 'true_false') row.answerBool = it.body.answerBool; if (it.body.type === 'fill_blank') row.accepted = it.body.accepted; }
      return row;
    }).filter(Boolean);
    return { ...base, score: fresh.score, maxScore: fresh.maxScore, pending: fresh.pending, items: rows };
  }

  // ───────────────────────── teachers ─────────────────────────

  /** Everyone in the class(es) the paper is for, with how far they got. */
  async attemptsFor(code: string, user: any, paperId: string) {
    const Paper = await this.m(code, 'TestPaper');
    const paper: any = oid(paperId) ? await Paper.findById(paperId).lean() : null;
    if (!paper) throw new NotFoundException('Paper not found');
    assertPaperAccess(user, paper, 'view');
    const [Student, Attempt] = await Promise.all([this.m(code, 'Student'), this.m(code, 'TestAttempt')]);
    // submit anything whose time ran out
    const expired: any[] = await Attempt.find({ paper: paper._id, status: 'in_progress', deadline: { $lt: new Date(Date.now() - GRACE_MS) } }).select('_id').lean();
    for (const e of expired) await this.finish(code, String(e._id), true);
    const students: any[] = await Student.find({ currentClass: paper.class, ...(paper.sections?.length ? { currentSection: { $in: paper.sections } } : {}), status: { $nin: ['inactive', 'transferred', 'graduated', 'withdrawn'] } })
      .select('firstName lastName rollNumber admissionNumber currentSection').sort({ currentSection: 1, rollNumber: 1, firstName: 1 }).lean();
    const attempts: any[] = await Attempt.find({ paper: paper._id }).select('student number status score maxScore pending leaves submittedAt autoSubmitted startedAt').lean();
    const best = new Map<string, any>();
    for (const x of attempts) { const k = String(x.student); const cur = best.get(k); if (!cur || x.number > cur.number) best.set(k, x); }
    const rows = students.map(s => {
      const x = best.get(String(s._id));
      return {
        studentId: String(s._id), name: `${s.firstName || ''} ${s.lastName || ''}`.trim(), roll: s.rollNumber || s.admissionNumber || '', section: s.currentSection || '',
        attemptId: x ? String(x._id) : null, status: x?.status || 'not_started', score: x?.score ?? null, maxScore: x?.maxScore ?? totalMarks(paper),
        pending: x?.pending || 0, leaves: x?.leaves || 0, submittedAt: x?.submittedAt || null, autoSubmitted: !!x?.autoSubmitted, attempts: attempts.filter(a => String(a.student) === String(s._id)).length,
      };
    });
    const done = rows.filter(r => r.status === 'marked' || r.status === 'submitted');
    const scored = rows.filter(r => r.status === 'marked');
    return {
      paper: { _id: String(paper._id), title: paper.title, maxMarks: totalMarks(paper), released: !!paper.released, mode: paper.mode, exam: paper.exam ? String(paper.exam) : null, sentToResultsAt: paper.sentToResultsAt || null, status: this.papers.liveStatus(paper) },
      summary: {
        students: rows.length, handedIn: done.length, inProgress: rows.filter(r => r.status === 'in_progress').length, waitingForMarking: rows.filter(r => r.pending > 0).length,
        average: scored.length ? Math.round((scored.reduce((t, r) => t + (r.score || 0), 0) / scored.length) * 10) / 10 : null,
      },
      rows,
    };
  }

  /** One student's answers with the right answers, for marking. */
  async attemptForMarking(code: string, user: any, attemptId: string) {
    const [Attempt, Paper, Student] = await Promise.all([this.m(code, 'TestAttempt'), this.m(code, 'TestPaper'), this.m(code, 'Student')]);
    const a: any = oid(attemptId) ? await Attempt.findById(attemptId).lean() : null;
    if (!a) throw new NotFoundException('Attempt not found');
    const paper: any = await Paper.findById(a.paper).lean();
    assertPaperAccess(user, paper, 'view');
    if (a.status === 'in_progress' && a.deadline && Date.now() > +new Date(a.deadline) + GRACE_MS) { await this.finish(code, attemptId, true); return this.attemptForMarking(code, user, attemptId); }
    const s: any = await Student.findById(a.student).select('firstName lastName rollNumber currentSection').lean();
    const answers = new Map((a.answers || []).map((x: any) => [x.item, x]));
    const parts = (paper.parts || []).map((p: any) => ({
      title: p.title,
      items: (p.items || []).map((it: any) => ({ _id: String(it._id), marks: it.marks, partial: it.partial, body: it.body, answer: answers.get(String(it._id)) || null })),
    }));
    return {
      attemptId: String(a._id), status: a.status, score: a.score, maxScore: a.maxScore, pending: a.pending, leaves: a.leaves, events: a.events,
      startedAt: a.startedAt, submittedAt: a.submittedAt, autoSubmitted: a.autoSubmitted,
      student: { _id: String(a.student), name: `${s?.firstName || ''} ${s?.lastName || ''}`.trim(), roll: s?.rollNumber || '', section: s?.currentSection || '' },
      paper: { _id: String(paper._id), title: paper.title }, parts,
    };
  }

  /** The teacher's marks for one or more answers of an attempt. */
  async mark(code: string, user: any, attemptId: string, dto: any) {
    const [Attempt, Paper] = await Promise.all([this.m(code, 'TestAttempt'), this.m(code, 'TestPaper')]);
    const a: any = oid(attemptId) ? await Attempt.findById(attemptId).lean() : null;
    if (!a) throw new NotFoundException('Attempt not found');
    const paper: any = await Paper.findById(a.paper).lean();
    assertPaperAccess(user, paper, 'edit');
    if (a.status === 'in_progress') throw new BadRequestException('The student has not handed this test in yet.');
    const items = new Map<string, any>();
    (paper.parts || []).forEach((p: any) => (p.items || []).forEach((i: any) => items.set(String(i._id), i)));
    const answers = new Map((a.answers || []).map((x: any) => [x.item, { ...x }]));
    for (const x of (Array.isArray(dto?.marks) ? dto.marks : []).slice(0, 400)) {
      const it = items.get(String(x?.item)); if (!it) continue;
      const v = Number(x.marks);
      if (!Number.isFinite(v) || v < 0 || v > it.marks) throw new BadRequestException(`Marks for a question must be between 0 and ${it.marks}.`);
      const cur: any = answers.get(String(x.item)) || { item: String(x.item) };
      cur.marks = Math.round(v * 100) / 100; cur.auto = false;
      if (x.feedback !== undefined) cur.feedback = String(x.feedback || '').slice(0, 1000) || undefined;
      answers.set(String(x.item), cur);
    }
    const ordered = (a.order?.length ? a.order : [...items.keys()]).map((id: string) => answers.get(id) || { item: id });
    const marked = this.markAll(paper, ordered, a.order || []);
    await Attempt.updateOne({ _id: a._id }, { $set: { answers: marked.answers, score: marked.score, pending: marked.pending, status: marked.pending ? 'submitted' : 'marked', markedBy: oid(uid(user)) } });
    return this.attemptForMarking(code, user, attemptId);
  }

  /** Let students see their marks (or hide them again). */
  async release(code: string, user: any, paperId: string, on: boolean) {
    const Paper = await this.m(code, 'TestPaper');
    const paper: any = oid(paperId) ? await Paper.findById(paperId).lean() : null;
    if (!paper) throw new NotFoundException('Paper not found');
    assertPaperAccess(user, paper, 'edit');
    if (on) {
      const Attempt = await this.m(code, 'TestAttempt');
      const waiting = await Attempt.countDocuments({ paper: paper._id, pending: { $gt: 0 } });
      if (waiting) throw new BadRequestException(`${waiting} ${waiting === 1 ? 'student has' : 'students have'} written answers still to mark.`);
    }
    await Paper.updateOne({ _id: paper._id }, { $set: { released: on } });
    return { released: on };
  }

  /**
   * Copy the marks of an exam-linked online paper into the exam results (the normal marks of that subject),
   * so report cards, progress and publishing work as usual.
   */
  async sendToResults(code: string, user: any, paperId: string, schoolId: string) {
    const [Paper, Attempt, Student] = await Promise.all([this.m(code, 'TestPaper'), this.m(code, 'TestAttempt'), this.m(code, 'Student')]);
    const paper: any = oid(paperId) ? await Paper.findById(paperId).lean() : null;
    if (!paper) throw new NotFoundException('Paper not found');
    assertPaperAccess(user, paper, 'edit');
    if (!paper.exam) throw new BadRequestException('This paper is not part of an exam. Its marks stay with the test.');
    if (!isLeader(user) && !(user?.permissions || []).includes('result:create')) throw new ForbiddenException('You cannot enter exam marks.');
    const attempts: any[] = await Attempt.find({ paper: paper._id }).sort({ number: -1 }).lean();
    if (attempts.some(x => x.pending > 0)) throw new BadRequestException('Some written answers still need marking.');
    const latest = new Map<string, any>();
    for (const x of attempts) if (x.status !== 'in_progress' && !latest.has(String(x.student))) latest.set(String(x.student), x);
    if (!latest.size) throw new BadRequestException('No student has submitted this test yet.');
    const total = totalMarks(paper); const outOf = paper.maxMarks || total;
    const studs: any[] = await Student.find({ _id: { $in: [...latest.keys()].map(i => new Types.ObjectId(i)) } }).select('currentSection').lean();
    const bySection = new Map<string, any[]>();
    for (const s of studs) {
      const x = latest.get(String(s._id));
      const marks = total ? Math.round(((x.score || 0) / total) * outOf * 100) / 100 : 0;
      const k = s.currentSection || 'all';
      bySection.set(k, [...(bySection.get(k) || []), { studentId: String(s._id), subjects: [{ subjectId: String(paper.subject), obtainedMarks: marks }] }]);
    }
    let count = 0;
    for (const [section, marks] of bySection) {
      await this.results.bulkEnterMarks(String(paper.exam), String(paper.class), section, String(paper.academicYear || ''), marks as any, schoolId, uid(user), { schoolCode: code, isTenantUser: true } as any);
      count += marks.length;
    }
    await Paper.updateOne({ _id: paper._id }, { $set: { sentToResultsAt: new Date() } });
    return { sent: count, message: `Marks of ${count} ${count === 1 ? 'student were' : 'students were'} put into the exam results. Publish them from the marks page when ready.` };
  }
}
