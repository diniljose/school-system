import { schoolDay, endOfSchoolDay, nextSchoolDay, todayIn, dayKey } from '../../common/utils/school-day';
import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  Logger,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  Attendance,
  AttendanceDocument,
} from '../../database/schemas/attendance.schema';
import {
  Student,
  StudentDocument,
} from '../../database/schemas/student.schema';
import { Class, ClassDocument } from '../../database/schemas/class.schema';
import {
  AcademicYear,
  AcademicYearDocument,
} from '../../database/schemas/academic-year.schema';
import { MarkAttendanceDto } from './dto/mark-attendance.dto';
import { MarkIndividualAttendanceDto } from './dto/mark-individual-attendance.dto';
import { QueryAttendanceDto } from './dto/query-attendance.dto';
import { AttendanceStatus } from '../../common/enums/student-status.enum';
import { TenantDatabaseService } from '../../database/tenant-database.service';

/** Changes made this many hours after a register was first taken are told to the student and their parents. */
export const LATE_EDIT_HOURS = 3;

export interface TenantContext {
  schoolId?: string;
  schoolCode?: string;
  isTenantUser?: boolean;
}

@Injectable()
export class AttendanceService {
  private readonly logger = new Logger(AttendanceService.name);

  constructor(
    @InjectModel(Attendance.name)
    private attendanceModel: Model<AttendanceDocument>,
    @InjectModel(Student.name) private studentModel: Model<StudentDocument>,
    @InjectModel(Class.name) private classModel: Model<ClassDocument>,
    @InjectModel(AcademicYear.name)
    private academicYearModel: Model<AcademicYearDocument>,
    private tenantDatabaseService: TenantDatabaseService,
  ) {}

  // Helper methods to get tenant-aware models
  private async getAttendanceModel(context?: TenantContext): Promise<Model<AttendanceDocument>> {
    if (context?.isTenantUser && context?.schoolCode) {
      return this.tenantDatabaseService.getTenantModel<AttendanceDocument>(
        context.schoolCode,
        'Attendance',
      );
    }
    return this.attendanceModel;
  }

  private async getStudentModel(context?: TenantContext): Promise<Model<StudentDocument>> {
    if (context?.isTenantUser && context?.schoolCode) {
      return this.tenantDatabaseService.getTenantModel<StudentDocument>(
        context.schoolCode,
        'Student',
      );
    }
    return this.studentModel;
  }

  private async getClassModel(context?: TenantContext): Promise<Model<ClassDocument>> {
    if (context?.isTenantUser && context?.schoolCode) {
      return this.tenantDatabaseService.getTenantModel<ClassDocument>(
        context.schoolCode,
        'Class',
      );
    }
    return this.classModel;
  }

  private async getAcademicYearModel(context?: TenantContext): Promise<Model<AcademicYearDocument>> {
    if (context?.isTenantUser && context?.schoolCode) {
      return this.tenantDatabaseService.getTenantModel<AcademicYearDocument>(
        context.schoolCode,
        'AcademicYear',
      );
    }
    return this.academicYearModel;
  }

  /**
   * Whether a day can have a register: not in the future (by the school's own clock), and — unless the
   * teacher confirms the school was open — not a weekly off day or a holiday.
   * Returns { future, offReason } where offReason names the off day / holiday ('' on a normal school day).
   */
  async schoolDayInfo(day: Date, context?: TenantContext): Promise<{ future: boolean; offReason: string; today: string }> {
    let tz: string | undefined; let working: string[] = [];
    try {
      const School: any = (this.attendanceModel as any).db?.models?.['School'];
      const code = context?.schoolCode;
      if (School && code) {
        const sc: any = await School.findOne({ code: new RegExp(`^${String(code).replace(/[^\w-]/g, '')}$`, 'i') }).select('settings.timezone settings.workingDays').lean();
        tz = sc?.settings?.timezone; working = (sc?.settings?.workingDays || []).map((w: any) => String(w).toLowerCase());
      }
    } catch { /* fall back to defaults */ }
    if (!working.length) working = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    const today = todayIn(tz);
    const future = +day > +today;
    const weekday = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'][day.getUTCDay()];
    const label = day.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
    let offReason = '';
    if (!working.includes(weekday)) offReason = `${label} is a weekly off day for your school`;
    else {
      try {
        const Year = await this.getAcademicYearModel(context);
        const years: any[] = await Year.find({ 'holidays.0': { $exists: true } }).select('holidays').lean();
        for (const y of years) for (const h of y.holidays || []) {
          const hd = h?.date ? schoolDay(h.date) : null;
          if (hd && +hd === +day) { offReason = `${label} is a holiday${h.name ? ` (${h.name})` : ''}`; break; }
        }
        if (!offReason && context?.isTenantUser && context?.schoolCode) {
          const Ev: any = await this.tenantDatabaseService.getTenantModel(context.schoolCode, 'SchoolEvent');
          const ev: any = await Ev.findOne({
            isActive: { $ne: false }, status: { $ne: 'cancelled' }, $or: [{ type: 'holiday' }, { isHoliday: true }],
            startDate: { $lt: nextSchoolDay(day) },
            $and: [{ $or: [{ endDate: { $gte: day } }, { endDate: null, startDate: { $gte: day } }] }],
          }).select('title').lean();
          if (ev) offReason = `${label} is a holiday (${ev.title})`;
        }
      } catch { /* a missing calendar never blocks a register */ }
    }
    return { future, offReason, today: dayKey(today) };
  }

  private async checkRegisterDay(day: Date, confirmed: boolean | undefined, context?: TenantContext) {
    const info = await this.schoolDayInfo(day, context);
    if (info.future) throw new BadRequestException('Attendance cannot be marked for a future date.');
    if (info.offReason && !confirmed) {
      throw new BadRequestException(`${info.offReason}. If the school was open that day, confirm it and save again.`);
    }
  }

