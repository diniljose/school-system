import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { DIFFICULTIES } from '../../database/schemas/assessment.schema';
import { cleanBody, isLeader, marksOf, oid, sameId, uid } from './tests-access';
import { problemWith } from './grading';
import { questionsFromNotes, searchWords } from './notes-to-questions';

/** The school's shared bank of reusable questions. */
@Injectable()
export class QuestionBankService {
  constructor(private readonly tenants: TenantDatabaseService) {}
  private m(code: string, name: string) { return this.tenants.getTenantModel<any>(code, name); }

  /** who can see a question: everyone for school questions, only the author for private ones */
  private visibleTo(user: any) {
    return { $or: [{ visibility: 'school' }, { createdBy: oid(uid(user)) }] };
  }

  async list(code: string, user: any, q: { subject?: string; grade?: string; search?: string; type?: string; mine?: string; difficulty?: string; topic?: string; exclude?: string; page?: string; limit?: string }) {
    const Bank = await this.m(code, 'BankQuestion');
    const filter: any = { archived: false, ...this.visibleTo(user) };
    if (oid(q.subject)) filter.subject = oid(q.subject);
    if (q.type) filter['body.type'] = String(q.type);
    if (q.difficulty && (DIFFICULTIES as readonly string[]).includes(q.difficulty)) filter.difficulty = q.difficulty;
    if (q.mine === 'true') filter.createdBy = oid(uid(user));
    if (q.topic !== undefined && q.topic !== '') filter.topic = q.topic === '__none' ? { $in: [null, ''] } : String(q.topic);
    const ex = String(q.exclude || '').split(',').map(oid).filter(Boolean);
    if (ex.length) filter._id = { $nin: ex };
    const g = Number(q.grade);
    if (q.grade !== undefined && q.grade !== '' && Number.isFinite(g)) filter.$and = [{ $or: [{ grades: g }, { grades: { $size: 0 } }] }];
    const words = searchWords(q.search);
    if (words.length) filter.words = { $all: words.slice(0, 6) };
    const limit = Math.min(Math.max(Number(q.limit) || 30, 1), 100);
    const page = Math.max(Number(q.page) || 1, 1);
    const [items, total] = await Promise.all([
      Bank.find(filter).sort({ updatedAt: -1 }).skip((page - 1) * limit).limit(limit).populate('subject', 'name').lean(),
      Bank.countDocuments(filter),
    ]);
    return { items: items.map((x: any) => this.out(x, user)), total, page, limit };
  }

  /** the topics saved for a subject, with how many questions each has (for browsing a big bank) */
  async topics(code: string, user: any, q: { subject?: string }) {
    const Bank = await this.m(code, 'BankQuestion');
    const subject = oid(q.subject);
    if (!subject) return { items: [], total: 0 };
    const rows: any[] = await Bank.aggregate([
      { $match: { archived: false, subject, $or: [{ visibility: 'school' }, { createdBy: oid(uid(user)) }] } },
      { $group: { _id: { $ifNull: ['$topic', ''] }, count: { $sum: 1 }, last: { $max: '$updatedAt' } } },
      { $sort: { count: -1, _id: 1 } }, { $limit: 200 },
    ]);
    return { items: rows.map(r => ({ topic: r._id || '', count: r.count })), total: rows.reduce((t, r) => t + r.count, 0) };
  }

  private out(x: any, user: any) {
    return { ...x, subjectName: x.subject?.name, subject: String(x.subject?._id || x.subject), mine: sameId(x.createdBy, uid(user)), canEdit: isLeader(user) || sameId(x.createdBy, uid(user)) };
  }

  async create(code: string, user: any, dto: any) {
    const Bank = await this.m(code, 'BankQuestion');
    const doc = await this.validate(code, dto);
    const created = await Bank.create({ ...doc, createdBy: oid(uid(user)), createdByName: dto.__byName || undefined });
    return this.out(created.toObject(), user);
  }

  async update(code: string, user: any, id: string, dto: any) {
    const Bank = await this.m(code, 'BankQuestion');
    const cur: any = oid(id) ? await Bank.findById(id).lean() : null;
    if (!cur || cur.archived) throw new NotFoundException('Question not found');
    if (!isLeader(user) && !sameId(cur.createdBy, uid(user))) throw new ForbiddenException('Only the teacher who wrote this question, or the principal, can change it.');
    const doc = await this.validate(code, { ...cur, ...dto, body: dto.body ?? cur.body });
    const saved = await Bank.findByIdAndUpdate(id, { $set: doc }, { new: true }).lean();
    return this.out(saved, user);
  }

