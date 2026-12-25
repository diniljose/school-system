import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron } from '@nestjs/schedule';
import { Model, Types } from 'mongoose';
import { NotificationStatus, RecipientType } from '../../database/schemas/notification.schema';
import { School, SchoolDocument, SchoolStatus } from '../../database/schemas/school.schema';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { CreateNotificationDto } from './dto/create-notification.dto';
import { SendNotificationDto } from './dto/send-notification.dto';
import { QueryNotificationDto } from './dto/query-notification.dto';
import { AudienceDto } from './dto/audience.dto';
import { NotificationAudienceService } from './notification-audience.service';
import { runsScheduledJobs } from '../../common/utils/scheduled-jobs';

/** The logged-in user, as put on the request by the JWT guard. */
export interface Actor {
  sub?: string;
  id?: string;
  email?: string;
  role?: string;
  school?: string;
  schoolCode?: string;
  permissions?: string[];
}

const oid = (v: any): Types.ObjectId | null => (Types.ObjectId.isValid(String(v)) ? new Types.ObjectId(String(v)) : null);
const HEAVY = { recipients: 0, readBy: 0, delivery: 0, acknowledgements: 0 };

/**
 * School notifications (in-app):
 *  - send to anyone: whole school, groups, classes / sections, hand-picked people, smart lists
 *  - preview "who will get this" before sending
 *  - each person has an inbox with unread count; senders see who read it and can remind the rest
 *  - schedule for later (sent automatically every minute)
 * Everything lives in the school's own database.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);
  private cronBusy = false;

  constructor(
    private readonly tenantDb: TenantDatabaseService,
    private readonly audience: NotificationAudienceService,
    @InjectModel(School.name) private readonly schoolModel: Model<SchoolDocument>,
  ) {}

  private code(actor: Actor): string {
    if (!actor?.schoolCode) throw new BadRequestException('Notifications need a school. Please sign in to a school.');
    return actor.schoolCode;
  }
  private uid(actor: Actor): Types.ObjectId {
    const id = oid(actor?.sub || actor?.id);
    if (!id) throw new BadRequestException('Unknown user');
    return id;
  }
  private model(code: string) { return this.tenantDb.getTenantModel<any>(code, 'Notification'); }

  /** Old style "recipientType" → the new audience, so older screens/API calls keep working. */
  private toAudience(dto: CreateNotificationDto): AudienceDto {
    if (dto.audience) return dto.audience;
    switch (dto.recipientType) {
      case RecipientType.STUDENTS: return { groups: ['students'] };
      case RecipientType.TEACHERS: return { groups: ['teachers'] };
      case RecipientType.PARENTS: return { groups: ['parents'] };
      case RecipientType.STAFF: return { groups: ['staff'] };
      case RecipientType.CLASS:
      case RecipientType.SECTION:
        return { classes: (dto.targetClasses || []).map(c => ({ classId: c, sections: dto.targetSections || [] })), classGroups: ['students', 'parents'] };
      case RecipientType.INDIVIDUAL: return { people: { users: dto.recipients || [] } };
      default: return { everyone: true };
    }
  }

  private static hasTarget(a: AudienceDto): boolean {
    const p = a.people || {};
    return !!(a.everyone || a.groups?.length || a.classes?.length || a.smart
      || p.students?.length || p.parents?.length || p.teachers?.length || p.staff?.length || p.users?.length);
  }

  private async senderName(code: string, actor: Actor): Promise<string> {
    try {
      const User = await this.tenantDb.getTenantModel<any>(code, 'User');
      const u: any = await User.findById(this.uid(actor)).select('firstName lastName email').lean();
      return `${u?.firstName || ''} ${u?.lastName || ''}`.trim() || u?.email || actor.email || 'School';
    } catch { return actor.email || 'School'; }
  }

  // ───────────── who will get it ─────────────

  async preview(actor: Actor, a: AudienceDto) {
    const code = this.code(actor);
    await this.audience.assertAllowed(code, actor, a);
    const r = await this.audience.resolve(code, a);
    return { total: r.total, counts: r.counts, noLogin: r.noLogin, label: r.label };
  }

  scope(actor: Actor) { return this.audience.scope(this.code(actor), actor); }
  people(actor: Actor, q: any) { return this.audience.people(this.code(actor), actor, q); }

  // ───────────── create / send ─────────────

  async create(dto: CreateNotificationDto, actor: Actor) {
    const code = this.code(actor);
    const a = this.toAudience(dto);
    if (!NotificationsService.hasTarget(a)) throw new BadRequestException('Choose who should get this message.');
    await this.audience.assertAllowed(code, actor, a);
    const when = dto.scheduledFor ? new Date(dto.scheduledFor) : null;
    if (when && isNaN(when.getTime())) throw new BadRequestException('Invalid schedule time');
    if (when && when.getTime() < Date.now() - 60_000) throw new BadRequestException('The scheduled time is in the past');
    const Notification = await this.model(code);
    const { audience: _a, sendNow: _s, recipients: _r, targetClasses: _t, ...rest } = dto as any;
    const doc = await Notification.create({
      ...rest,
      title: dto.title.trim(),
      message: dto.message.trim(),
      type: dto.type || 'general',
      priority: dto.priority || 'medium',
      recipientType: dto.audience ? RecipientType.CUSTOM : dto.recipientType || RecipientType.ALL,
      audience: a,
      school: oid(actor.school) || undefined,
      sender: this.uid(actor),
      senderName: await this.senderName(code, actor),
      recipientModel: 'User',
      recipients: [],
      status: when ? NotificationStatus.SCHEDULED : NotificationStatus.DRAFT,
      scheduledFor: when || undefined,
      expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : undefined,
      actionRequired: dto.actionRequired ? { ...dto.actionRequired, dueDate: dto.actionRequired.dueDate ? new Date(dto.actionRequired.dueDate) : undefined } : undefined,
      sendEmail: false, sendSMS: false, sendPush: false, sendInApp: true,
    });
    const sendNow = dto.sendNow ?? !when;
    if (sendNow && !when) return this.deliver(code, doc);
    // a draft or scheduled message still shows who it will reach
    const r = await this.audience.resolve(code, a);
    doc.audienceLabel = r.label;
    doc.reach = { total: r.total, counts: r.counts, noLogin: r.noLogin };
    await doc.save();
    return this.strip(doc);
  }

  /** Works out the recipients right now and marks it sent. */
  private async deliver(code: string, doc: any) {
    const r = await this.audience.resolve(code, doc.audience || { everyone: true });
    if (!r.total) {
      throw new BadRequestException(
        r.noLogin.students + r.noLogin.parents + r.noLogin.teachers > 0
          ? 'Nobody you chose has an app login yet, so nobody would see it.'
          : 'Nobody matches who you chose.',
      );
    }
    doc.recipients = r.userIds;
    doc.audienceLabel = r.label;
    doc.reach = { total: r.total, counts: r.counts, noLogin: r.noLogin };
    doc.status = NotificationStatus.SENT;
    doc.sentAt = new Date();
    doc.readBy = [];
    doc.channels = [{ type: 'in-app', enabled: true, sentAt: doc.sentAt, status: 'sent' }];
    doc.statistics = { totalRecipients: r.total, sent: r.total, delivered: r.total, read: 0, failed: 0, lastUpdated: new Date() };
    await doc.save();
    return this.strip(doc);
  }

  private strip(doc: any) {
    const o = doc?.toObject ? doc.toObject() : { ...doc };
    delete o.recipients; delete o.delivery;
    o.readCount = (o.readBy || []).length; delete o.readBy;
    return o;
  }

  private async getOwned(code: string, id: string, actor: Actor) {
    const _id = oid(id);
    if (!_id) throw new NotFoundException('Notification not found');
    const Notification = await this.model(code);
    const doc = await Notification.findById(_id);
    if (!doc) throw new NotFoundException('Notification not found');
    const sc = await this.audience.scope(code, actor);
    if (sc.limited && String(doc.sender) !== String(this.uid(actor))) throw new ForbiddenException('You can only manage messages you sent.');
    return doc;
  }

  async send(id: string, actor: Actor, dto?: SendNotificationDto) {
    const code = this.code(actor);
    const doc = await this.getOwned(code, id, actor);
    if (doc.status === NotificationStatus.SENT && !dto?.forceResend) throw new BadRequestException('Already sent.');
    if (doc.status === NotificationStatus.CANCELLED) throw new BadRequestException('This message was cancelled.');
    return this.deliver(code, doc);
  }

  async schedule(id: string, scheduledFor: string, actor: Actor) {
    const code = this.code(actor);
    const doc = await this.getOwned(code, id, actor);
    if (doc.status === NotificationStatus.SENT) throw new BadRequestException('Cannot schedule a message that was already sent');
    const when = new Date(scheduledFor);
    if (isNaN(when.getTime()) || when <= new Date()) throw new BadRequestException('Pick a time in the future');
    doc.scheduledFor = when;
    doc.status = NotificationStatus.SCHEDULED;
    await doc.save();
    return this.strip(doc);
  }

  async cancel(id: string, actor: Actor) {
    const code = this.code(actor);
    const doc = await this.getOwned(code, id, actor);
    if (doc.status === NotificationStatus.SENT) throw new BadRequestException('Already sent. Delete it instead to remove it from inboxes.');
    doc.status = NotificationStatus.CANCELLED;
    await doc.save();
    return this.strip(doc);
  }

  async delete(id: string, actor: Actor) {
    const code = this.code(actor);
    const doc = await this.getOwned(code, id, actor);
    await doc.deleteOne();
    return { message: 'Deleted. It is gone from everyone\'s inbox.' };
  }

  /** New message to everyone who hasn't opened this one yet. */
  async remind(id: string, actor: Actor) {
    const code = this.code(actor);
    const doc: any = await this.getOwned(code, id, actor);
    if (doc.status !== NotificationStatus.SENT) throw new BadRequestException('Send the message first.');
    const read = new Set((doc.readBy || []).map((r: any) => String(r.user)));
    const unread = (doc.recipients || []).map(String).filter((u: string) => !read.has(u));
    if (!unread.length) throw new BadRequestException('Everyone has already read it.');
    const Notification = await this.model(code);
    const copy = await Notification.create({
      title: doc.title.startsWith('Reminder: ') ? doc.title : `Reminder: ${doc.title}`,
      message: doc.message, type: doc.type, priority: doc.priority,
      recipientType: RecipientType.CUSTOM,
      audience: { people: { users: unread } },
      school: doc.school, sender: this.uid(actor), senderName: await this.senderName(code, actor),
      recipientModel: 'User', recipients: [], status: NotificationStatus.DRAFT,
      sendEmail: false, sendSMS: false, sendPush: false, sendInApp: true,
      metadata: { reminderOf: String(doc._id) },
    });
    const out: any = await this.deliver(code, copy);
    out.audienceLabel = `${unread.length} who had not read “${doc.title}”`;
    await Notification.updateOne({ _id: copy._id }, { audienceLabel: out.audienceLabel });
    return out;
  }

  // ───────────── lists for the sender / office ─────────────

  async findAll(actor: Actor, f: QueryNotificationDto) {
    const code = this.code(actor);
    const Notification = await this.model(code);
    const page = Math.max(1, Number(f.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(f.limit) || 20));
    const q: any = {};
    if (f.status) q.status = f.status;
    if (f.type) q.type = f.type;
    if (f.priority) q.priority = f.priority;
    if (f.search?.trim()) {
      const rx = new RegExp(f.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      q.$or = [{ title: rx }, { message: rx }, { audienceLabel: rx }];
    }
    if (f.startDate || f.endDate) {
      q.createdAt = {};
      if (f.startDate) q.createdAt.$gte = new Date(f.startDate);
      if (f.endDate) q.createdAt.$lte = new Date(f.endDate);
    }
    const sc = await this.audience.scope(code, actor);
    if (sc.limited) q.sender = this.uid(actor);
    else if (f.sender && oid(f.sender)) q.sender = oid(f.sender);
    const [rows, total, counts] = await Promise.all([
      Notification.aggregate([
        { $match: q },
        { $sort: { createdAt: -1 } },
        { $skip: (page - 1) * limit },
        { $limit: limit },
        { $addFields: { readCount: { $size: { $ifNull: ['$readBy', []] } } } },
        { $project: HEAVY },
      ]),
      Notification.countDocuments(q),
      Notification.aggregate([{ $match: sc.limited ? { sender: q.sender } : {} }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    ]);
    return {
      data: rows,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
      counts: Object.fromEntries(counts.map((c: any) => [c._id, c.n])),
    };
  }

  async findById(id: string, actor: Actor) {
    const code = this.code(actor);
    const _id = oid(id);
    if (!_id) throw new NotFoundException('Notification not found');
    const Notification = await this.model(code);
    const me = this.uid(actor);
    const doc: any = await Notification.findById(_id).lean();
    if (!doc) throw new NotFoundException('Notification not found');
    const isRecipient = (doc.recipients || []).some((r: any) => String(r) === String(me));
    const canManage = (actor.permissions || []).includes('notification:create') || ['principal', 'vice_principal'].includes(actor.role || '');
    if (!isRecipient && !canManage) throw new NotFoundException('Notification not found');
    return { ...this.strip(doc), isRead: (doc.readBy || []).some((r: any) => String(r.user) === String(me)) };
  }

  /** Who got it, who read it (for "who hasn't seen it yet"). */
  async recipients(id: string, actor: Actor, status: 'all' | 'read' | 'unread' = 'all', page = 1, limit = 50) {
    const code = this.code(actor);
    const doc: any = await this.getOwned(code, id, actor);
    const readAt = new Map<string, Date>((doc.readBy || []).map((r: any) => [String(r.user), r.at]));
    let ids: string[] = (doc.recipients || []).map(String);
    if (status === 'read') ids = ids.filter(i => readAt.has(i));
    if (status === 'unread') ids = ids.filter(i => !readAt.has(i));
    const total = ids.length;
    limit = Math.min(200, Math.max(1, Number(limit) || 50));
    page = Math.max(1, Number(page) || 1);
    const slice = ids.slice((page - 1) * limit, page * limit).map(i => new Types.ObjectId(i));
    const [User, Student, Parent, Class] = await Promise.all(['User', 'Student', 'Parent', 'Class'].map(n => this.tenantDb.getTenantModel<any>(code, n)));
    const users = await User.find({ _id: { $in: slice } }).select('firstName lastName role email').lean();
    const studs = await Student.find({ user: { $in: slice } }).select('user currentClass currentSection').lean();
    const pars = await Parent.find({ user: { $in: slice } }).select('user _id children').lean();
    const kids = pars.length ? await Student.find({ $or: [{ parents: { $in: pars.map((p: any) => p._id) } }, { _id: { $in: pars.flatMap((p: any) => p.children || []) } }] }).select('firstName parents currentClass currentSection').lean() : [];
    const cls = new Map<string, string>((await Class.find({}).select('name').lean()).map((c: any) => [String(c._id), c.name]));
    const classText = (s: any) => [cls.get(String(s.currentClass)), s.currentSection].filter(Boolean).join(' ');
    const byUser = new Map<string, any>(users.map((u: any) => [String(u._id), u]));
    const data = slice.map(i => {
      const u = byUser.get(String(i)) || {};
      let detail = String(u.role || '').replace(/_/g, ' ');
      const st = studs.find((s: any) => String(s.user) === String(i));
      if (st) detail = `Student · ${classText(st)}`;
      const pa = pars.find((p: any) => String(p.user) === String(i));
      if (pa) {
        const ks = kids.filter((k: any) => (k.parents || []).some((x: any) => String(x) === String(pa._id)) || (pa.children || []).some((c: any) => String(c) === String(k._id)));
        detail = `Parent${ks.length ? ' of ' + ks.slice(0, 2).map((k: any) => `${k.firstName} (${classText(k)})`).join(', ') : ''}`;
      }
      return { userId: String(i), name: `${u.firstName || ''} ${u.lastName || ''}`.trim() || u.email || 'Unknown', role: u.role, detail, readAt: readAt.get(String(i)) || null };
    });
    return { data, total, page, totalPages: Math.ceil(total / limit), readCount: readAt.size, recipientCount: (doc.recipients || []).length };
  }

  // ───────────── my inbox (everyone) ─────────────

  private inboxMatch(me: Types.ObjectId) {
    return { status: NotificationStatus.SENT, recipients: me, $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }] };
  }

  async inbox(actor: Actor, f: QueryNotificationDto) {
    const code = this.code(actor);
    const me = this.uid(actor);
    const Notification = await this.model(code);
    const page = Math.max(1, Number(f.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(f.limit) || 20));
    const q: any = this.inboxMatch(me);
    if (f.type) q.type = f.type;
    if (f.isRead === true) q['readBy.user'] = me;
    if (f.isRead === false) q['readBy.user'] = { $ne: me };
    const [rows, total, unread] = await Promise.all([
      Notification.aggregate([
        { $match: q },
        { $sort: { sentAt: -1 } },
        { $skip: (page - 1) * limit },
        { $limit: limit },
        { $addFields: { isRead: { $in: [me, { $ifNull: ['$readBy.user', []] }] } } },
        { $project: { ...HEAVY, audience: 0, reach: 0, statistics: 0, channels: 0 } },
      ]),
      Notification.countDocuments(q),
      Notification.countDocuments({ ...this.inboxMatch(me), 'readBy.user': { $ne: me } }),
    ]);
    return { data: rows, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }, unreadCount: unread };
  }

  async unreadCount(actor: Actor) {
    const code = this.code(actor);
    const me = this.uid(actor);
    const Notification = await this.model(code);
    return { unreadCount: await Notification.countDocuments({ ...this.inboxMatch(me), 'readBy.user': { $ne: me } }) };
  }

  async markAsRead(id: string, actor: Actor) {
    const code = this.code(actor);
    const me = this.uid(actor);
    const _id = oid(id);
    if (!_id) throw new NotFoundException('Notification not found');
    const Notification = await this.model(code);
    const res = await Notification.updateOne(
      { _id, recipients: me, 'readBy.user': { $ne: me } },
      { $push: { readBy: { user: me, at: new Date() } }, $inc: { 'statistics.read': 1 } },
    );
    if (!res.matchedCount && !(await Notification.exists({ _id, recipients: me }))) throw new NotFoundException('Notification not found');
    return { ok: true };
  }

  async markAllAsRead(actor: Actor) {
    const code = this.code(actor);
    const me = this.uid(actor);
    const Notification = await this.model(code);
    const res = await Notification.updateMany(
      { ...this.inboxMatch(me), 'readBy.user': { $ne: me } },
      { $push: { readBy: { user: me, at: new Date() } }, $inc: { 'statistics.read': 1 } },
    );
    return { message: 'All marked as read', count: res.modifiedCount };
  }

  async getDeliveryStats(id: string, actor: Actor) {
    const code = this.code(actor);
    const doc: any = await this.getOwned(code, id, actor);
    return {
      totalRecipients: (doc.recipients || []).length,
      read: (doc.readBy || []).length,
      unread: Math.max(0, (doc.recipients || []).length - (doc.readBy || []).length),
      reach: doc.reach,
      audienceLabel: doc.audienceLabel,
      sentAt: doc.sentAt,
    };
  }

  // ───────────── scheduled sending ─────────────

  @Cron('20 * * * * *', { name: 'notifications-scheduled' })
  async sendDue(): Promise<void> {
    if (!runsScheduledJobs() || this.cronBusy || String(process.env.NOTIFICATION_SCHEDULER || '').toLowerCase() === 'off') return;
    this.cronBusy = true;
    try {
      const schools = await this.schoolModel.find({ status: SchoolStatus.ACTIVE }).select('code').lean();
      for (const s of schools as any[]) {
        if (!s?.code) continue;
        try { await this.sendDueForSchool(s.code); } catch (e: any) { this.logger.warn(`[${s.code}] scheduled notifications: ${e?.message}`); }
      }
    } finally { this.cronBusy = false; }
  }

  async sendDueForSchool(code: string): Promise<number> {
    const Notification = await this.model(code);
    let sent = 0;
    for (;;) {
      // claim one at a time so two servers never send the same message twice
      const doc = await Notification.findOneAndUpdate(
        { status: NotificationStatus.SCHEDULED, scheduledFor: { $lte: new Date() } },
        { $set: { status: 'sending' } },
        { new: true },
      );
      if (!doc) break;
      try { await this.deliver(code, doc); sent++; }
      catch (e: any) {
        await Notification.updateOne({ _id: doc._id }, { status: NotificationStatus.FAILED, metadata: { ...(doc.metadata || {}), error: e?.message } });
      }
    }
    return sent;
  }
}
