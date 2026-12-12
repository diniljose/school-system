import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { JwtService } from '@nestjs/jwt';
import { Model, Types } from 'mongoose';
import * as bcrypt from 'bcrypt';
import { PlatformService } from '../platform/platform.service';
import { TuitionCourseDto, TuitionEnrollDto, TuitionProfileDto, TuitionRegisterDto, TuitionReviewDto, TuitionSearchDto } from './tuition.dto';

export interface TuitionUser { sub: string; role: 'tutor' | 'learner'; email: string; name: string }

const oid = (v: any) => (Types.ObjectId.isValid(String(v)) ? new Types.ObjectId(String(v)) : null);
const rx = (s: string) => new RegExp(s.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
const clean = (list?: string[], max = 40) => [...new Set((list || []).map(x => String(x).trim().slice(0, max)).filter(Boolean))];
const round1 = (n: number) => Math.round(n * 10) / 10;

/** Public bits of a tutor that anyone may see. */
const TUTOR_PUBLIC = 'name headline bio subjects levels mode city languages experienceYears hourlyRate ratingAvg ratingCount studentsCount createdAt';

/**
 * Tuition marketplace: tutors list courses, students and parents enrol,
 * and only people who really took a course can rate it.
 */
@Injectable()
export class TuitionService {
  constructor(
    @InjectModel('TuitionAccount') private accounts: Model<any>,
    @InjectModel('TuitionCourse') private courses: Model<any>,
    @InjectModel('TuitionEnrollment') private enrollments: Model<any>,
    @InjectModel('TuitionReview') private reviews: Model<any>,
    private readonly jwt: JwtService,
    private readonly platform: PlatformService,
  ) {}

  private async settings() { return (await this.platform.getSettings()).tuition; }
  private async ensureOpen() {
    const s = await this.platform.getSettings();
    if (!s.tuition.enabled || s.products.find(p => p.key === 'tuition')?.enabled === false) throw new NotFoundException('The tuition marketplace is not open right now.');
    return s;
  }

  // ───────────── accounts ─────────────

  private token(a: any) {
    return this.jwt.sign({ sub: String(a._id), role: a.role, email: a.email, name: a.name, aud: 'tuition' });
  }

  private me(a: any) {
    const o = a.toObject ? a.toObject() : { ...a };
    delete o.passwordHash; delete o.__v;
    return o;
  }

  async register(dto: TuitionRegisterDto) {
    const s = await this.ensureOpen();
    const email = dto.email.trim().toLowerCase();
    if (await this.accounts.exists({ email })) throw new ConflictException('An account with this email already exists. Please sign in.');
    const base: any = { email, name: dto.name.trim(), phone: dto.phone?.trim(), city: dto.city?.trim(), role: dto.role, passwordHash: await bcrypt.hash(dto.password, 10) };
    if (dto.role === 'tutor') {
      if (!clean(dto.subjects).length) throw new BadRequestException('Add at least one subject you teach.');
      Object.assign(base, {
        status: s.tuition.requireTutorApproval ? 'pending' : 'approved',
        headline: dto.headline?.trim(), bio: dto.bio?.trim(), subjects: clean(dto.subjects), levels: clean(dto.levels),
        mode: dto.mode || 'online', languages: clean(dto.languages), experienceYears: dto.experienceYears ?? 0, hourlyRate: dto.hourlyRate ?? 0,
      });
    } else {
      Object.assign(base, { status: 'active', learnerType: dto.learnerType || 'student', childName: dto.childName?.trim(), grade: dto.grade?.trim() });
    }
    const a = await this.accounts.create(base);
    return { token: this.token(a), account: this.me(a) };
  }

  async login(email: string, password: string) {
    const a: any = await this.accounts.findOne({ email: String(email).trim().toLowerCase() }).select('+passwordHash');
    if (!a || !(await bcrypt.compare(password, a.passwordHash))) throw new UnauthorizedException('Wrong email or password');
    if (a.status === 'suspended') throw new ForbiddenException('This account is suspended. Please contact support.');
    a.lastLoginAt = new Date();
    await a.save();
    return { token: this.token(a), account: this.me(a) };
  }

  /** Reads a tuition token (used by the guard). */
  verify(token: string): TuitionUser {
    const p: any = this.jwt.verify(token);
    if (p?.aud !== 'tuition' || !p.sub) throw new UnauthorizedException('Not a tuition account');
    return p;
  }

  async getMe(u: TuitionUser) {
    const a: any = await this.accounts.findById(u.sub).lean();
    if (!a) throw new UnauthorizedException('Account not found');
    const stats = u.role === 'tutor'
      ? {
        courses: await this.courses.countDocuments({ tutor: a._id }),
        requests: await this.enrollments.countDocuments({ tutor: a._id, status: 'requested' }),
        students: await this.enrollments.countDocuments({ tutor: a._id, status: 'active' }),
      }
      : {
        active: await this.enrollments.countDocuments({ learner: a._id, status: 'active' }),
        requested: await this.enrollments.countDocuments({ learner: a._id, status: 'requested' }),
      };
    return { ...this.me(a), stats };
  }

  async updateMe(u: TuitionUser, dto: TuitionProfileDto) {
    const set: any = {};
    for (const [k, v] of Object.entries(dto)) if (v !== undefined) set[k] = Array.isArray(v) ? clean(v as string[]) : typeof v === 'string' ? v.trim() : v;
    const tutorOnly = ['headline', 'bio', 'subjects', 'levels', 'mode', 'languages', 'experienceYears', 'hourlyRate'];
    const learnerOnly = ['learnerType', 'childName', 'grade'];
    for (const k of u.role === 'tutor' ? learnerOnly : tutorOnly) delete set[k];
    if (u.role === 'tutor' && set.subjects && !set.subjects.length) throw new BadRequestException('Keep at least one subject.');
    const a = await this.accounts.findByIdAndUpdate(u.sub, { $set: set }, { new: true }).lean();
    if (set.name) await this.enrollments.updateMany({ learner: oid(u.sub) }, { learnerName: set.name });
    return this.me(a);
  }

  // ───────────── public browsing ─────────────

  private async approvedTutorIds(): Promise<Types.ObjectId[]> {
    return (await this.accounts.find({ role: 'tutor', status: 'approved' }).select('_id').lean()).map((t: any) => t._id);
  }

  private visible = async () => ({ status: 'published', hiddenByAdmin: { $ne: true }, tutor: { $in: await this.approvedTutorIds() } });

  async search(q: TuitionSearchDto) {
    await this.ensureOpen();
    const f: any = await this.visible();
    if (q.q?.trim()) f.$or = [{ title: rx(q.q) }, { subject: rx(q.q) }, { tags: rx(q.q) }, { level: rx(q.q) }];
    if (q.subject) f.subject = rx(q.subject);
    if (q.level) f.level = rx(q.level);
    if (q.mode) f.mode = q.mode === 'both' ? 'both' : { $in: [q.mode, 'both'] };
    if (q.city?.trim()) f.city = rx(q.city);
    if (q.maxPrice !== undefined) f.price = { $lte: q.maxPrice };
    if (q.minRating) f.ratingAvg = { $gte: q.minRating };
    const sorts: Record<string, any> = {
      best: { ratingAvg: -1, ratingCount: -1, enrolledCount: -1 }, rating: { ratingAvg: -1, ratingCount: -1 },
      newest: { createdAt: -1 }, price_asc: { price: 1 }, price_desc: { price: -1 }, popular: { enrolledCount: -1, ratingCount: -1 },
    };
    const page = q.page || 1, limit = q.limit || 12;
    const [rows, total, subjects] = await Promise.all([
      this.courses.find(f).sort(sorts[q.sort || 'best']).skip((page - 1) * limit).limit(limit).populate('tutor', 'name headline ratingAvg ratingCount city').lean(),
      this.courses.countDocuments(f),
      this.courses.aggregate([{ $match: await this.visible() }, { $group: { _id: '$subject', n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 20 }]),
    ]);
    return { data: rows, total, page, totalPages: Math.ceil(total / limit), subjects: subjects.map((s: any) => ({ subject: s._id, count: s.n })) };
  }

  async course(id: string, viewer?: TuitionUser | null) {
    await this.ensureOpen();
    const _id = oid(id);
    if (!_id) throw new NotFoundException('Course not found');
    const c: any = await this.courses.findById(_id).populate('tutor', TUTOR_PUBLIC + ' status').lean();
    const own = viewer?.role === 'tutor' && c && String(c.tutor?._id) === viewer.sub;
    if (!c || (!own && (c.status !== 'published' || c.hiddenByAdmin || c.tutor?.status !== 'approved'))) throw new NotFoundException('Course not found');
    const [reviews, breakdown] = await Promise.all([
      this.reviews.find({ course: _id, hidden: { $ne: true } }).sort({ createdAt: -1 }).limit(30).select('learnerName rating comment tutorReply createdAt').lean(),
      this.reviews.aggregate([{ $match: { course: _id, hidden: { $ne: true } } }, { $group: { _id: '$rating', n: { $sum: 1 } } }]),
    ]);
    let mine: any = null;
    if (viewer?.role === 'learner') {
      const lid = oid(viewer.sub);
      mine = {
        enrollment: await this.enrollments.findOne({ course: _id, learner: lid }).sort({ createdAt: -1 }).lean(),
        review: await this.reviews.findOne({ course: _id, learner: lid }).lean(),
      };
    }
    const seatsLeft = c.seats ? Math.max(0, c.seats - c.enrolledCount) : null;
    delete c.tutor?.status;
    return { ...c, seatsLeft, reviews, breakdown: Object.fromEntries([1, 2, 3, 4, 5].map(r => [r, breakdown.find((b: any) => b._id === r)?.n || 0])), mine, own };
  }

  async tutors(q: { q?: string; subject?: string; sort?: string; page?: number; limit?: number }) {
    await this.ensureOpen();
    const f: any = { role: 'tutor', status: 'approved' };
    if (q.q?.trim()) f.$or = [{ name: rx(q.q) }, { headline: rx(q.q) }, { subjects: rx(q.q) }];
    if (q.subject) f.subjects = rx(q.subject);
    const page = Math.max(1, Number(q.page) || 1), limit = Math.min(50, Math.max(1, Number(q.limit) || 12));
    const sort: any = q.sort === 'newest' ? { createdAt: -1 } : q.sort === 'students' ? { studentsCount: -1 } : { ratingAvg: -1, ratingCount: -1 };
    const [rows, total] = await Promise.all([this.accounts.find(f).select(TUTOR_PUBLIC).sort(sort).skip((page - 1) * limit).limit(limit).lean(), this.accounts.countDocuments(f)]);
    const counts = await this.courses.aggregate([{ $match: { tutor: { $in: rows.map((r: any) => r._id) }, status: 'published', hiddenByAdmin: { $ne: true } } }, { $group: { _id: '$tutor', n: { $sum: 1 } } }]);
    const cm = new Map(counts.map((c: any) => [String(c._id), c.n]));
    return { data: rows.map((r: any) => ({ ...r, courses: cm.get(String(r._id)) || 0 })), total, page, totalPages: Math.ceil(total / limit) };
  }

  async tutor(id: string) {
    await this.ensureOpen();
    const _id = oid(id);
    const t: any = _id ? await this.accounts.findOne({ _id, role: 'tutor', status: 'approved' }).select(TUTOR_PUBLIC).lean() : null;
    if (!t) throw new NotFoundException('Tutor not found');
    const [courses, reviews] = await Promise.all([
      this.courses.find({ tutor: _id, status: 'published', hiddenByAdmin: { $ne: true } }).sort({ ratingAvg: -1 }).lean(),
      this.reviews.find({ tutor: _id, hidden: { $ne: true } }).sort({ createdAt: -1 }).limit(20).populate('course', 'title').select('learnerName rating comment tutorReply createdAt course').lean(),
    ]);
    return { ...t, courses, reviews };
  }

  /** Numbers and highlights for the home page. */
  async highlights() {
    const s = await this.platform.getSettings();
    if (!s.tuition.enabled) return { enabled: false };
    const vis = await this.visible();
    const [tutors, courses, learners, reviews, top, topTutors, subjects] = await Promise.all([
      this.accounts.countDocuments({ role: 'tutor', status: 'approved' }),
      this.courses.countDocuments(vis),
      this.accounts.countDocuments({ role: 'learner', status: 'active' }),
      this.reviews.countDocuments({ hidden: { $ne: true } }),
      this.courses.find(vis).sort({ ratingAvg: -1, ratingCount: -1, enrolledCount: -1, createdAt: -1 }).limit(6).populate('tutor', 'name ratingAvg').lean(),
      this.accounts.find({ role: 'tutor', status: 'approved' }).select(TUTOR_PUBLIC).sort({ ratingAvg: -1, ratingCount: -1, studentsCount: -1 }).limit(4).lean(),
      this.courses.aggregate([{ $match: vis }, { $group: { _id: '$subject', n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 8 }]),
    ]);
    return { enabled: true, counts: { tutors, courses, learners, reviews }, courses: top, tutors: topTutors, subjects: subjects.map((x: any) => ({ subject: x._id, count: x.n })) };
  }

  // ───────────── tutor: courses ─────────────

  private async tutorAccount(u: TuitionUser) {
    if (u.role !== 'tutor') throw new ForbiddenException('Only tutors can do this.');
    const t: any = await this.accounts.findById(u.sub).lean();
    if (!t) throw new UnauthorizedException('Account not found');
    if (t.status === 'suspended' || t.status === 'rejected') throw new ForbiddenException('Your tutor account is not active.');
    return t;
  }

  async myCourses(u: TuitionUser) {
    const t = await this.tutorAccount(u);
    const rows = await this.courses.find({ tutor: t._id }).sort({ createdAt: -1 }).lean();
    const pend = await this.enrollments.aggregate([{ $match: { tutor: t._id, status: 'requested' } }, { $group: { _id: '$course', n: { $sum: 1 } } }]);
    const pm = new Map(pend.map((p: any) => [String(p._id), p.n]));
    return rows.map((r: any) => ({ ...r, requests: pm.get(String(r._id)) || 0 }));
  }

  private courseData(dto: TuitionCourseDto) {
    const d: any = {};
    for (const [k, v] of Object.entries(dto)) if (v !== undefined) d[k] = Array.isArray(v) ? clean(v as string[], 120) : typeof v === 'string' ? v.trim() : v;
    if (d.startDate) d.startDate = new Date(d.startDate);
    return d;
  }

  async createCourse(u: TuitionUser, dto: TuitionCourseDto) {
    const t = await this.tutorAccount(u);
    const d = this.courseData(dto);
    if (!d.title || !d.subject) throw new BadRequestException('A course needs a title and a subject.');
    if (d.status === 'published' && t.status !== 'approved') throw new BadRequestException('You can publish once your tutor profile is approved. Saved as draft for now.');
    const currency = (await this.settings()).currency;
    return (await this.courses.create({ ...d, tutor: t._id, currency, status: d.status || 'draft' })).toObject();
  }

  async updateCourse(u: TuitionUser, id: string, dto: TuitionCourseDto) {
    const t = await this.tutorAccount(u);
    const c: any = oid(id) ? await this.courses.findOne({ _id: oid(id), tutor: t._id }) : null;
    if (!c) throw new NotFoundException('Course not found');
    const d = this.courseData(dto);
    if (d.status === 'published' && t.status !== 'approved') throw new BadRequestException('You can publish once your tutor profile is approved.');
    if (d.seats && d.seats < c.enrolledCount) throw new BadRequestException(`${c.enrolledCount} students are already enrolled. Seats can't be fewer than that.`);
    Object.assign(c, d);
    await c.save();
    return c.toObject();
  }

  async deleteCourse(u: TuitionUser, id: string) {
    const t = await this.tutorAccount(u);
    const c: any = oid(id) ? await this.courses.findOne({ _id: oid(id), tutor: t._id }) : null;
    if (!c) throw new NotFoundException('Course not found');
    const busy = await this.enrollments.countDocuments({ course: c._id, status: { $in: ['active', 'requested', 'completed'] } });
    if (busy) {
      c.status = 'draft'; await c.save();
      return { unpublished: true, message: 'This course has students, so it was unpublished (hidden) instead of deleted.' };
    }
    await c.deleteOne();
    return { deleted: true };
  }

  // ───────────── enrolments ─────────────

  async enroll(u: TuitionUser, courseId: string, dto: TuitionEnrollDto) {
    if (u.role !== 'learner') throw new ForbiddenException('Sign in as a student or parent to enrol.');
    const learner: any = await this.accounts.findById(u.sub).lean();
    if (!learner || learner.status !== 'active') throw new ForbiddenException('Your account is not active.');
    const c: any = await this.courses.findById(oid(courseId) || undefined).populate('tutor', 'status').lean();
    if (!c || c.status !== 'published' || c.hiddenByAdmin || c.tutor?.status !== 'approved') throw new NotFoundException('Course not found');
    const existing: any = await this.enrollments.findOne({ course: c._id, learner: learner._id, status: { $in: ['requested', 'active'] } }).lean();
    if (existing) throw new ConflictException(existing.status === 'active' ? 'You are already enrolled in this course.' : 'Your request is already waiting for the tutor.');
    if (c.seats && c.enrolledCount >= c.seats) throw new BadRequestException('Sorry, this course is full.');
    const e = await this.enrollments.create({
      course: c._id, tutor: c.tutor._id, learner: learner._id, learnerName: learner.name,
      childName: dto.childName?.trim() || (learner.learnerType === 'parent' ? learner.childName : undefined),
      message: dto.message?.trim(), status: 'requested',
    });
    return e.toObject();
  }

  async learnerEnrollments(u: TuitionUser) {
    if (u.role !== 'learner') throw new ForbiddenException('Only students and parents have enrolments.');
    const rows = await this.enrollments.find({ learner: oid(u.sub) }).sort({ createdAt: -1 })
      .populate({ path: 'course', select: 'title subject level price priceUnit currency schedule mode ratingAvg ratingCount tutor', populate: { path: 'tutor', select: 'name' } }).lean();
    const reviewed = new Set((await this.reviews.find({ learner: oid(u.sub) }).select('course').lean()).map((r: any) => String(r.course)));
    return rows.map((r: any) => ({ ...r, reviewed: reviewed.has(String(r.course?._id)), canReview: ['active', 'completed'].includes(r.status) }));
  }

  async cancelEnrollment(u: TuitionUser, id: string) {
    const e: any = oid(id) ? await this.enrollments.findOne({ _id: oid(id), learner: oid(u.sub) }) : null;
    if (!e) throw new NotFoundException('Enrolment not found');
    if (!['requested', 'active'].includes(e.status)) throw new BadRequestException('This enrolment is already closed.');
    const wasActive = e.status === 'active';
    e.status = 'cancelled'; e.decidedAt = new Date();
    await e.save();
    if (wasActive) await this.recount(e.course, e.tutor);
    return e.toObject();
  }

  async tutorEnrollments(u: TuitionUser, status?: string) {
    const t = await this.tutorAccount(u);
    const f: any = { tutor: t._id };
    if (status) f.status = status;
    return this.enrollments.find(f).sort({ status: 1, createdAt: -1 }).limit(300)
      .populate('course', 'title subject').populate('learner', 'name email phone learnerType childName grade city').lean();
  }

  async decide(u: TuitionUser, id: string, action: 'accept' | 'decline' | 'complete' | 'remove', note?: string) {
    const t = await this.tutorAccount(u);
    const e: any = oid(id) ? await this.enrollments.findOne({ _id: oid(id), tutor: t._id }) : null;
    if (!e) throw new NotFoundException('Enrolment not found');
    const allowed: Record<string, string[]> = { accept: ['requested'], decline: ['requested'], complete: ['active'], remove: ['active'] };
    if (!allowed[action].includes(e.status)) throw new BadRequestException(`Can't ${action} an enrolment that is ${e.status}.`);
    if (action === 'accept') {
      const c: any = await this.courses.findById(e.course).lean();
      if (c?.seats && c.enrolledCount >= c.seats) throw new BadRequestException('The course is full. Increase seats first.');
    }
    e.status = { accept: 'active', decline: 'declined', complete: 'completed', remove: 'cancelled' }[action];
    e.decidedAt = new Date();
    if (note) e.note = String(note).slice(0, 500);
    await e.save();
    await this.recount(e.course, e.tutor);
    return e.toObject();
  }

  private async recount(courseId: any, tutorId: any) {
    const enrolled = await this.enrollments.countDocuments({ course: courseId, status: 'active' });
    await this.courses.updateOne({ _id: courseId }, { enrolledCount: enrolled });
    const students = (await this.enrollments.distinct('learner', { tutor: tutorId, status: { $in: ['active', 'completed'] } })).length;
    await this.accounts.updateOne({ _id: tutorId }, { studentsCount: students });
  }

  // ───────────── reviews ─────────────

  async review(u: TuitionUser, courseId: string, dto: TuitionReviewDto) {
    if (u.role !== 'learner') throw new ForbiddenException('Only students and parents can rate courses.');
    const cid = oid(courseId);
    const c: any = cid ? await this.courses.findById(cid).lean() : null;
    if (!c) throw new NotFoundException('Course not found');
    const took = await this.enrollments.exists({ course: cid, learner: oid(u.sub), status: { $in: ['active', 'completed'] } });
    if (!took) throw new ForbiddenException('Only students who joined this course can rate it.');
    const learner: any = await this.accounts.findById(u.sub).select('name').lean();
    const r = await this.reviews.findOneAndUpdate(
      { course: cid, learner: oid(u.sub) },
      { $set: { rating: dto.rating, comment: dto.comment?.trim() || '', learnerName: learner?.name, tutor: c.tutor }, $setOnInsert: { hidden: false } },
      { upsert: true, new: true },
    ).lean();
    await this.rerate(cid!, c.tutor);
    return r;
  }

  async reply(u: TuitionUser, reviewId: string, text: string) {
    const t = await this.tutorAccount(u);
    const r = await this.reviews.findOneAndUpdate({ _id: oid(reviewId) || undefined, tutor: t._id }, { tutorReply: String(text || '').trim().slice(0, 1000) }, { new: true }).lean();
    if (!r) throw new NotFoundException('Review not found');
    return r;
  }

  async tutorReviews(u: TuitionUser) {
    const t = await this.tutorAccount(u);
    return this.reviews.find({ tutor: t._id }).sort({ createdAt: -1 }).limit(200).populate('course', 'title').lean();
  }

  private async rerate(courseId: Types.ObjectId, tutorId: any) {
    const agg = async (match: any) => (await this.reviews.aggregate([{ $match: { ...match, hidden: { $ne: true } } }, { $group: { _id: null, avg: { $avg: '$rating' }, n: { $sum: 1 } } }]))[0];
    const c = await agg({ course: courseId });
    await this.courses.updateOne({ _id: courseId }, { ratingAvg: c ? round1(c.avg) : 0, ratingCount: c?.n || 0 });
    const t = await agg({ tutor: new Types.ObjectId(String(tutorId)) });
    await this.accounts.updateOne({ _id: tutorId }, { ratingAvg: t ? round1(t.avg) : 0, ratingCount: t?.n || 0 });
  }

  // ───────────── platform admin ─────────────

  async adminStats() {
    const [byStatus, courses, hidden, learners, enrol, reviews, hiddenReviews] = await Promise.all([
      this.accounts.aggregate([{ $match: { role: 'tutor' } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
      this.courses.countDocuments({ status: 'published' }),
      this.courses.countDocuments({ hiddenByAdmin: true }),
      this.accounts.countDocuments({ role: 'learner' }),
      this.enrollments.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
      this.reviews.countDocuments({}),
      this.reviews.countDocuments({ hidden: true }),
    ]);
    return {
      tutors: Object.fromEntries(byStatus.map((b: any) => [b._id, b.n])),
      courses: { published: courses, hidden }, learners,
      enrollments: Object.fromEntries(enrol.map((b: any) => [b._id, b.n])),
      reviews: { total: reviews, hidden: hiddenReviews },
    };
  }

  async adminTutors(q: { status?: string; q?: string; page?: number }) {
    const f: any = { role: 'tutor' };
    if (q.status) f.status = q.status;
    if (q.q?.trim()) f.$or = [{ name: rx(q.q) }, { email: rx(q.q) }, { subjects: rx(q.q) }];
    const page = Math.max(1, Number(q.page) || 1), limit = 25;
    const [data, total] = await Promise.all([this.accounts.find(f).sort({ status: 1, createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(), this.accounts.countDocuments(f)]);
    return { data, total, page, totalPages: Math.ceil(total / limit) };
  }

  async adminTutorAction(id: string, action: 'approve' | 'reject' | 'suspend' | 'reinstate', reason?: string) {
    const t: any = oid(id) ? await this.accounts.findOne({ _id: oid(id), role: 'tutor' }) : null;
    if (!t) throw new NotFoundException('Tutor not found');
    if (action === 'reject' && !String(reason || '').trim()) throw new BadRequestException('Please give a reason.');
    t.status = { approve: 'approved', reject: 'rejected', suspend: 'suspended', reinstate: 'approved' }[action];
    t.rejectionReason = action === 'reject' || action === 'suspend' ? String(reason || '').slice(0, 500) : undefined;
    await t.save();
    return this.me(t);
  }

  async adminCourses(q: { q?: string; hidden?: string; page?: number }) {
    const f: any = {};
    if (q.hidden === 'true') f.hiddenByAdmin = true;
    if (q.q?.trim()) f.$or = [{ title: rx(q.q) }, { subject: rx(q.q) }];
    const page = Math.max(1, Number(q.page) || 1), limit = 25;
    const [data, total] = await Promise.all([this.courses.find(f).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).populate('tutor', 'name email status').lean(), this.courses.countDocuments(f)]);
    return { data, total, page, totalPages: Math.ceil(total / limit) };
  }

  async adminHideCourse(id: string, hide: boolean, reason?: string) {
    const c = await this.courses.findByIdAndUpdate(oid(id) || undefined, { hiddenByAdmin: hide, hiddenReason: hide ? String(reason || '').slice(0, 300) : undefined }, { new: true }).lean();
    if (!c) throw new NotFoundException('Course not found');
    return c;
  }

  async adminReviews(q: { hidden?: string; maxRating?: number; page?: number }) {
    const f: any = {};
    if (q.hidden === 'true') f.hidden = true;
    if (q.maxRating) f.rating = { $lte: Number(q.maxRating) };
    const page = Math.max(1, Number(q.page) || 1), limit = 25;
    const [data, total] = await Promise.all([this.reviews.find(f).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).populate('course', 'title').populate('tutor', 'name').lean(), this.reviews.countDocuments(f)]);
    return { data, total, page, totalPages: Math.ceil(total / limit) };
  }

  async adminHideReview(id: string, hide: boolean, reason?: string) {
    const r: any = await this.reviews.findByIdAndUpdate(oid(id) || undefined, { hidden: hide, hiddenReason: hide ? String(reason || '').slice(0, 300) : undefined }, { new: true }).lean();
    if (!r) throw new NotFoundException('Review not found');
    await this.rerate(r.course, r.tutor);
    return r;
  }
}