  /** The current academic year, so a register only lists students placed in this year. */
  private async currentYearId(context?: TenantContext): Promise<Types.ObjectId | null> {
    const Year = await this.getAcademicYearModel(context);
    const y: any = await Year.findOne({ isCurrent: true }).select('_id').lean();
    return y?._id || null;
  }

  private buildClassRosterFilter(
    classId: string,
    section: string | undefined,
    schoolId: string,
    context?: TenantContext,
    yearId?: Types.ObjectId | null,
  ) {
    const conditions: Record<string, unknown>[] = [
      {
        currentClass: {
          $in: [new Types.ObjectId(classId), classId],
        },
      },
      { status: 'active' },
    ];
    // students not yet promoted into the current year are not on this year's register
    // (records without a year are older data and count as the current year)
    if (yearId) conditions.push({ $or: [{ currentAcademicYear: yearId }, { currentAcademicYear: null }, { currentAcademicYear: { $exists: false } }] });
    if (section) {
      conditions.push({ currentSection: section });
    }
    if (!context?.isTenantUser) {
      conditions.push({
        school: { $in: [new Types.ObjectId(schoolId), schoolId] },
      });
    }
    return { $and: conditions };
  }

  async getClassRoster(
    classId: string,
    section: string | undefined,
    page: number,
    limit: number,
    schoolId: string,
    context?: TenantContext,
  ) {
    if (!Types.ObjectId.isValid(classId)) {
      throw new BadRequestException('Invalid class ID');
    }

    const classModel = await this.getClassModel(context);
    const studentModel = await this.getStudentModel(context);
    const classQuery: any = { _id: new Types.ObjectId(classId) };
    if (!context?.isTenantUser) {
      classQuery.school = new Types.ObjectId(schoolId);
    }
    const classDoc = await classModel.findOne(classQuery);
    if (!classDoc) {
      throw new NotFoundException('Class not found');
    }
    if (
      section &&
      classDoc.sections?.length > 0 &&
      !classDoc.sections.some((classSection) => classSection.name === section)
    ) {
      throw new NotFoundException(`Section ${section} not found in this class`);
    }

    const normalizedPage = Math.max(1, Math.floor(Number(page) || 1));
    const normalizedLimit = Math.min(500, Math.max(1, Math.floor(Number(limit) || 200)));
    const rosterFilter = this.buildClassRosterFilter(
      classId,
      section,
      schoolId,
      context,
      await this.currentYearId(context),
    );
    const [students, total] = await Promise.all([
      studentModel.collection
        .find(rosterFilter)
        .project({
          firstName: 1,
          lastName: 1,
          rollNumber: 1,
          currentSection: 1,
        })
        .sort({ rollNumber: 1, firstName: 1, _id: 1 })
        .skip((normalizedPage - 1) * normalizedLimit)
        .limit(normalizedLimit)
        .toArray(),
      studentModel.collection.countDocuments(rosterFilter),
    ]);

    return {
      data: students,
      total,
      page: normalizedPage,
      limit: normalizedLimit,
      totalPages: Math.ceil(total / normalizedLimit),
    };
  }

  /** remove one saved register (the whole day for that class and section) */
  async deleteRegister(dto: { classId: string; section?: string; date: string }, context?: TenantContext): Promise<{ id: string; label: string }> {
    const attendanceModel = await this.getAttendanceModel(context);
    const classModel = await this.getClassModel(context);
    const [y, m, d] = String(dto.date).slice(0, 10).split('-').map(Number);
    const day = new Date(Date.UTC(y, m - 1, d));
    if (Number.isNaN(day.getTime())) throw new BadRequestException('Date must look like 2027-01-31.');
    const cls: any = await classModel.findById(dto.classId).select('name').lean();
    if (!cls) throw new NotFoundException('Class not found');
    const q: any = { class: new Types.ObjectId(dto.classId), date: day, $or: [{ subject: null }, { subject: { $exists: false } }] };
    if (dto.section) q.section = dto.section; else q.$and = [{ $or: [{ section: null }, { section: '' }, { section: { $exists: false } }] }];
    const doc: any = await attendanceModel.findOne(q).select('_id').lean();
    if (!doc) throw new NotFoundException('No register is saved for that class and day.');
    await attendanceModel.deleteOne({ _id: doc._id });
    return { id: String(doc._id), label: `${cls.name}${dto.section ? ' · Section ' + dto.section : ''}` };
  }

