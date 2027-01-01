import { schoolEvents, STUDENT_PLACED } from '../../common/utils/school-events';
import { currentSchoolCode } from '../../database/tenant-context';
import { moveToNextYear } from '../../database/year-moves';
import {
  Injectable,
  NotFoundException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  Student,
  StudentDocument,
} from '../../database/schemas/student.schema';
import { CreateStudentDto } from './dto/create-student.dto';
import { UpdateStudentDto } from './dto/update-student.dto';
import { AssignClassDto } from './dto/assign-class.dto';
import { QueryStudentDto } from './dto/query-student.dto';
import { StudentStatus } from '../../common/enums/student-status.enum';
import { AppAccessService } from '../app-access/app-access.service';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import {
  StudentAction,
  StudentActionDto,
  BulkStudentActionDto,
  STUDENT_ACTION_OPTIONS,
} from './dto/student-action.dto';
import { EnrollmentStatus } from '../../database/schemas/enrollment.schema';
import {
  AuditLog,
  AuditLogDocument,
  AuditAction,
} from '../../database/schemas/audit-log.schema';
import { guardianToParent } from '../parents/guardian-link';
import { backfillEnrollments, IN_CLASS } from '../../database/enrollment-sync';

export interface TenantContext {
  schoolId?: string;
  schoolCode?: string;
  isTenantUser?: boolean;
}

@Injectable()
export class StudentsService {
  private readonly logger = new Logger(StudentsService.name);

  constructor(
    @InjectModel(Student.name) private studentModel: Model<StudentDocument>,
    @InjectModel(AuditLog.name) private auditLogModel: Model<AuditLogDocument>,
    private tenantDatabaseService: TenantDatabaseService,
    private appAccess: AppAccessService,
  ) {}

  /** Student model of the signed-in school (falls back to the main database). */
  private async studentModelOf(): Promise<Model<StudentDocument>> {
    const code = currentSchoolCode();
    return code ? this.tenantDatabaseService.getTenantModel<StudentDocument>(code, 'Student') : this.studentModel;
  }


  /** AuditLog model of the signed-in school (falls back to the main database). */
  private async auditLogModelOf(): Promise<Model<AuditLogDocument>> {
    const code = currentSchoolCode();
    return code ? this.tenantDatabaseService.getTenantModel<AuditLogDocument>(code, 'AuditLog') : this.auditLogModel;
  }


  private async logActivity(
    action: AuditAction,
    resourceId: string,
    description: string,
    schoolId: string,
    userId: string,
    context?: TenantContext,
    previousData?: any,
    newData?: any,
  ) {
    try {
      const logData = {
        school: new Types.ObjectId(schoolId),
        user: new Types.ObjectId(userId),
        action,
        resource: 'Student',
        resourceId: new Types.ObjectId(resourceId),
        description,
        previousData,
        newData,
      };

      if (context?.isTenantUser && context?.schoolCode) {
        const auditModel = await this.tenantDatabaseService.getTenantModel(
          context.schoolCode,
          'AuditLog',
        );
        await auditModel.create(logData);
      } else {
        await (await this.auditLogModelOf()).create(logData);
      }
    } catch (error) {
      this.logger.error('Failed to log activity', error.stack);
    }
  }

  private async getStudentModel(
    context?: TenantContext,
  ): Promise<Model<StudentDocument>> {
    if (context?.isTenantUser && context?.schoolCode) {
      return this.tenantDatabaseService.getTenantModel<StudentDocument>(
        context.schoolCode,
        'Student',
      );
    }
    return (await this.studentModelOf());
  }

  /**
   * Rules the form alone cannot guarantee: a birth date in the past (and at least 2 years ago),
   * and a section that really exists in the chosen class.
   */
  private async checkStudentFacts(dto: any, context?: TenantContext, existing?: any): Promise<void> {
    if (dto.dateOfBirth) {
      const d = new Date(dto.dateOfBirth);
      if (isNaN(+d)) throw new BadRequestException('Enter a valid date of birth.');
      const twoYearsAgo = new Date(); twoYearsAgo.setFullYear(twoYearsAgo.getFullYear() - 2);
      if (d > new Date()) throw new BadRequestException('Date of birth cannot be in the future.');
      if (d > twoYearsAgo) throw new BadRequestException('A student must be at least 2 years old. Check the date of birth.');
      if (d.getFullYear() < 1900) throw new BadRequestException('Check the date of birth: the year looks wrong.');
    }
    const classId = dto.currentClass || existing?.currentClass;
    const section = dto.currentSection !== undefined ? dto.currentSection : (dto.currentClass ? existing?.currentSection : undefined);
    if (classId && section && (dto.currentSection !== undefined || dto.currentClass) && Types.ObjectId.isValid(String(classId))) {
      const code = context?.schoolCode || currentSchoolCode();
      if (code) {
        const Cls = await this.tenantDatabaseService.getTenantModel<any>(code, 'Class');
        const c: any = await Cls.findById(classId).select('name sections.name').lean();
        if (!c) throw new BadRequestException('Choose a class from the list.');
        const names = (c.sections || []).map((x: any) => String(x.name));
        if (names.length && !names.includes(String(section))) {
          throw new BadRequestException(`${c.name} has no section "${section}". Choose ${names.join(', ')}.`);
        }
      }
    }
  }