  async archive(code: string, user: any, id: string) {
    const Bank = await this.m(code, 'BankQuestion');
    const cur: any = oid(id) ? await Bank.findById(id).lean() : null;
    if (!cur) throw new NotFoundException('Question not found');
    if (!isLeader(user) && !sameId(cur.createdBy, uid(user))) throw new ForbiddenException('Only the teacher who wrote this question, or the principal, can remove it.');
    await Bank.updateOne({ _id: cur._id }, { $set: { archived: true } });
    return { removed: true };
  }

  private async validate(code: string, dto: any) {
    const body = cleanBody(dto.body);
    const marks = marksOf(dto.marks, 1);
    const problem = problemWith(body, marks);
    if (problem) throw new BadRequestException(problem);
    const subject = oid(dto.subject);
    if (!subject) throw new BadRequestException('Choose the subject.');
    const Subject = await this.m(code, 'Subject');
    if (!(await Subject.exists({ _id: subject }))) throw new BadRequestException('Subject not found.');
    const grades = (Array.isArray(dto.grades) ? dto.grades : []).map(Number).filter((n: number) => Number.isFinite(n) && n >= -3 && n <= 14).slice(0, 15);
    const topic = String(dto.topic || '').trim().slice(0, 120) || undefined;
    const difficulty = (DIFFICULTIES as readonly string[]).includes(dto.difficulty) ? dto.difficulty : 'medium';
    const visibility = dto.visibility === 'private' ? 'private' : 'school';
    const words = searchWords(topic, body.text, ...(body.options || []).map((o: any) => o.text));
    return { body, marks, subject, grades, topic, difficulty, visibility, words };
  }

  /**
   * Questions to suggest while a teacher builds a paper: same subject, suits the class, close to what they typed,
   * and not already on the paper. Ranked by how many search words match, then by how often teachers used them.
   */
  async suggest(code: string, user: any, q: { subject?: string; grade?: string; search?: string; exclude?: string; limit?: string }) {
    const Bank = await this.m(code, 'BankQuestion');
    const subject = oid(q.subject);
    if (!subject) return { items: [] };
    const exclude = String(q.exclude || '').split(',').map(oid).filter(Boolean);
    const filter: any = { archived: false, subject, ...this.visibleTo(user) };
    if (exclude.length) filter._id = { $nin: exclude };
    const g = Number(q.grade);
    if (q.grade !== undefined && q.grade !== '' && Number.isFinite(g)) filter.$and = [{ $or: [{ grades: g }, { grades: { $size: 0 } }] }];
    const words = searchWords(q.search);
    if (words.length) filter.words = { $in: words };
    const limit = Math.min(Math.max(Number(q.limit) || 12, 1), 30);
    const rows: any[] = await Bank.find(filter).sort({ usedCount: -1, updatedAt: -1 }).limit(words.length ? 200 : limit).lean();
    const ranked = words.length
      ? rows.map(r => ({ r, hit: words.filter(w => (r.words || []).includes(w)).length })).sort((a, b) => b.hit - a.hit || (b.r.usedCount || 0) - (a.r.usedCount || 0)).map(x => x.r)
      : rows;
    return { items: ranked.slice(0, limit).map(x => this.out(x, user)) };
  }

  /** count a bank question as used once more (when it is put on a paper) */
  async markUsed(code: string, ids: string[]) {
    const list = ids.map(oid).filter(Boolean);
    if (!list.length) return;
    const Bank = await this.m(code, 'BankQuestion');
    await Bank.updateMany({ _id: { $in: list } }, { $inc: { usedCount: 1 }, $set: { lastUsedAt: new Date() } });
  }

  fromNotes(dto: { text?: string; max?: number; types?: string[] }) {
    const text = String(dto?.text || '');
    if (text.trim().length < 40) throw new BadRequestException('Paste a few sentences from the lesson (at least a short paragraph).');
    if (text.length > 20000) throw new BadRequestException('That is a lot of text. Paste up to about 3 pages at a time.');
    const types = (Array.isArray(dto.types) ? dto.types : []).filter((t: string) => ['fill_blank', 'mcq', 'true_false', 'short'].includes(t)) as any;
    const drafts = questionsFromNotes(text, { max: Number(dto.max) || 12, types });
    return { items: drafts, note: drafts.length ? 'Check each question before using it. You can change any word.' : 'No questions could be made from this text. Try full sentences with names, numbers or key terms.' };
  }
}