  async markClassAttendance(
    markAttendanceDto: MarkAttendanceDto,
    schoolId: string,
    userId: string,
    context?: TenantContext,
  ) {
    const {
      classId,
      section,
      date,
      records = [],
      defaultStatus,
      expectedStudentCount,
      subjectId,
      period,
    } =
      markAttendanceDto;

    const classModel = await this.getClassModel(context);
    const attendanceModel = await this.getAttendanceModel(context);
    const studentModel = await this.getStudentModel(context);
    const academicYearModel = await this.getAcademicYearModel(context);

    // Build class query - don't filter by school for tenant users (tenant DB is already school-specific)
    const classQuery: any = { _id: new Types.ObjectId(classId) };
    if (!context?.isTenantUser) {
      classQuery.school = new Types.ObjectId(schoolId);
    }

    const classDoc = await classModel.findOne(classQuery);

    if (!classDoc) {
      throw new NotFoundException('Class not found');
    }

    // Section is optional — only validate if provided
    if (section) {
      const sectionExists = classDoc.sections?.some((s) => s.name === section);
      if (classDoc.sections?.length > 0 && !sectionExists) {
        throw new NotFoundException(`Section ${section} not found in this class`);
      }
    }
    if (defaultStatus && classDoc.sections?.length && !section) {
      throw new BadRequestException(
        'Select a section before marking attendance for a multi-section class',
      );
    }

    const [year, month, day] = date.slice(0, 10).split('-').map(Number);
    const attendanceDate = new Date(Date.UTC(year, month - 1, day));   // one school day = calendar date at 00:00 UTC
    if (
      Number.isNaN(attendanceDate.getTime()) ||
      attendanceDate.getUTCFullYear() !== year ||
      attendanceDate.getUTCMonth() !== month - 1 ||
      attendanceDate.getUTCDate() !== day
    ) {
      throw new BadRequestException('Attendance date must be a valid calendar date');
    }
    await this.checkRegisterDay(attendanceDate, (markAttendanceDto as any).schoolWasOpen === true, context);

    const sectionName = section || 'A';
    const filter: any = {
      class: new Types.ObjectId(classId),
      section: sectionName,
      date: attendanceDate,
      subject: subjectId ? new Types.ObjectId(subjectId) : null,
      period: period != null ? Number(period) : null,
    };
    if (!context?.isTenantUser) {
      filter.school = new Types.ObjectId(schoolId);
    }

    const existingAttendance = await attendanceModel.findOne(filter);

    const rosterFilter = this.buildClassRosterFilter(
      classId,
      section,
      schoolId,
      context,
      await this.currentYearId(context),
    );
    const roster = await studentModel.collection
      .find(rosterFilter)
      .project({ _id: 1 })
      .toArray();
    const rosterIds = new Set(roster.map((student) => student._id.toString()));

    if (expectedStudentCount != null && roster.length !== expectedStudentCount) {
      throw new ConflictException(
        'The class roster changed while attendance was being marked. Reload the roster and try again.',
      );
    }
    if (!defaultStatus && records.length === 0) {
      throw new BadRequestException(
        'Provide attendance records or a default status for the class roster',
      );
    }
    if (defaultStatus && roster.length === 0) {
      throw new BadRequestException(
        'No active students were found in the selected class and section',
      );
    }

    const overrides = new Map<string, (typeof records)[number]>();
    for (const record of records) {
      const studentId = record.student || record.studentId;
      if (!studentId || !Types.ObjectId.isValid(studentId)) {
        throw new BadRequestException('Every attendance record needs a valid student ID');
      }
      if (!rosterIds.has(studentId)) {
        throw new BadRequestException(
          `Student ${studentId} is not active in the selected class and section`,
        );
      }
      if (overrides.has(studentId)) {
        throw new BadRequestException(
          `Duplicate attendance record for student ${studentId}`,
        );
      }
      overrides.set(studentId, record);
    }

    const attendanceRecords = defaultStatus
      ? roster.map((student) => {
          const studentId = student._id.toString();
          const record = overrides.get(studentId);
          return {
            student: student._id,
            status: record?.status || defaultStatus,
            inTime: record?.inTime || '',
            outTime: record?.outTime || '',
            remarks: record?.remarks || record?.note || '',
          };
        })
      : records.map((record) => ({
          student: new Types.ObjectId(record.student || record.studentId),
          status: record.status,
          inTime: record.inTime || '',
          outTime: record.outTime || '',
          remarks: record.remarks || record.note || '',
        }));
    const retainedOutOfRosterRecords = (existingAttendance?.records || [])
      .filter((record) => {
        const studentId = record.student?.toString();
        return studentId && !rosterIds.has(studentId);
      })
      .map((record) => ({
        student: record.student,
        status: record.status,
        inTime: record.inTime || '',
        outTime: record.outTime || '',
        remarks: record.remarks || '',
      }));
    attendanceRecords.push(...retainedOutOfRosterRecords);

    // Build academic year query - don't filter by school for tenant users
    const academicYearQuery: any = { isCurrent: true };
    if (!context?.isTenantUser) {
      academicYearQuery.school = schoolId;
    }
    const currentAcademicYear = await academicYearModel.findOne(academicYearQuery);

    if (!currentAcademicYear) {
      throw new NotFoundException('No current academic year found for this school');
    }

    const attendanceData: any = {
      academicYear: currentAcademicYear._id,
      class: new Types.ObjectId(classId),
      section: sectionName,
      date: attendanceDate,
      records: attendanceRecords,
      markedBy: new Types.ObjectId(userId),
      ...(subjectId && { subject: new Types.ObjectId(subjectId) }),
      ...(period != null && { period: typeof period === 'number' ? period : parseInt(period, 10) }),
    };
    if (!context?.isTenantUser) {
      attendanceData.school = new Types.ObjectId(schoolId);
    }

    if (existingAttendance) {
      // The register was already taken: keep who took it first, and record exactly what changed.
      const before = new Map((existingAttendance.records || []).map((r: any) => [String(r.student), r.status]));
      const diff = attendanceRecords
        .filter((r: any) => before.has(String(r.student)) ? before.get(String(r.student)) !== r.status : r.status !== 'present')
        .map((r: any) => ({ student: r.student, from: before.get(String(r.student)) || 'not marked', to: r.status }));
      const firstBy = existingAttendance.markedBy;
      Object.assign(existingAttendance, attendanceData);
      existingAttendance.markedBy = firstBy || attendanceData.markedBy;
      let summary: any = { changed: diff.length, late: false, notified: 0 };
      if (diff.length) {
        const takenAt: Date = (existingAttendance as any).createdAt || new Date();
        const late = Date.now() - new Date(takenAt).getTime() > LATE_EDIT_HOURS * 3600_000;
        const names = await this.studentNames(studentModel, diff.map(d => d.student));
        const byName = await this.userName(userId, context);
        const reason = (markAttendanceDto.changeReason || '').trim();
        const notified = late && context?.schoolCode
          ? await this.tellFamilies(context.schoolCode, schoolId, userId, byName, attendanceDate, diff, names, reason).catch((e) => { this.logger.warn(`Attendance change notice failed: ${e?.message}`); return 0; })
          : 0;
        existingAttendance.lastChangedBy = new Types.ObjectId(userId);
        existingAttendance.lastChangedAt = new Date();
        const entry = { at: new Date(), by: new Types.ObjectId(userId), byName, reason, late, notified, items: diff.map(d => ({ ...d, name: names.get(String(d.student)) || '' })) };
        existingAttendance.changes = [...((existingAttendance as any).changes || []), entry].slice(-30) as any;
        existingAttendance.markModified('changes');
        summary = { changed: diff.length, late, notified };
      }
      await existingAttendance.save();
      return { ...existingAttendance.toObject(), changeSummary: summary };
    }

    const attendance = new attendanceModel(attendanceData);
    await attendance.save();
    return { ...attendance.toObject(), changeSummary: { changed: 0, late: false, notified: 0, first: true } };
  }