  async create(
    createStudentDto: CreateStudentDto,
    schoolId: string,
    context?: TenantContext,
    userId?: string,
  ): Promise<Student> {
    const model = await this.getStudentModel(context);
    await this.checkStudentFacts(createStudentDto, context);

    if (!createStudentDto.admissionNumber) {
      createStudentDto.admissionNumber = await this.generateAdmissionNumber(
        schoolId,
        context,
      );
    }

    const filter: any = { admissionNumber: createStudentDto.admissionNumber };
    if (!context?.isTenantUser) {
      filter.school = new Types.ObjectId(schoolId);
    }

    const existing = await model.findOne(filter);

    if (existing) {
      throw new BadRequestException('Admission number already exists');
    }

    const { login, ...details } = createStudentDto as any;
    const contactEmail = details.contact?.email || details.email;
    if (login) await this.appAccess.precheck(context?.schoolCode as string, login, contactEmail);
    if (details.email && !details.contact?.email) details.contact = { ...(details.contact || {}), email: details.email };

    const studentData: any = {
      ...details,
      school: new Types.ObjectId(schoolId),
    };
    if (createStudentDto.currentClass) {
      studentData.currentClass = new Types.ObjectId(
        createStudentDto.currentClass,
      );
    }
    if (createStudentDto.currentAcademicYear) {
      studentData.currentAcademicYear = new Types.ObjectId(
        createStudentDto.currentAcademicYear,
      );
    }

    const student = new model(studentData);
    const saved = await student.save();

    // The guardian typed on the admission form becomes a parent linked to this student,
    // so the school can always see and call the family from the student's page.
    if (context?.schoolCode && (saved as any).guardianPhone) {
      try {
        const P = await this.tenantDatabaseService.getTenantModel<any>(context.schoolCode, 'Parent');
        await guardianToParent(P, model as any, saved.toObject(), schoolId);
      } catch (e: any) {
        this.logger?.warn?.(`Could not link guardian for ${saved._id}: ${e?.message}`);
      }
    }

    if (login && context?.schoolCode) {
      const r = await this.appAccess.set(context.schoolCode, 'student', String(saved._id), { email: login.email || contactEmail, password: login.password });
      (saved as any).user = (r.login as any)?.userId;
    }

    // Log activity
    if (userId) {
      await this.logActivity(
        AuditAction.CREATE,
        saved._id.toString(),
        `Student ${createStudentDto.firstName} ${createStudentDto.lastName} registered`,
        schoolId,
        userId,
        context,
        null,
        { firstName: createStudentDto.firstName, lastName: createStudentDto.lastName, admissionNumber: createStudentDto.admissionNumber },
      );
    }
    // their class's fee plan adds the bill now (not at the next hourly run)
    { const code = context?.schoolCode || currentSchoolCode(); if (code && (saved as any)?.currentClass) schoolEvents.emit(STUDENT_PLACED, { schoolCode: code, studentId: String((saved as any)._id) }); }

    return saved;
  }