  /** Whether a register is taken, by whom and when, and what was changed later. */
  async registerStatus(classId: string, section: string | undefined, date: string, context?: TenantContext) {
    if (!classId || !Types.ObjectId.isValid(classId)) throw new BadRequestException('Choose a class');
    if (!date || !/^\d{4}-\d{2}-\d{2}/.test(date)) throw new BadRequestException('Choose a date');
    const attendanceModel = await this.getAttendanceModel(context);
    const [y, m, d] = date.slice(0, 10).split('-').map(Number);
    const day = new Date(Date.UTC(y, m - 1, d));
    if (isNaN(+day) || day.getUTCDate() !== d) throw new BadRequestException('Choose a valid date');
    const doc: any = await attendanceModel.findOne({ class: new Types.ObjectId(classId), section: section || 'A', date: day, subject: null, period: null }).lean();
    const dayInfo = await this.schoolDayInfo(day, context);
    if (!doc) return { taken: false, lateAfterHours: LATE_EDIT_HOURS, future: dayInfo.future, offDay: dayInfo.offReason };
    const takenAt: Date = doc.createdAt;
    const [takenBy, changedBy] = await Promise.all([this.userName(String(doc.markedBy || ''), context), doc.lastChangedBy ? this.userName(String(doc.lastChangedBy), context) : Promise.resolve('')]);
    const counts: Record<string, number> = {};
    for (const r of doc.records || []) counts[r.status] = (counts[r.status] || 0) + 1;
    return {
      taken: true, future: dayInfo.future, offDay: dayInfo.offReason, takenAt, takenBy, lastChangedAt: doc.lastChangedAt || null, lastChangedBy: changedBy,
      lateAfter: new Date(new Date(takenAt).getTime() + LATE_EDIT_HOURS * 3600_000), lateAfterHours: LATE_EDIT_HOURS,
      counts, students: (doc.records || []).length,
      changes: (doc.changes || []).slice(-10).reverse().map((c: any) => ({ at: c.at, byName: c.byName, reason: c.reason, late: c.late, notified: c.notified, items: (c.items || []).map((i: any) => ({ name: i.name, from: i.from, to: i.to })) })),
    };
  }

  private async studentNames(studentModel: Model<any>, ids: any[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const rows: any[] = await studentModel.find({ _id: { $in: ids } }).select('firstName lastName').lean();
    return new Map(rows.map(r => [String(r._id), `${r.firstName || ''} ${r.lastName || ''}`.trim()]));
  }

  private async userName(userId: string, context?: TenantContext): Promise<string> {
    if (!userId || !Types.ObjectId.isValid(userId) || !context?.schoolCode) return '';
    const User = await this.tenantDatabaseService.getTenantModel<any>(context.schoolCode, 'User');
    const u: any = await User.findById(userId).select('firstName lastName').lean();
    return u ? `${u.firstName || ''} ${u.lastName || ''}`.trim() : '';
  }

  /**
   * A late change (more than LATE_EDIT_HOURS after the register was taken) is told to the student and
   * their parents, one message per student, so families are never surprised by a changed record.
   * Returns how many people were told (only people with an app login can be told).
   */
  private async tellFamilies(code: string, schoolId: string, userId: string, byName: string, day: Date,
    diff: { student: any; from: string; to: string }[], names: Map<string, string>, reason: string): Promise<number> {
    const [Student, Parent, Notification] = await Promise.all(['Student', 'Parent', 'Notification'].map(n => this.tenantDatabaseService.getTenantModel<any>(code, n)));
    const ids = diff.map(x => x.student);
    const [studs, parents]: any[][] = await Promise.all([
      Student.find({ _id: { $in: ids } }).select('user parents school').lean(),
      Parent.find({ isActive: { $ne: false }, children: { $in: ids }, user: { $ne: null } }).select('user children').lean(),
    ]);
    const label = (st: string) => ({ present: 'Present', absent: 'Absent', late: 'Late', half_day: 'Half day', excused: 'Excused', leave: 'On leave', 'not marked': 'Not marked' } as any)[st] || st;
    const dayText = day.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    let told = 0;
    for (const d of diff) {
      const s = studs.find(x => String(x._id) === String(d.student));
      const to = new Set<string>();
      if (s?.user) to.add(String(s.user));
      for (const p of parents) if ((p.children || []).some((c: any) => String(c) === String(d.student)) || (s?.parents || []).some((x: any) => String(x) === String(p._id))) to.add(String(p.user));
      if (!to.size) continue;
      const name = names.get(String(d.student)) || 'Your child';
      const now = new Date();
      await Notification.create({
        school: new Types.ObjectId(schoolId && Types.ObjectId.isValid(schoolId) ? schoolId : String(s?.school)),
        title: `Attendance changed for ${name}`,
        message: `${name}'s attendance for ${dayText} was changed from ${label(d.from)} to ${label(d.to)}${byName ? ` by ${byName}` : ''}.${reason ? ` Reason: ${reason}` : ''}`,
        type: 'attendance', priority: 'high', status: 'sent', recipientType: 'individual', recipientModel: 'User',
        recipients: [...to].map(x => new Types.ObjectId(x)), sender: new Types.ObjectId(userId), senderName: byName || 'School',
        audienceLabel: `${name} and family`, sentAt: now, readBy: [],
        channels: [{ type: 'in-app', enabled: true, sentAt: now, status: 'sent' }],
        statistics: { totalRecipients: to.size, sent: to.size, delivered: to.size, read: 0, failed: 0, lastUpdated: now },
        sendEmail: false, sendSMS: false, sendPush: false, sendInApp: true,
      });
      told += to.size;
    }
    return told;
  }

  async markIndividualAttendance(
    markIndividualDto: MarkIndividualAttendanceDto,
    schoolId: string,
    userId: string,
    context?: TenantContext,
  ) {
    const {
      studentId,
      classId,
      section,
      date,
      status,
      inTime,
      outTime,
      remarks,
      subjectId,
      period,
    } = markIndividualDto;

    const studentModel = await this.getStudentModel(context);
    const classModel = await this.getClassModel(context);
    const attendanceModel = await this.getAttendanceModel(context);
    const academicYearModel = await this.getAcademicYearModel(context);

    // Build queries - don't filter by school for tenant users
    const studentQuery: any = { _id: new Types.ObjectId(studentId) };
    const classQuery: any = { _id: new Types.ObjectId(classId) };
    if (!context?.isTenantUser) {
      studentQuery.school = new Types.ObjectId(schoolId);
      classQuery.school = new Types.ObjectId(schoolId);
    }

    const [student, classDoc] = await Promise.all([
      studentModel.findOne(studentQuery),
      classModel.findOne(classQuery),
    ]);

    if (!student) {
      throw new NotFoundException('Student not found');
    }

    if (!classDoc) {
      throw new NotFoundException('Class not found');
    }

    const attendanceDate = schoolDay(date);
    if (!attendanceDate) throw new BadRequestException('Choose a valid date');
    await this.checkRegisterDay(attendanceDate, (markIndividualDto as any).schoolWasOpen === true, context);

    // Build attendance filter - don't filter by school for tenant users
    const filter: any = {
      class: new Types.ObjectId(classId),
      section,
      date: attendanceDate,
    };
    if (!context?.isTenantUser) {
      filter.school = new Types.ObjectId(schoolId);
    }

    if (subjectId) {
      filter.subject = new Types.ObjectId(subjectId);
    }

    let attendance = await attendanceModel.findOne(filter);

    const studentRecord = {
      student: new Types.ObjectId(studentId),
      status,
      inTime: inTime || '',
      outTime: outTime || '',
      remarks: remarks || '',
    };

    if (attendance) {
      const recordIndex = attendance.records.findIndex(
        (r) => r.student.toString() === studentId,
      );

      if (recordIndex !== -1) {
        attendance.records[recordIndex] = studentRecord;
      } else {
        attendance.records.push(studentRecord);
      }

      attendance.markedBy = new Types.ObjectId(userId);
      await attendance.save();
    } else {
      // Build academic year query - don't filter by school for tenant users
      const academicYearQuery: any = { isCurrent: true };
      if (!context?.isTenantUser) {
        academicYearQuery.school = new Types.ObjectId(schoolId);
      }
      const currentAcademicYear = await academicYearModel.findOne(academicYearQuery);

      if (!currentAcademicYear) {
        throw new NotFoundException('No current academic year found for this school');
      }

      const attendanceData: any = {
        academicYear: currentAcademicYear._id,
        class: new Types.ObjectId(classId),
        section,
        date: attendanceDate,
        records: [studentRecord],
        markedBy: new Types.ObjectId(userId),
        ...(subjectId && { subject: new Types.ObjectId(subjectId) }),
        ...(period != null && { period: typeof period === 'number' ? period : parseInt(period, 10) }),
      };
      if (!context?.isTenantUser) {
        attendanceData.school = new Types.ObjectId(schoolId);
      }

      attendance = new attendanceModel(attendanceData);
      await attendance.save();
    }

    return attendance;
  }

  async getStudentAttendance(studentId: string, query: QueryAttendanceDto, context?: TenantContext) {
    const {
      startDate,
      endDate,
      status,
      subjectId,
      period,
      page = 1,
      limit = 20,
    } = query;
    const skip = (page - 1) * limit;

    const filter: any = {
      'records.student': new Types.ObjectId(studentId),
    };

    if (startDate || endDate) {
      filter.date = {};
      if (startDate) {
        const start = schoolDay(startDate);
        if (!start) throw new BadRequestException('Choose a valid start date');
        filter.date.$gte = start;
      }
      if (endDate) {
        const end = schoolDay(endDate);
        if (!end) throw new BadRequestException('Choose a valid end date');
        filter.date.$lte = endOfSchoolDay(end);
      }
    }

    if (subjectId) {
      filter.subject = new Types.ObjectId(subjectId);
    }

    if (period !== undefined) {
      filter.period = period;
    }

    const attendanceModel = await this.getAttendanceModel(context);

    const attendanceRecords = await attendanceModel
      .find(filter)
      .populate('class', 'name grade')
      .populate('subject', 'name code')
      .sort({ date: -1 })
      .skip(skip)
      .limit(limit)
      .exec();

    const total = await attendanceModel.countDocuments(filter);

    const data = attendanceRecords
      .map((record) => {
        const studentRecord = record.records.find(
          (r) => r.student.toString() === studentId,
        );

        if (status && studentRecord?.status !== status) {
          return null;
        }

        return {
          date: record.date,
          class: record.class,
          section: record.section,
          subject: record.subject,
          period: record.period,
          status: studentRecord?.status,
          inTime: studentRecord?.inTime,
          outTime: studentRecord?.outTime,
          remarks: studentRecord?.remarks,
        };
      })
      .filter(Boolean);

    return {
      data,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async getClassAttendance(classId: string, section: string, date: string, context?: TenantContext) {
    // Get the correct model based on tenant context
    const classModel = await this.getClassModel(context);
    const attendanceModel = await this.getAttendanceModel(context);
    const studentModel = await this.getStudentModel(context);

    // Validate that class exists
    const classExists = await classModel.findById(new Types.ObjectId(classId));
    if (!classExists) {
      throw new NotFoundException('Class not found');
    }

    const attendanceDate = schoolDay(date);
    if (!attendanceDate) throw new BadRequestException('Choose a valid date');

    const filter: any = {
      class: new Types.ObjectId(classId),
      date: attendanceDate,
      subject: null,
      period: null,
    };
    if (section) {
      filter.section = section;
    }

    const attendance = await attendanceModel
      .find(filter)
      .populate('subject', 'name code')
      .lean()
      .exec();

    if (!attendance || attendance.length === 0) {
      return { success: true, data: [] };
    }

    // Manually populate student data for tenant databases
    const studentIds = new Set<string>();
    attendance.forEach((att: any) => {
      if (att.records && Array.isArray(att.records)) {
        att.records.forEach((rec: any) => {
          if (rec.student) {
            studentIds.add(rec.student.toString());
          }
        });
      }
    });

    const students = await studentModel
      .find({ _id: { $in: Array.from(studentIds).map(id => new Types.ObjectId(id)) } })
      .select('firstName lastName rollNumber admissionNumber')
      .lean()
      .exec();

    const studentMap = new Map(students.map((s: any) => [s._id.toString(), s]));

    // Populate student refs in attendance records
    const populatedAttendance = attendance.map((att: any) => ({
      ...att,
      records: (att.records || []).map((rec: any) => ({
        ...rec,
        student: studentMap.get(rec.student?.toString()) || rec.student,
      })),
    }));

    return { success: true, data: populatedAttendance };
  }

  async getClassAttendanceRange(
    classId: string,
    section: string | null,
    fromDate: string,
    toDate: string,
    context?: TenantContext,
  ) {
    const classModel = await this.getClassModel(context);
    const attendanceModel = await this.getAttendanceModel(context);
    const studentModel = await this.getStudentModel(context);

    const classExists = await classModel.findById(new Types.ObjectId(classId));
    if (!classExists) {
      throw new NotFoundException('Class not found');
    }

    const startDateObj = schoolDay(fromDate);
    const endDay = schoolDay(toDate);
    if (!startDateObj || !endDay) throw new BadRequestException('Choose valid from and to dates');
    const endDateObj = endOfSchoolDay(endDay);

    const filter: any = {
      class: new Types.ObjectId(classId),
      date: { $gte: startDateObj, $lte: endDateObj },
    };
    if (section) {
      filter.section = section;
    }

    const attendance = await attendanceModel
      .find(filter)
      .populate('subject', 'name code')
      .sort({ date: 1 })
      .lean()
      .exec();

    if (!attendance || attendance.length === 0) {
      return { success: true, data: [] };
    }

    const studentIds = new Set<string>();
    attendance.forEach((att: any) => {
      if (att.records && Array.isArray(att.records)) {
        att.records.forEach((rec: any) => {
          if (rec.student) {
            studentIds.add(rec.student.toString());
          }
        });
      }
    });

    const students = await studentModel
      .find({ _id: { $in: Array.from(studentIds).map(id => new Types.ObjectId(id)) } })
      .select('firstName lastName rollNumber admissionNumber')
      .lean()
      .exec();

    const studentMap = new Map(students.map((s: any) => [s._id.toString(), s]));

    const populatedAttendance = attendance.map((att: any) => ({
      ...att,
      records: (att.records || []).map((rec: any) => ({
        ...rec,
        student: studentMap.get(rec.student?.toString()) || rec.student,
      })),
    }));

    return { success: true, data: populatedAttendance };
  }

  async getAttendanceStatistics(
    studentId: string,
    startDate?: string,
    endDate?: string,
    context?: TenantContext,
  ) {
    const filter: any = {
      'records.student': new Types.ObjectId(studentId),
    };

    if (startDate || endDate) {
      filter.date = {};
      if (startDate) {
        const start = schoolDay(startDate);
        if (!start) throw new BadRequestException('Choose a valid start date');
        filter.date.$gte = start;
      }
      if (endDate) {
        const end = schoolDay(endDate);
        if (!end) throw new BadRequestException('Choose a valid end date');
        filter.date.$lte = endOfSchoolDay(end);
      }
    }

    const attendanceModel = await this.getAttendanceModel(context);
    const attendanceRecords = await attendanceModel.find(filter).exec();

    let totalDays = 0;
    let presentDays = 0;
    let absentDays = 0;
    let lateDays = 0;
    let halfDays = 0;
    let excusedDays = 0;

    attendanceRecords.forEach((record) => {
      const studentRecord = record.records.find(
        (r) => r.student.toString() === studentId,
      );

      if (studentRecord) {
        totalDays++;
        switch (studentRecord.status) {
          case AttendanceStatus.PRESENT:
            presentDays++;
            break;
          case AttendanceStatus.ABSENT:
            absentDays++;
            break;
          case AttendanceStatus.LATE:
            lateDays++;
            presentDays++;
            break;
          case AttendanceStatus.HALF_DAY:
            halfDays++;
            presentDays += 0.5;
            break;
          case AttendanceStatus.EXCUSED:
            excusedDays++;
            break;
        }
      }
    });

    const attendancePercentage =
      totalDays > 0 ? (presentDays / totalDays) * 100 : 0;

    return {
      totalDays,
      presentDays,
      absentDays,
      lateDays,
      halfDays,
      excusedDays,
      attendancePercentage: parseFloat(attendancePercentage.toFixed(2)),
    };
  }

  async getAbsentees(classId: string, section: string, date: string, context?: TenantContext) {
    const attendanceDate = schoolDay(date);
    if (!attendanceDate) throw new BadRequestException('Choose a valid date');

    const attendanceModel = await this.getAttendanceModel(context);

    const attendance = await attendanceModel
      .findOne({
        class: new Types.ObjectId(classId),
        section,
        date: attendanceDate,
      })
      .populate({
        path: 'records.student',
        select: 'firstName lastName rollNumber admissionNumber contact',
      })
      .exec();

    if (!attendance) {
      throw new NotFoundException('No attendance record found for this date');
    }

    const absentees = attendance.records
      .filter((record) => record.status === AttendanceStatus.ABSENT)
      .map((record) => ({
        student: record.student,
        remarks: record.remarks,
      }));

    return {
      date: attendance.date,
      class: classId,
      section,
      totalAbsent: absentees.length,
      absentees,
    };
  }

  async getDefaulters(
    classId: string,
    section: string,
    date: string,
    threshold: number = 75,
    context?: TenantContext,
  ) {
    const day = schoolDay(date);
    if (!day) throw new BadRequestException('Choose a valid date');
    const endDate = endOfSchoolDay(day);

    const studentModel = await this.getStudentModel(context);

    const students = await studentModel
      .find({
        currentClass: new Types.ObjectId(classId),
      })
      .select('firstName lastName rollNumber admissionNumber')
      .exec();

    const defaulters = [];

    for (const student of students) {
      const stats = await this.getAttendanceStatistics(
        student._id.toString(),
        undefined,
        date,
        context,
      );

      if (stats.attendancePercentage < threshold) {
        defaulters.push({
          student: {
            _id: student._id,
            firstName: student.firstName,
            lastName: student.lastName,
            rollNumber: student.rollNumber,
            admissionNumber: student.admissionNumber,
          },
          attendancePercentage: stats.attendancePercentage,
          totalDays: stats.totalDays,
          presentDays: stats.presentDays,
          absentDays: stats.absentDays,
        });
      }
    }

    defaulters.sort((a, b) => a.attendancePercentage - b.attendancePercentage);

    return {
      threshold,
      totalDefaulters: defaulters.length,
      defaulters,
    };
  }

  async getMonthlyReport(
    studentId: string,
    month: number,
    year: number,
    subjectId?: string,
    context?: TenantContext,
  ) {
    if (!Number.isInteger(+year) || !Number.isInteger(+month) || +month < 1 || +month > 12) throw new BadRequestException('Choose a valid month and year');
    const startDate = new Date(Date.UTC(+year, +month - 1, 1));
    const endDate = new Date(Date.UTC(+year, +month, 1) - 1);

    const filter: any = {
      'records.student': new Types.ObjectId(studentId),
      date: { $gte: startDate, $lte: endDate },
    };

    if (subjectId) {
      filter.subject = new Types.ObjectId(subjectId);
    }

    const attendanceModel = await this.getAttendanceModel(context);

    const attendanceRecords = await attendanceModel
      .find(filter)
      .populate('subject', 'name code')
      .sort({ date: 1 })
      .exec();

    const dailyRecords = [];
    let totalDays = 0;
    let presentDays = 0;
    let absentDays = 0;
    let lateDays = 0;
    let halfDays = 0;
    let excusedDays = 0;

    attendanceRecords.forEach((record) => {
      const studentRecord = record.records.find(
        (r) => r.student.toString() === studentId,
      );

      if (studentRecord) {
        totalDays++;
        dailyRecords.push({
          date: record.date,
          status: studentRecord.status,
          subject: record.subject,
          period: record.period,
          inTime: studentRecord.inTime,
          outTime: studentRecord.outTime,
          remarks: studentRecord.remarks,
        });

        switch (studentRecord.status) {
          case AttendanceStatus.PRESENT:
            presentDays++;
            break;
          case AttendanceStatus.ABSENT:
            absentDays++;
            break;
          case AttendanceStatus.LATE:
            lateDays++;
            presentDays++;
            break;
          case AttendanceStatus.HALF_DAY:
            halfDays++;
            presentDays += 0.5;
            break;
          case AttendanceStatus.EXCUSED:
            excusedDays++;
            break;
        }
      }
    });

    const attendancePercentage =
      totalDays > 0 ? (presentDays / totalDays) * 100 : 0;

    return {
      month,
      year,
      subject: subjectId,
      summary: {
        totalDays,
        presentDays,
        absentDays,
        lateDays,
        halfDays,
        excusedDays,
        attendancePercentage: parseFloat(attendancePercentage.toFixed(2)),
      },
      dailyRecords,
    };
  }

  async getYearlyReport(studentId: string, year: number, subjectId?: string, context?: TenantContext) {
    if (!Number.isInteger(+year) || +year < 2000 || +year > 2100) throw new BadRequestException('Choose a valid year');
    const startDate = new Date(Date.UTC(+year, 0, 1));
    const endDate = new Date(Date.UTC(+year + 1, 0, 1) - 1);

    const filter: any = {
      'records.student': new Types.ObjectId(studentId),
      date: { $gte: startDate, $lte: endDate },
    };

    if (subjectId) {
      filter.subject = new Types.ObjectId(subjectId);
    }

    const attendanceModel = await this.getAttendanceModel(context);

    const attendanceRecords = await attendanceModel
      .find(filter)
      .populate('subject', 'name code')
      .exec();

    const monthlyData = Array.from({ length: 12 }, (_, i) => ({
      month: i + 1,
      totalDays: 0,
      presentDays: 0,
      absentDays: 0,
      lateDays: 0,
      halfDays: 0,
      excusedDays: 0,
      attendancePercentage: 0,
    }));

    let yearTotalDays = 0;
    let yearPresentDays = 0;
    let yearAbsentDays = 0;
    let yearLateDays = 0;
    let yearHalfDays = 0;
    let yearExcusedDays = 0;

    attendanceRecords.forEach((record) => {
      const studentRecord = record.records.find(
        (r) => r.student.toString() === studentId,
      );

      if (studentRecord) {
        const monthIndex = new Date(record.date).getUTCMonth();
        const monthData = monthlyData[monthIndex];

        monthData.totalDays++;
        yearTotalDays++;

        switch (studentRecord.status) {
          case AttendanceStatus.PRESENT:
            monthData.presentDays++;
            yearPresentDays++;
            break;
          case AttendanceStatus.ABSENT:
            monthData.absentDays++;
            yearAbsentDays++;
            break;
          case AttendanceStatus.LATE:
            monthData.lateDays++;
            monthData.presentDays++;
            yearLateDays++;
            yearPresentDays++;
            break;
          case AttendanceStatus.HALF_DAY:
            monthData.halfDays++;
            monthData.presentDays += 0.5;
            yearHalfDays++;
            yearPresentDays += 0.5;
            break;
          case AttendanceStatus.EXCUSED:
            monthData.excusedDays++;
            yearExcusedDays++;
            break;
        }
      }
    });

    monthlyData.forEach((month) => {
      month.attendancePercentage =
        month.totalDays > 0
          ? parseFloat(((month.presentDays / month.totalDays) * 100).toFixed(2))
          : 0;
    });

    const yearAttendancePercentage =
      yearTotalDays > 0 ? (yearPresentDays / yearTotalDays) * 100 : 0;

    return {
      year,
      subject: subjectId,
      summary: {
        totalDays: yearTotalDays,
        presentDays: yearPresentDays,
        absentDays: yearAbsentDays,
        lateDays: yearLateDays,
        halfDays: yearHalfDays,
        excusedDays: yearExcusedDays,
        attendancePercentage: parseFloat(yearAttendancePercentage.toFixed(2)),
      },
      monthlyData,
    };
  }

  /**
   * Get daily attendance summary for dashboard chart
   * Returns attendance counts for each day in the date range
   */
  async getDailySummary(
    schoolId: string,
    fromDate: string,
    toDate: string,
    classId?: string,
    section?: string,
    context?: TenantContext,
  ) {
    const attendanceModel = await this.getAttendanceModel(context);

    const startDate = schoolDay(fromDate);
    const lastDay = schoolDay(toDate);
    if (!startDate || !lastDay) throw new BadRequestException('Choose valid from and to dates');
    const endDate = endOfSchoolDay(lastDay);

    // Build base filter
    const baseFilter: any = {
      date: { $gte: startDate, $lte: endDate },
    };
    
    if (!context?.isTenantUser && schoolId) {
      baseFilter.school = new Types.ObjectId(schoolId);
    }

    // Add class filter if provided
    if (classId) {
      baseFilter.class = new Types.ObjectId(classId);
    }

    // Add section filter if provided
    if (section) {
      baseFilter.section = section;
    }

    const timezone = 'UTC';   // school days are stored as the calendar date at 00:00 UTC

    // Aggregate attendance by date - unwind records array to count individual student statuses
    const dailyStats = await attendanceModel.aggregate([
      { $match: baseFilter },
      // Unwind the records array to get individual student attendance
      { $unwind: '$records' },
      {
        $group: {
          _id: {
            $dateToString: {
              format: '%Y-%m-%d',
              date: '$date',
              timezone,
            },
          },
          present: {
            $sum: {
              $cond: [
                { $in: ['$records.status', [AttendanceStatus.PRESENT, AttendanceStatus.LATE]] },
                1,
                0,
              ],
            },
          },
          absent: {
            $sum: {
              $cond: [{ $eq: ['$records.status', AttendanceStatus.ABSENT] }, 1, 0],
            },
          },
          late: {
            $sum: {
              $cond: [{ $eq: ['$records.status', AttendanceStatus.LATE] }, 1, 0],
            },
          },
          halfDay: {
            $sum: {
              $cond: [{ $eq: ['$records.status', AttendanceStatus.HALF_DAY] }, 1, 0],
            },
          },
          excused: {
            $sum: {
              $cond: [{ $eq: ['$records.status', AttendanceStatus.EXCUSED] }, 1, 0],
            },
          },
          total: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]);

    // Transform to desired format
    const data = dailyStats.map((day) => ({
      date: day._id,
      present: day.present,
      absent: day.absent,
      late: day.late,
      halfDay: day.halfDay,
      excused: day.excused,
      total: day.total,
      presentPercentage: day.total > 0 ? parseFloat(((day.present / day.total) * 100).toFixed(1)) : 0,
    }));

    return {
      success: true,
      data,
      meta: {
        fromDate,
        toDate,
        totalDays: data.length,
      },
    };
  }
}