  async findAll(
    schoolId: string,
    filters: QueryStudentDto,
    context?: TenantContext,
  ) {
    const model = await this.getStudentModel(context);
    const query: any = {};

    if (!context?.isTenantUser) {
      query.school = new Types.ObjectId(schoolId);
    }

    if (filters.classId) {
      query.currentClass = new Types.ObjectId(filters.classId);
    }

    if (filters.section) {
      query.currentSection = filters.section;
    }

    if (filters.status) {
      query.status = filters.status;
    }

    // A year was chosen: use that year's enrollments (who was in which class and section that year).
    let placement: Map<string, { class: any; section: string; status: string }> | null = null;
    if (filters.academicYearId) {
      const yearId = new Types.ObjectId(filters.academicYearId);
      const Enrollment = context?.schoolCode
        ? await this.tenantDatabaseService.getTenantModel<any>(context.schoolCode, 'Enrollment')
        : null;
      if (Enrollment) {
        await backfillEnrollments(model.db).catch(() => undefined);
        const eq: any = { academicYear: yearId, status: { $in: IN_CLASS } };
        if (filters.noClass === 'yes') {
          // active students with no class in this year (e.g. not promoted into a new year yet)
          const placed = await Enrollment.distinct('student', { academicYear: yearId, status: { $in: IN_CLASS } });
          query._id = { $nin: placed };
          if (!filters.status) query.status = 'active';
        } else {
          // one place per student: the active enrollment, else the latest (a section change leaves an older record)
          const rows: any[] = await Enrollment.find(eq).select('student class section status updatedAt').lean();
          rows.sort((a, b) => (a.status === 'active' ? 1 : 0) - (b.status === 'active' ? 1 : 0) || new Date(a.updatedAt || 0).getTime() - new Date(b.updatedAt || 0).getTime());
          placement = new Map(rows.map(r => [String(r.student), { class: r.class, section: r.section || '', status: r.status }]));
          for (const [sid, p] of [...placement]) {
            if ((filters.classId && String(p.class) !== filters.classId) || (filters.section && p.section !== filters.section)) placement.delete(sid);
          }
          query._id = { $in: [...placement.keys()].map(i => new Types.ObjectId(i)) };
        }
        delete query.currentClass; delete query.currentSection;
      } else {
        query.currentAcademicYear = yearId;
      }
    }

    if (filters.gender) query.gender = filters.gender;
    if (filters.transport === 'yes') query['transportInfo.usesTransport'] = true;
    if (filters.transport === 'no') query['transportInfo.usesTransport'] = { $ne: true };
    if (filters.noClass === 'yes' && !filters.academicYearId) query.currentClass = { $in: [null] };

    if (filters.search) {
      // every word must match somewhere ("aarav sharma", "A-0123", "98450")
      const terms = String(filters.search).trim().split(/\s+/).filter(Boolean).slice(0, 5)
        .map(t => new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
      if (terms.length) {
        query.$and = terms.map(r => ({ $or: [{ firstName: r }, { lastName: r }, { admissionNumber: r }, { rollNumber: r }, { phone: r }, { email: r }, { 'contact.phone': r }, { 'contact.email': r }, { guardianPhone: r }, { 'emergencyContact.phone': r }] }));
      }
    }

    // "Not placed" list: why each student has no class (new / not moved up / placed only for a later year), with counts
    let notPlacedNotes: Map<string, { kind: string; text: string }> | null = null;
    let notPlacedKinds: Record<string, number> | undefined;
    if (filters.noClass === 'yes' && filters.academicYearId && context?.schoolCode) {
      const all = await model.find(query).distinct('_id');
      notPlacedNotes = await this.classifyNotPlaced(context.schoolCode, filters.academicYearId, all);
      notPlacedKinds = { new: 0, earlier: 0, later: 0 };
      for (const n of notPlacedNotes.values()) notPlacedKinds[n.kind]++;
      if ((filters as any).notPlacedKind) {
        query._id = { $in: all.filter((id: any) => notPlacedNotes!.get(String(id))?.kind === (filters as any).notPlacedKind) };
      }
    }

    const page = filters.page || 1;
    const limit = filters.limit || 20;
    const skip = (page - 1) * limit;
    const dir = filters.sortOrder === 'desc' ? -1 : 1;
    const sortMap: Record<string, any> = {
      name: { firstName: dir, lastName: dir }, firstName: { firstName: dir, lastName: dir }, lastName: { lastName: dir, firstName: dir },
      admissionNumber: { admissionNumber: dir }, rollNumber: { currentClass: 1, currentSection: 1, rollNumber: dir },
      class: { currentClass: dir, currentSection: dir, firstName: 1 }, currentClass: { currentClass: dir, currentSection: dir, firstName: 1 },
      createdAt: { createdAt: dir }, status: { status: dir, firstName: 1 },
    };
    const sort = { ...(sortMap[filters.sortBy || 'name'] || sortMap.name), _id: 1 };

    const [students, total] = await Promise.all([
      model
        .find(query)
        .populate('currentClass', 'name grade')
        .populate('parents', 'firstName lastName phone relationship')
        .sort(sort)
        .skip(skip)
        .limit(limit)
        .collation({ locale: 'en', numericOrdering: true }),
      model.countDocuments(query),
    ]);

    // show where each student was in the chosen year, not where they are today
    let data: any[] = students;
    if (placement) {
      const ClassModel = context?.schoolCode ? await this.tenantDatabaseService.getTenantModel<any>(context.schoolCode, 'Class') : null;
      const ids = [...new Set([...placement.values()].map(p => String(p.class)))].filter(Boolean);
      const classes: any[] = ClassModel && ids.length ? await ClassModel.find({ _id: { $in: ids.map(i => new Types.ObjectId(i)) } }).select('name grade').lean() : [];
      const cBy = new Map(classes.map(c => [String(c._id), c]));
      data = students.map((st: any) => {
        const o = typeof st.toObject === 'function' ? st.toObject() : st;
        const p = placement!.get(String(o._id));
        if (!p) return o;
        return { ...o, currentClass: cBy.get(String(p.class)) || o.currentClass, currentSection: p.section, yearStatus: p.status };
      });
    }

    if (notPlacedNotes) data = data.map((r: any) => { const o = typeof r.toObject === 'function' ? r.toObject() : r; return { ...o, notPlaced: notPlacedNotes!.get(String(o._id)) }; });

    return {
      data,
      items: data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      pages: Math.ceil(total / limit),
      ...(notPlacedKinds ? { notPlacedKinds } : {}),
    };
  }

  /** For students with no class in a year: new, not moved up from an earlier year, or placed only for a later year. */
  private async classifyNotPlaced(code: string, yearId: string, studentIds: any[]): Promise<Map<string, { kind: string; text: string }>> {
    const [E, Y, C] = await Promise.all(['Enrollment', 'AcademicYear', 'Class'].map(n => this.tenantDatabaseService.getTenantModel<any>(code, n)));
    const years: any[] = await Y.find({}).select('name startDate').lean();
    const yBy = new Map(years.map(y => [String(y._id), y]));
    const year = yBy.get(String(yearId));
    const ids = studentIds.map(i => (i instanceof Types.ObjectId ? i : new Types.ObjectId(String(i))));
    const places: any[] = await E.find({ student: { $in: ids }, academicYear: { $ne: new Types.ObjectId(yearId) }, status: { $in: ['active', 'promoted', 'retained', 'passed', 'failed', 'completed'] } }).select('student academicYear class section status').lean();
    const cls: any[] = await C.find({ _id: { $in: [...new Set(places.map(p => String(p.class)))].map(i => new Types.ObjectId(i)) } }).select('name').lean();
    const cBy = new Map(cls.map(c => [String(c._id), c.name]));
    const byStudent = new Map<string, any[]>();
    for (const p of places) if (yBy.get(String(p.academicYear))) { const k = String(p.student); byStudent.set(k, [...(byStudent.get(k) || []), p]); }
    const start = (p: any) => +new Date(yBy.get(String(p.academicYear)).startDate);
    const at = (p: any) => `${cBy.get(String(p.class)) || 'a class'}${p.section ? ' ' + p.section : ''}`;
    const out = new Map<string, { kind: string; text: string }>();
    for (const id of ids) {
      const mine = byStudent.get(String(id)) || [];
      const ys = year ? +new Date(year.startDate) : 0;
      const later = mine.filter(p => year && start(p) > ys && p.status === 'active').sort((a, b) => start(a) - start(b))[0];
      const earlier = mine.filter(p => year && start(p) < ys).sort((a, b) => start(b) - start(a))[0];
      if (later) out.set(String(id), { kind: 'later', text: `Placed only for ${yBy.get(String(later.academicYear)).name} (${at(later)})` });
      else if (earlier) out.set(String(id), { kind: 'earlier', text: `Was in ${at(earlier)} in ${yBy.get(String(earlier.academicYear)).name}; not moved up yet` });
      else out.set(String(id), { kind: 'new', text: 'New student, never placed in a class' });
    }
    return out;
  }

  async findById(
    id: string,
    schoolId: string,
    context?: TenantContext,
  ): Promise<Student> {
    const model = await this.getStudentModel(context);
    const filter: any = { _id: id };
    if (!context?.isTenantUser) {
      filter.school = new Types.ObjectId(schoolId);
    }

    const student = await model
      .findOne(filter)
      .populate('currentClass')
      .populate('currentAcademicYear')
      .populate('parents')
      .populate('user', '-password');

    if (!student) {
      throw new NotFoundException('Student not found');
    }

    return student;
  }

  async findByAdmissionNumber(
    admissionNumber: string,
    schoolId: string,
    context?: TenantContext,
  ): Promise<Student> {
    const model = await this.getStudentModel(context);
    const filter: any = { admissionNumber };
    if (!context?.isTenantUser) {
      filter.school = new Types.ObjectId(schoolId);
    }

    const student = await model.findOne(filter);

    if (!student) {
      throw new NotFoundException('Student not found');
    }

    return student;
  }

  async update(
    id: string,
    updateStudentDto: UpdateStudentDto,
    schoolId: string,
    context?: TenantContext,
    userId?: string,
  ): Promise<Student> {
    const model = await this.getStudentModel(context);
    const filter: any = { _id: id };
    if (!context?.isTenantUser) {
      filter.school = new Types.ObjectId(schoolId);
    }

    // Get previous data for audit log
    const previousStudent = await model.findOne(filter).lean();
    await this.checkStudentFacts(updateStudentDto, context, previousStudent);

    const updateData: Record<string, any> = { ...updateStudentDto };
    if (updateStudentDto.currentClass) {
      updateData.currentClass = new Types.ObjectId(
        updateStudentDto.currentClass,
      );
    }
    if (updateStudentDto.currentAcademicYear) {
      updateData.currentAcademicYear = new Types.ObjectId(
        updateStudentDto.currentAcademicYear,
      );
    }
    if (schoolId) {
      updateData.school = new Types.ObjectId(schoolId);
    }

    const student = await model.findOneAndUpdate(
      filter,
      { $set: updateData },
      { new: true },
    );

    if (!student) {
      throw new NotFoundException('Student not found');
    }

    // Log activity
    if (userId) {
      await this.logActivity(
        AuditAction.UPDATE,
        id,
        `Student ${student.firstName} ${student.lastName} updated`,
        schoolId,
        userId,
        context,
        previousStudent,
        updateStudentDto,
      );
    }

    if (student && (updateStudentDto.currentClass || updateStudentDto.currentSection !== undefined)) { const code = context?.schoolCode || currentSchoolCode(); if (code) schoolEvents.emit(STUDENT_PLACED, { schoolCode: code, studentId: id }); }
    // keep the student's sign-in record in step (name shown in Users and in the app)
    if (student && (updateStudentDto.firstName !== undefined || updateStudentDto.lastName !== undefined)) {
      const code = context?.schoolCode || currentSchoolCode();
      if (code) {
        const sync: any = {}; if (updateStudentDto.firstName !== undefined) sync.firstName = updateStudentDto.firstName; if (updateStudentDto.lastName !== undefined) sync.lastName = updateStudentDto.lastName;
        const U = await this.tenantDatabaseService.getTenantModel<any>(code, 'User');
        const or: any[] = [{ profile: (student as any)._id, role: 'student' }]; if ((student as any).user) or.push({ _id: (student as any).user });
        await U.updateMany({ $or: or }, { $set: sync }).catch(() => undefined);
      }
    }
    return student;
  }

  async remove(
    id: string,
    schoolId: string,
    context?: TenantContext,
    userId?: string,
  ): Promise<any> {
    // A student added by mistake (no attendance, marks, bills, tests or achievements yet) is removed completely,
    // with their class place and app login. Anyone with school history is kept and marked inactive instead.
    const code = context?.schoolCode || currentSchoolCode();
    if (code && Types.ObjectId.isValid(id)) {
      const M = (n: string) => this.tenantDatabaseService.getTenantModel<any>(code, n);
      const sid = new Types.ObjectId(id);
      const [Student, Attendance, Result, Fee, TestAttempt, Achievement, Enrollment, User, Parent, FeeAdjustment] =
        await Promise.all(['Student', 'Attendance', 'Result', 'Fee', 'TestAttempt', 'Achievement', 'Enrollment', 'User', 'Parent', 'FeeAdjustment'].map(M));
      const st: any = await Student.findById(sid).lean();
      if (!st) throw new NotFoundException('Student not found');
      const [att, res, fee, tests, ach] = await Promise.all([
        Attendance.countDocuments({ 'records.student': sid }), Result.countDocuments({ student: sid }),
        Fee.countDocuments({ student: sid, $or: [{ paidAmount: { $gt: 0 } }, { 'payments.0': { $exists: true } }] }), TestAttempt.countDocuments({ student: sid }), Achievement.countDocuments({ student: sid }),
      ]);
      // a waiting or finished transfer is part of the record; a cancelled one is not
      const Transfer = await M('Transfer');
      const liveTransfers = await Transfer.countDocuments({ student: sid, status: { $ne: 'cancelled' } }).catch(() => 0);
      const history = att + res + fee + tests + ach + liveTransfers;
      if (history === 0) {
        await Promise.all([
          Fee.deleteMany({ student: sid }),   // only bills nobody paid (any payment keeps the student, above)
          FeeAdjustment.deleteMany({ student: sid }),
          Enrollment.deleteMany({ student: sid }),
          User.deleteMany(st.user ? { $or: [{ _id: st.user }, { profile: sid, role: 'student' }] } : { profile: sid, role: 'student' }),
          Parent.updateMany({ children: sid }, { $pull: { children: sid } } as any),
          Transfer.deleteMany({ student: sid, status: 'cancelled' }).catch(() => undefined),
          M('FeeActivity').then((A: any) => A.deleteMany({ student: sid })).catch(() => undefined),   // nothing was paid, so no money history to keep
          // off any bus route (routes live in the main database)
          ((this.studentModel as any).db?.models?.['Transport']?.updateMany({ 'assignedStudents.student': sid }, { $pull: { assignedStudents: { student: sid } } }) ?? Promise.resolve()).catch?.(() => undefined),
        ]);
        await Student.deleteOne({ _id: sid });
        if (userId) await this.logActivity(AuditAction.DELETE, id, `Removed student ${st.firstName} ${st.lastName || ''}`.trim(), schoolId, userId, context).catch(() => undefined);
        return { deleted: true, message: `${st.firstName} ${st.lastName || ''} was removed.`.replace(/\s+\./, '.') };
      }
      const kept = await this.updateStatus(id, StudentStatus.INACTIVE, schoolId, context, userId, true);
      const parts = [att && 'attendance', res && 'marks', fee && 'payments', tests && 'online tests', ach && 'achievements', liveTransfers && 'a transfer'].filter(Boolean).join(', ');
      return { ...(kept as any).toObject?.() ?? kept, deleted: false, message: `Kept as inactive because the student already has ${parts}. Their records stay for reports.` };
    }
    return this.updateStatus(id, StudentStatus.INACTIVE, schoolId, context, userId, true);
  }

  async updateStatus(
    id: string,
    status: StudentStatus,
    schoolId: string,
    context?: TenantContext,
    userId?: string,
    isDelete?: boolean,
  ): Promise<Student> {
    const model = await this.getStudentModel(context);
    const filter: any = { _id: id };
    if (!context?.isTenantUser) {
      filter.school = new Types.ObjectId(schoolId);
    }

    const student = await model.findOneAndUpdate(
      filter,
      { $set: { status } },
      { new: true },
    );

    if (!student) {
      throw new NotFoundException('Student not found');
    }

    // Log activity
    if (userId) {
      await this.logActivity(
        isDelete ? AuditAction.DELETE : AuditAction.UPDATE,
        id,
        isDelete
          ? `Student ${student.firstName} ${student.lastName} deactivated`
          : `Student ${student.firstName} ${student.lastName} status changed to ${status}`,
        schoolId,
        userId,
        context,
      );
    }

    return student;
  }

  async assignClass(
    studentId: string,
    assignClassDto: AssignClassDto,
    schoolId: string,
    context?: TenantContext,
  ): Promise<Student> {
    const model = await this.getStudentModel(context);
    const filter: any = { _id: studentId };
    if (!context?.isTenantUser) {
      filter.school = new Types.ObjectId(schoolId);
    }

    const student = await model.findOneAndUpdate(
      filter,
      {
        $set: {
          currentClass: new Types.ObjectId(assignClassDto.classId),
          currentSection: assignClassDto.section,
          rollNumber: assignClassDto.rollNumber,
          currentAcademicYear: new Types.ObjectId(
            assignClassDto.academicYearId,
          ),
        },
      },
      { new: true },
    );

    if (!student) {
      throw new NotFoundException('Student not found');
    }

    { const code = context?.schoolCode || currentSchoolCode(); if (code) schoolEvents.emit(STUDENT_PLACED, { schoolCode: code, studentId }); }
    return student;
  }

  async getStatistics(schoolId: string, context?: TenantContext) {
    const model = await this.getStudentModel(context);
    const baseFilter: any = {};
    if (!context?.isTenantUser) {
      baseFilter.school = new Types.ObjectId(schoolId);
    }

    const total = await model.countDocuments(baseFilter);
    const active = await model.countDocuments({
      ...baseFilter,
      status: StudentStatus.ACTIVE,
    });

    const matchFilter: any = {};
    if (!context?.isTenantUser) {
      matchFilter.school = new Types.ObjectId(schoolId);
    }

    const statusWise = await model.aggregate([
      { $match: matchFilter },
      {
        $group: {
          _id: '$status',
          count: { $sum: 1 },
        },
      },
    ]);

    const genderWise = await model.aggregate([
      {
        $match: {
          ...matchFilter,
          status: StudentStatus.ACTIVE,
        },
      },
      {
        $group: {
          _id: '$gender',
          count: { $sum: 1 },
        },
      },
    ]);

    const classWise = await model.aggregate([
      {
        $match: {
          ...matchFilter,
          status: StudentStatus.ACTIVE,
        },
      },
      {
        $group: {
          _id: '$currentClass',
          count: { $sum: 1 },
        },
      },
      {
        $lookup: {
          from: 'classes',
          localField: '_id',
          foreignField: '_id',
          as: 'classInfo',
        },
      },
      {
        $unwind: { path: '$classInfo', preserveNullAndEmptyArrays: true },
      },
      {
        $project: {
          _id: 1,
          count: 1,
          className: '$classInfo.name',
          grade: '$classInfo.grade',
        },
      },
    ]);

    return {
      total,
      active,
      statusWise,
      genderWise,
      classWise,
    };
  }

  async bulkImport(
    students: CreateStudentDto[],
    schoolId: string,
    context?: TenantContext,
  ): Promise<{ success: number; failed: number; errors: any[] }> {
    const results = {
      success: 0,
      failed: 0,
      errors: [],
    };

    for (const studentDto of students) {
      try {
        await this.create(studentDto, schoolId, context);
        results.success++;
      } catch (error) {
        results.failed++;
        results.errors.push({
          student: studentDto,
          error: error.message,
        });
      }
    }

    return results;
  }

  async getAcademicHistory(
    studentId: string,
    schoolId: string,
    context?: TenantContext,
  ) {
    const model = await this.getStudentModel(context);
    const filter: any = { _id: studentId };
    if (!context?.isTenantUser) {
      filter.school = new Types.ObjectId(schoolId);
    }

    const student = await model
      .findOne(filter)
      .select('academicHistory firstName lastName admissionNumber')
      .lean();

    if (!student) {
      throw new NotFoundException('Student not found');
    }

    return {
      student: {
        id: student._id,
        firstName: student.firstName,
        lastName: student.lastName,
        admissionNumber: student.admissionNumber,
      },
      academicHistory: student.academicHistory || [],
    };
  }

  async getTransferHistory(
    studentId: string,
    schoolId: string,
    context?: TenantContext,
  ) {
    const model = await this.getStudentModel(context);
    const filter: any = { _id: studentId };
    if (!context?.isTenantUser) {
      filter.school = new Types.ObjectId(schoolId);
    }

    const student = await model
      .findOne(filter)
      .select('transferHistory firstName lastName admissionNumber')
      .lean();

    if (!student) {
      throw new NotFoundException('Student not found');
    }

    return {
      student: {
        id: student._id,
        firstName: student.firstName,
        lastName: student.lastName,
        admissionNumber: student.admissionNumber,
      },
      transferHistory: student.transferHistory || [],
    };
  }

  async addAcademicHistory(
    studentId: string,
    historyEntry: {
      academicYear: Types.ObjectId;
      class: Types.ObjectId;
      section: Types.ObjectId;
      rollNumber: string;
      result: string;
      percentage: number;
      rank: number;
      remarks: string;
    },
    context?: TenantContext,
  ): Promise<Student> {
    const model = await this.getStudentModel(context);
    return model.findByIdAndUpdate(
      studentId,
      { $push: { academicHistory: historyEntry } },
      { new: true },
    );
  }

  async addTransferHistory(
    studentId: string,
    transferEntry: {
      type: string;
      date: Date;
      fromSchool: string;
      toSchool: string;
      reason: string;
      transferCertificateNumber: string;
      remarks: string;
    },
    context?: TenantContext,
  ): Promise<Student> {
    const model = await this.getStudentModel(context);
    return model.findByIdAndUpdate(
      studentId,
      { $push: { transferHistory: transferEntry } },
      { new: true },
    );
  }

  private async generateAdmissionNumber(
    schoolId: string,
    context?: TenantContext,
  ): Promise<string> {
    const model = await this.getStudentModel(context);
    const currentYear = new Date().getFullYear();
    const prefix = `ADM${currentYear}`;

    const filter: any = { admissionNumber: { $regex: `^${prefix}` } };
    if (!context?.isTenantUser) {
      filter.school = new Types.ObjectId(schoolId);
    }

    const lastStudent = await model
      .findOne(filter)
      .sort({ admissionNumber: -1 })
      .select('admissionNumber')
      .lean();

    let nextNumber = 1;
    if (lastStudent && lastStudent.admissionNumber) {
      const lastNumber = parseInt(
        lastStudent.admissionNumber.replace(prefix, ''),
        10,
      );
      if (!isNaN(lastNumber)) {
        nextNumber = lastNumber + 1;
      }
    }

    return `${prefix}${String(nextNumber).padStart(5, '0')}`;
  }

  /**
   * Get available student action options filtered by student status
   */
  getActionOptions(studentStatus?: string) {
    if (!studentStatus) {
      return { data: STUDENT_ACTION_OPTIONS };
    }
    
    const filteredOptions = STUDENT_ACTION_OPTIONS.filter(option =>
      option.applicableStatuses.includes(studentStatus)
    );
    
    return { data: filteredOptions };
  }

  /**
   * Perform an action on a student (promote, fail, transfer, etc.)
   */
  async performAction(
    studentId: string,
    dto: StudentActionDto,
    schoolId: string,
    performedBy: string,
    context?: TenantContext,
  ) {
    const studentModel = await this.getStudentModel(context);
    
    const student = await studentModel.findById(studentId);
    if (!student) {
      throw new NotFoundException('Student not found');
    }

    // Validate action is applicable for current status
    const actionOption = STUDENT_ACTION_OPTIONS.find(o => o.action === dto.action);
    if (!actionOption) {
      throw new BadRequestException(`Invalid action: ${dto.action}`);
    }
    
    if (!actionOption.applicableStatuses.includes(student.status)) {
      throw new BadRequestException(
        `Action '${dto.action}' cannot be performed on student with status '${student.status}'`
      );
    }

    // Get enrollment model for updating enrollment status
    const enrollmentModel = await this.tenantDatabaseService.getTenantModel(
      context.schoolCode,
      'Enrollment',
    );

    // Get class model if needed
    let classModel;
    if (actionOption.requiresClass) {
      classModel = await this.tenantDatabaseService.getTenantModel(
        context.schoolCode,
        'Class',
      );
    }

    const now = new Date();
    let result: any = { success: true };

    switch (dto.action) {
      case StudentAction.PROMOTE: {
        if (!dto.toClassId || !dto.toAcademicYearId) {
          throw new BadRequestException('Choose the class and the academic year to promote into');
        }
        if (!student.currentClass || !student.currentAcademicYear) throw new BadRequestException('The student has no class this year to be promoted from');
        if (String(student.currentAcademicYear) === String(dto.toAcademicYearId)) throw new BadRequestException('Promote into a different (next) academic year');
        // records the result, books next year's class; the student moves when that year becomes current
        await moveToNextYear(studentModel.db, {
          student, fromYear: student.currentAcademicYear, toYear: dto.toAcademicYearId, fromClass: student.currentClass,
          fromSection: student.currentSection, toClass: dto.toClassId, toSection: dto.toSection || student.currentSection || '',
          outcome: 'promoted', percentage: dto.percentage, remarks: dto.remarks, by: performedBy,
        });
        result.message = 'Promoted. The student moves to the new class when the new year starts.';
        break;
      }

      case StudentAction.PASS: {
        // Mark as passed without changing class
        if (student.currentAcademicYear) {
          await enrollmentModel.findOneAndUpdate(
            {
              student: student._id,
              academicYear: student.currentAcademicYear,
              status: EnrollmentStatus.ACTIVE,
            },
            {
              status: EnrollmentStatus.PASSED,
              result: 'pass',
              percentage: dto.percentage,
              rank: dto.rank,
              remarks: dto.remarks || 'Passed the academic year',
            }
          );
        }

        await studentModel.findByIdAndUpdate(studentId, {
          $push: {
            academicHistory: {
              academicYear: student.currentAcademicYear,
              class: student.currentClass,
              section: student.currentSection,
              rollNumber: student.rollNumber,
              result: 'pass',
              percentage: dto.percentage,
              rank: dto.rank,
              remarks: dto.remarks || 'Passed',
            },
          },
        });

        result.message = 'Student marked as passed';
        break;
      }

      case StudentAction.FAIL: {
        // Mark as failed
        if (student.currentAcademicYear) {
          await enrollmentModel.findOneAndUpdate(
            {
              student: student._id,
              academicYear: student.currentAcademicYear,
              status: EnrollmentStatus.ACTIVE,
            },
            {
              status: EnrollmentStatus.FAILED,
              result: 'fail',
              percentage: dto.percentage,
              rank: dto.rank,
              remarks: dto.remarks || 'Failed the academic year',
            }
          );
        }

        await studentModel.findByIdAndUpdate(studentId, {
          $push: {
            academicHistory: {
              academicYear: student.currentAcademicYear,
              class: student.currentClass,
              section: student.currentSection,
              rollNumber: student.rollNumber,
              result: 'fail',
              percentage: dto.percentage,
              rank: dto.rank,
              remarks: dto.remarks || 'Failed',
            },
          },
        });

        result.message = 'Student marked as failed';
        break;
      }

      case StudentAction.RETAIN: {
        if (!dto.toAcademicYearId) throw new BadRequestException('Choose the academic year they repeat the class in');
        if (!student.currentClass || !student.currentAcademicYear) throw new BadRequestException('The student has no class this year');
        if (String(student.currentAcademicYear) === String(dto.toAcademicYearId)) throw new BadRequestException('Choose the next academic year');
        await moveToNextYear(studentModel.db, {
          student, fromYear: student.currentAcademicYear, toYear: dto.toAcademicYearId, fromClass: student.currentClass,
          fromSection: student.currentSection, toClass: student.currentClass, toSection: dto.toSection || student.currentSection || '',
          outcome: 'retained', percentage: dto.percentage, remarks: dto.remarks || dto.reason, by: performedBy,
        });
        result.message = 'Kept back: the student repeats the same class next year.';
        break;
      }

      case StudentAction.ENROLL: {
        // Place a student who has no class yet in a year (one at a time or many selected together)
        if (!dto.toClassId || !dto.toAcademicYearId) {
          throw new BadRequestException('Choose a class and an academic year');
        }
        const who = `${student.firstName} ${student.lastName}`;
        if (!Types.ObjectId.isValid(dto.toClassId) || !Types.ObjectId.isValid(dto.toAcademicYearId)) {
          throw new BadRequestException('Choose a valid class and academic year');
        }
        const yearModel = await this.tenantDatabaseService.getTenantModel<any>(context.schoolCode, 'AcademicYear');
        const [cls, year]: any[] = await Promise.all([
          classModel.findById(dto.toClassId).lean(),
          yearModel.findById(dto.toAcademicYearId).lean(),
        ]);
        if (!cls) throw new BadRequestException('That class no longer exists');
        if (!year) throw new BadRequestException('That academic year no longer exists');
        const sectionNames: string[] = (cls.sections || []).map((x: any) => (typeof x === 'string' ? x : x?.name)).filter(Boolean);
        const section = (dto.toSection || '').trim();
        if (sectionNames.length && !sectionNames.includes(section)) {
          throw new BadRequestException(section ? `${cls.name} has no section ${section}` : `Choose a section of ${cls.name} (${sectionNames.join(', ')})`);
        }
        if (!sectionNames.length && section) throw new BadRequestException(`${cls.name} has no sections`);

        // Already placed in that year? Moving between classes is a different action, so nothing changes by accident
        const placed: any = await enrollmentModel
          .findOne({ student: student._id, academicYear: year._id, status: { $in: ['active', 'promoted', 'passed', 'failed', 'retained', 'completed'] } })
          .sort({ status: 1, createdAt: -1 }).populate('class', 'name').lean();
        if (placed && placed.status === 'active') {
          if (String(placed.class?._id || placed.class) === String(cls._id) && (placed.section || '') === section) {
            result.message = `${who} is already in ${cls.name}${section ? ' ' + section : ''}`;
            break;
          }
          throw new BadRequestException(`${who} is already in ${placed.class?.name || 'a class'}${placed.section ? ' ' + placed.section : ''} for ${year.name}. Use "Change section" or edit the student to move them.`);
        }
        if (placed) throw new BadRequestException(`${who} already finished ${year.name} (${placed.status})`);

        await enrollmentModel.findOneAndUpdate(
          { student: student._id, academicYear: year._id, status: EnrollmentStatus.ACTIVE },
          {
            $set: {
              school: student.school,
              class: cls._id,
              section,
              ...(dto.rollNumber ? { rollNumber: dto.rollNumber } : {}),
              enrolledBy: new Types.ObjectId(performedBy),
              remarks: dto.remarks,
            },
            $setOnInsert: { enrollmentDate: now },
          },
          { upsert: true },
        );

        // The student's "where now" follows, unless they sit in another year that is the school's current one
        const curYear = await yearModel.findOne({ isCurrent: true }).select('_id').lean<any>();
        const sitsInCurrent = student.currentClass && student.currentAcademicYear && curYear && String(student.currentAcademicYear) === String(curYear._id);
        if (!sitsInCurrent || String(year._id) === String(curYear?._id)) {
          await studentModel.findByIdAndUpdate(studentId, {
            currentClass: cls._id,
            currentSection: section,
            currentAcademicYear: year._id,
            ...(dto.rollNumber ? { rollNumber: dto.rollNumber } : {}),
            status: StudentStatus.ACTIVE,
          });
        }
        result.message = `${who} placed in ${cls.name}${section ? ' ' + section : ''} for ${year.name}`;
        break;
      }

      case StudentAction.CHANGE_SECTION: {
        if (!dto.toSection) {
          throw new BadRequestException('Target section is required');
        }

        // the year's record follows the student: the old section is closed ("Moved to …") and a new one starts
        await studentModel.findByIdAndUpdate(studentId, {
          currentSection: dto.toSection,
          rollNumber: dto.rollNumber || student.rollNumber,
        });
        if (dto.remarks) {
          await enrollmentModel.updateOne(
            { student: student._id, academicYear: student.currentAcademicYear, status: EnrollmentStatus.ACTIVE },
            { $set: { remarks: dto.remarks } },
          );
        }

        result.message = 'Section changed successfully';
        break;
      }

      case StudentAction.TRANSFER_OUT: {
        // One process for leaving: Transfers checks dates and dues, closes the year and issues the certificate
        throw new BadRequestException('Use Transfers to move a student to another school');
      }
      case StudentAction.WITHDRAW: {
        if (!String(dto.reason || '').trim()) throw new BadRequestException('Write why the student is leaving, so the record shows it later.');
        // Close current enrollment
        if (student.currentAcademicYear) {
          await enrollmentModel.findOneAndUpdate(
            {
              student: student._id,
              academicYear: student.currentAcademicYear,
              status: EnrollmentStatus.ACTIVE,
            },
            {
              status: EnrollmentStatus.WITHDRAWN,
              withdrawalDate: now,
              withdrawalReason: dto.reason || 'Withdrawn from school',
              remarks: dto.remarks,
            }
          );
        }

        await studentModel.findByIdAndUpdate(studentId, {
          status: StudentStatus.DROPPED,
        });

        result.message = 'Student withdrawn successfully';
        break;
      }

      case StudentAction.GRADUATE: {
        // Close current enrollment
        if (student.currentAcademicYear) {
          await enrollmentModel.findOneAndUpdate(
            {
              student: student._id,
              academicYear: student.currentAcademicYear,
              status: EnrollmentStatus.ACTIVE,
            },
            {
              status: EnrollmentStatus.COMPLETED,
              result: 'graduated',
              percentage: dto.percentage,
              rank: dto.rank,
              remarks: dto.remarks || 'Graduated',
            }
          );
        }

        // Add to academic history
        await studentModel.findByIdAndUpdate(studentId, {
          status: StudentStatus.GRADUATED,
          $push: {
            academicHistory: {
              academicYear: student.currentAcademicYear,
              class: student.currentClass,
              section: student.currentSection,
              rollNumber: student.rollNumber,
              result: 'graduated',
              percentage: dto.percentage,
              rank: dto.rank,
              remarks: dto.remarks || 'Graduated',
            },
          },
        });

        result.message = 'Student graduated successfully';
        break;
      }

      case StudentAction.SUSPEND: {
        if (!String(dto.reason || '').trim()) throw new BadRequestException('Write why the student is suspended, so the record shows it later.');
        await studentModel.findByIdAndUpdate(studentId, {
          status: StudentStatus.SUSPENDED,
        });

        result.message = 'Student suspended';
        break;
      }

      case StudentAction.REINSTATE: {
        await studentModel.findByIdAndUpdate(studentId, {
          status: StudentStatus.ACTIVE,
        });
        // a withdrawn student gets their class place for this year back
        if (student.currentAcademicYear) {
          await enrollmentModel.findOneAndUpdate(
            { student: student._id, academicYear: student.currentAcademicYear, status: EnrollmentStatus.WITHDRAWN },
            { $set: { status: EnrollmentStatus.ACTIVE }, $unset: { withdrawalDate: 1 } },
          );
        }

        result.message = 'Student reinstated';
        break;
      }

      case StudentAction.APPROVE: {
        if (!dto.toClassId || !dto.toAcademicYearId) {
          throw new BadRequestException('Class and academic year are required for approval');
        }

        // Create enrollment
        await enrollmentModel.create({
          school: student.school,
          student: student._id,
          academicYear: new Types.ObjectId(dto.toAcademicYearId),
          class: new Types.ObjectId(dto.toClassId),
          section: dto.toSection || '',
          rollNumber: dto.rollNumber || '',
          status: EnrollmentStatus.ACTIVE,
          enrollmentDate: now,
          enrolledBy: new Types.ObjectId(performedBy),
          remarks: 'Admission approved',
        });

        await studentModel.findByIdAndUpdate(studentId, {
          currentClass: new Types.ObjectId(dto.toClassId),
          currentSection: dto.toSection || '',
          currentAcademicYear: new Types.ObjectId(dto.toAcademicYearId),
          rollNumber: dto.rollNumber || '',
          status: StudentStatus.ACTIVE,
        });

        result.message = 'Student admission approved';
        break;
      }

      case StudentAction.REJECT: {
        await studentModel.findByIdAndUpdate(studentId, {
          status: StudentStatus.REJECTED,
        });

        result.message = 'Student admission rejected';
        break;
      }

      default:
        throw new BadRequestException(`Unknown action: ${dto.action}`);
    }

    // Get updated student
    const updatedStudent = await studentModel
      .findById(studentId)
      .populate('currentClass', 'name grade');

    result.data = updatedStudent;
    // placed, moved, promoted or brought back: their class's fee plan adds any bill now
    { const code = context?.schoolCode || currentSchoolCode(); if (code && ['enroll', 'change_section', 'promote', 'reinstate', 'approve', 'retain'].includes(String(dto.action))) schoolEvents.emit(STUDENT_PLACED, { schoolCode: code, studentId }); }
    return result;
  }

  /**
   * Perform bulk action on multiple students
   */
  async performBulkAction(
    dto: BulkStudentActionDto,
    schoolId: string,
    performedBy: string,
    context?: TenantContext,
  ) {
    const results = {
      total: dto.studentIds.length,
      success: 0,
      failed: 0,
      errors: [] as Array<{ studentId: string; error: string }>,
    };

    for (const studentId of dto.studentIds) {
      try {
        await this.performAction(
          studentId,
          {
            action: dto.action,
            toClassId: dto.toClassId,
            toSection: dto.toSection,
            toAcademicYearId: dto.toAcademicYearId,
            reason: dto.reason,
            remarks: dto.remarks,
          },
          schoolId,
          performedBy,
          context,
        );
        results.success++;
      } catch (error) {
        results.failed++;
        results.errors.push({
          studentId,
          error: error.message,
        });
      }
    }

    return {
      success: true,
      message: `Bulk action completed: ${results.success} succeeded, ${results.failed} failed`,
      data: results,
    };
  }
}
