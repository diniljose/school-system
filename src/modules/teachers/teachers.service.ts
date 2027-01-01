import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  Teacher,
  TeacherDocument,
} from '../../database/schemas/teacher.schema';
import {
  Subject,
  SubjectDocument,
} from '../../database/schemas/subject.schema';
import { Class, ClassDocument } from '../../database/schemas/class.schema';
import { CreateTeacherDto } from './dto/create-teacher.dto';
import { UpdateTeacherDto } from './dto/update-teacher.dto';
import { QueryTeacherDto } from './dto/query-teacher.dto';
import { AssignSubjectDto } from './dto/assign-subject.dto';
import { AssignClassDto } from './dto/assign-class.dto';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { TeacherAccessService, TeacherCaller } from './teacher-access.service';

export interface TenantContext {
  schoolId?: string;
  schoolCode?: string;
  isTenantUser?: boolean;
  /** who is saving: needed to check they may hand out the roles they pick */
  userId?: string;
  permissions?: string[];
}

@Injectable()
export class TeachersService {
  constructor(
    @InjectModel(Teacher.name) private teacherModel: Model<TeacherDocument>,
    @InjectModel(Subject.name) private subjectModel: Model<SubjectDocument>,
    @InjectModel(Class.name) private classModel: Model<ClassDocument>,
    private tenantDatabaseService: TenantDatabaseService,
    private access: TeacherAccessService,
  ) {}

  private caller(schoolId: string, context?: TenantContext): TeacherCaller {
    return { code: context?.schoolCode as string, school: schoolId, userId: context?.userId, permissions: context?.permissions || [] };
  }

  /** "B.Ed, M.Sc" or a list of degrees → the qualifications the teacher record stores */
  private degreesToQualifications(data: any) {
    const list: string[] = [];
    if (Array.isArray(data.degrees)) list.push(...data.degrees);
    if (data.qualification) list.push(...String(data.qualification).split(','));
    const clean = [...new Set(list.map(x => String(x).replace(/\s+/g, ' ').trim()).filter(Boolean))];
    if (clean.length && !data.qualifications?.length) {
      data.qualifications = clean.map(degree => ({ degree, institution: 'N/A', year: new Date().getFullYear() }));
    }
    delete data.qualification; delete data.degrees;
  }

  private async getTeacherModel(
    context?: TenantContext,
  ): Promise<Model<TeacherDocument>> {
    if (context?.isTenantUser && context?.schoolCode) {
      return this.tenantDatabaseService.getTenantModel<TeacherDocument>(
        context.schoolCode,
        'Teacher',
      );
    }
    return this.teacherModel;
  }

  private async getSubjectModel(
    context?: TenantContext,
  ): Promise<Model<SubjectDocument>> {
    if (context?.isTenantUser && context?.schoolCode) {
      return this.tenantDatabaseService.getTenantModel<SubjectDocument>(
        context.schoolCode,
        'Subject',
      );
    }
    return this.subjectModel;
  }

  private async getClassModel(
    context?: TenantContext,
  ): Promise<Model<ClassDocument>> {
    if (context?.isTenantUser && context?.schoolCode) {
      return this.tenantDatabaseService.getTenantModel<ClassDocument>(
        context.schoolCode,
        'Class',
      );
    }
    return this.classModel;
  }

  /**
   * Enrich subject assignments with populated data
   */
  private async enrichSubjectAssignments(
    assignments: any[],
    subjectModel: Model<SubjectDocument>,
    classModel: Model<ClassDocument>,
    context?: TenantContext,
  ): Promise<any[]> {
    if (!assignments || !Array.isArray(assignments)) return [];

    let subjectCache = new Map();
    let classCache = new Map();

    for (const assignment of assignments) {
      // Get subject if not cached
      let subjectId = (assignment.subject as any)?._id || assignment.subject;
      if (subjectId && !subjectCache.has(subjectId.toString())) {
        try {
          const subj = await subjectModel.findById(subjectId).select('name code');
          subjectCache.set(subjectId.toString(), subj);
        } catch (e) {
          subjectCache.set(subjectId.toString(), null);
        }
      }

      // Get class if not cached
      let classId = (assignment.class as any)?._id || assignment.class;
      if (classId && !classCache.has(classId.toString())) {
        try {
          const cls = await classModel.findById(classId).select('name grade');
          classCache.set(classId.toString(), cls);
        } catch (e) {
          classCache.set(classId.toString(), null);
        }
      }

      // Enrich the assignment
      if (subjectCache.has(subjectId.toString())) {
        assignment.subject = subjectCache.get(subjectId.toString());
      }
      if (classCache.has(classId.toString())) {
        assignment.class = classCache.get(classId.toString());
      }
    }

    return assignments;
  }

  async create(
    createTeacherDto: CreateTeacherDto,
    schoolId: string,
    context?: TenantContext,
  ): Promise<Teacher> {
    const teacherModel = await this.getTeacherModel(context);
    const caller = this.caller(schoolId, context);
    this.access.checkDates(createTeacherDto.dateOfBirth, createTeacherDto.joiningDate);
    const roles = context?.schoolCode
      ? await this.access.resolveRoles(caller, createTeacherDto.roleCodes, createTeacherDto.roleCode)
      : null;
    const login = (createTeacherDto as any).login;
    const loginEmail = login && context?.schoolCode
      ? await this.access.precheckLogin(context.schoolCode, login, createTeacherDto.email)
      : null;

    if (!createTeacherDto.employeeId) {
      createTeacherDto.employeeId = await this.generateEmployeeId(
        schoolId,
        context,
      );
    }

    const existingQuery: any = {
      employeeId: createTeacherDto.employeeId,
      isActive: { $ne: false },
    };
    if (!context?.isTenantUser) {
      existingQuery.school = schoolId;
    }

    const existing = await teacherModel.findOne(existingQuery);

    if (existing) {
      throw new BadRequestException('Employee ID already exists');
    }

    const emailQuery: any = {
      email: createTeacherDto.email,
      isActive: { $ne: false },
    };
    if (!context?.isTenantUser) {
      emailQuery.school = schoolId;
    }

    const emailExists = await teacherModel.findOne(emailQuery);

    if (emailExists) {
      throw new BadRequestException('Email already exists');
    }

    // Handle flat 'qualification' / 'degrees' → qualifications array
    const teacherData: any = { ...createTeacherDto };
    this.degreesToQualifications(teacherData);
    delete teacherData.login;
    delete teacherData.roleCodes;
    if (roles) { teacherData.roleCode = roles.main; teacherData.roleCodes = roles.all; }

    const createData: any = {
      ...teacherData,
      subjects: [],
      assignedClasses: [],
      school: schoolId, // Always set school - required by schema
    };

    const teacher = new teacherModel(createData);
    const saved: any = await teacher.save();
    if (loginEmail && login) {
      const u = await this.access.createUser(caller, saved, loginEmail, login.password);
      saved.user = u._id;
      return { ...saved.toObject(), login: { email: u.email, isActive: true } } as any;
    }
    return saved;
  }

  async findAll(
    schoolId: string,
    filters: QueryTeacherDto,
    context?: TenantContext,
  ) {
    const teacherModel = await this.getTeacherModel(context);
    const query: any = {};

    if (!context?.isTenantUser) {
      query.school = schoolId;
    }

    if (filters.department) {
      query.department = filters.department;
    }

    if (filters.designation) {
      query.designation = filters.designation;
    }

    if (filters.subjectId) {
      query.subjects = filters.subjectId;
    }

    if (filters.classId) {
      query.assignedClasses = filters.classId;
    }

    if (filters.isActive !== undefined) {
      query.isActive = filters.isActive;
    } else {
      // Default to only active teachers unless explicitly requested all
      query.isActive = { $ne: false };
    }

    if (filters.search) {
      query.$or = [
        { firstName: { $regex: filters.search, $options: 'i' } },
        { lastName: { $regex: filters.search, $options: 'i' } },
        { employeeId: { $regex: filters.search, $options: 'i' } },
        { email: { $regex: filters.search, $options: 'i' } },
      ];
    }

    const page = filters.page || 1;
    const limit = filters.limit || 20;
    const skip = (page - 1) * limit;

    const [teachers, total] = await Promise.all([
      teacherModel
        .find(query)
        .populate('subjects', 'name code')
        .populate('assignedClasses', 'name grade')
        .populate('classTeacherOf', 'name grade')
        .populate({
          path: 'subjectAssignments.subject',
          select: 'name code'
        })
        .populate({
          path: 'subjectAssignments.class',
          select: 'name grade'
        })
        .populate({
          path: 'subjectAssignments.academicYear',
          select: 'name year start end isCurrent'
        })
        .skip(skip)
        .limit(limit)
        .sort({ firstName: 1 }),
      teacherModel.countDocuments(query),
    ]);

    return {
      data: teachers,
      pagination: {
        total,
        page,
        limit,
        pages: Math.ceil(total / limit),
      },
    };
  }

  async findOne(
    id: string,
    schoolId: string,
    context?: TenantContext,
  ): Promise<Teacher> {
    const teacherModel = await this.getTeacherModel(context);
    const query: any = { _id: id };
    if (!context?.isTenantUser) {
      query.school = schoolId;
    }

    let teacher = await teacherModel
      .findOne(query)
      .populate('subjects', 'name code')
      .populate('assignedClasses', 'name grade')
      .populate('classTeacherOf', 'name grade')
      .populate('user', '-password')
      .populate({
        path: 'subjectAssignments.subject',
        select: 'name code'
      })
      .populate({
        path: 'subjectAssignments.class',
        select: 'name grade'
      })
      .populate({
        path: 'subjectAssignments.academicYear',
        select: 'name year start end isCurrent'
      });

    if (!teacher) {
      throw new NotFoundException('Teacher not found');
    }

    // a subject or class that was deleted comes back empty: leave that assignment out instead of failing
    if (Array.isArray(teacher.subjectAssignments)) {
      (teacher as any).subjectAssignments = teacher.subjectAssignments.filter((a: any) => a && a.subject && a.class);
    }
    for (const k of ['subjects', 'assignedClasses'] as const) {
      if (Array.isArray((teacher as any)[k])) (teacher as any)[k] = (teacher as any)[k].filter(Boolean);
    }

    // Fallback enrichment if populate didn't work for existing data
    if (teacher.subjectAssignments && teacher.subjectAssignments.length > 0) {
      const hasUnpopulated = teacher.subjectAssignments.some(
        (a: any) => typeof a.subject === 'string' || (typeof a.subject === 'object' && !a.subject?.name)
      );
      
      if (hasUnpopulated) {
        const subjectModel = await this.getSubjectModel(context);
        const classModel = await this.getClassModel(context);
        teacher.subjectAssignments = await this.enrichSubjectAssignments(
          teacher.subjectAssignments,
          subjectModel,
          classModel,
          context
        );
      }
    }

    return teacher;
  }

  async findByEmployeeId(
    employeeId: string,
    schoolId: string,
    context?: TenantContext,
  ): Promise<Teacher> {
    const teacherModel = await this.getTeacherModel(context);
    const query: any = { employeeId };
    if (!context?.isTenantUser) {
      query.school = schoolId;
    }

    const teacher = await teacherModel.findOne(query);

    if (!teacher) {
      throw new NotFoundException('Teacher not found');
    }

    return teacher;
  }

  async update(
    id: string,
    updateTeacherDto: UpdateTeacherDto,
    schoolId: string,
    context?: TenantContext,
  ): Promise<Teacher> {
    const teacherModel = await this.getTeacherModel(context);

    if (updateTeacherDto.email) {
      const emailQuery: any = {
        email: updateTeacherDto.email,
        _id: { $ne: id },
      };
      if (!context?.isTenantUser) {
        emailQuery.school = schoolId;
      }

      const emailExists = await teacherModel.findOne(emailQuery);

      if (emailExists) {
        throw new BadRequestException('Email already exists');
      }
    }

    const updateQuery: any = { _id: id };
    if (!context?.isTenantUser) {
      updateQuery.school = schoolId;
    }

    const before: any = await teacherModel.findOne(updateQuery).lean();
    if (!before) throw new NotFoundException('Teacher not found');
    const dob = updateTeacherDto.dateOfBirth !== undefined ? updateTeacherDto.dateOfBirth : before.dateOfBirth;
    const joined = updateTeacherDto.joiningDate !== undefined ? updateTeacherDto.joiningDate : before.joiningDate;
    if (updateTeacherDto.dateOfBirth !== undefined || updateTeacherDto.joiningDate !== undefined) this.access.checkDates(dob, joined);

    const updateData: any = { ...updateTeacherDto };
    this.degreesToQualifications(updateData);
    delete updateData.login; // app access is changed with PUT /teachers/:id/login
    delete updateData.roleCodes;
    const rolesChanged = updateTeacherDto.roleCodes !== undefined || updateTeacherDto.roleCode !== undefined;
    const roles = rolesChanged && context?.schoolCode
      ? await this.access.resolveRoles(this.caller(schoolId, context), updateTeacherDto.roleCodes ?? [], updateTeacherDto.roleCodes ? undefined : updateTeacherDto.roleCode)
      : null;
    if (rolesChanged && context?.schoolCode && !roles) throw new BadRequestException('Pick at least one role.');
    if (roles) { updateData.roleCode = roles.main; updateData.roleCodes = roles.all; }

    const teacher = await teacherModel.findOneAndUpdate(
      updateQuery,
      { $set: updateData },
      { new: true },
    );

    if (!teacher) {
      throw new NotFoundException('Teacher not found');
    }
    if (roles && context?.schoolCode) await this.access.syncUserRoles(context.schoolCode, teacher, roles);
    // keep the teacher's sign-in record in step: the Users list and the app show the same name and phone
    if (context?.schoolCode) {
      const sync: any = {};
      for (const k of ['firstName', 'lastName', 'phone'] as const) if ((updateTeacherDto as any)[k] !== undefined) sync[k] = (updateTeacherDto as any)[k];
      if (Object.keys(sync).length) {
        const User = await this.tenantDatabaseService.getTenantModel<any>(context.schoolCode, 'User');
        const or: any[] = [{ profile: teacher._id }]; if ((teacher as any).user) or.push({ _id: (teacher as any).user });
        await User.updateMany({ $or: or }, { $set: sync }).catch(() => undefined);
      }
    }

    return teacher;
  }

  async remove(
    id: string,
    schoolId: string,
    context?: TenantContext,
  ): Promise<Teacher> {
    const teacherModel = await this.getTeacherModel(context);
    const query: any = { _id: id };
    if (!context?.isTenantUser) {
      query.school = schoolId;
    }

    // A teacher added by mistake (no classes, subjects, timetable, registers or history) is removed completely
    // with their app login. Anyone who has worked in the school is kept and switched off instead.
    if (context?.schoolCode && Types.ObjectId.isValid(id)) {
      const M = (n: string) => this.tenantDatabaseService.getTenantModel<any>(context.schoolCode as string, n);
      const tid = new Types.ObjectId(id);
      const [T, CTA, TH, TT, Cls, User, Att] = await Promise.all(['Teacher', 'ClassTeacherAssignment', 'TeachingHistory', 'Timetable', 'Class', 'User', 'Attendance'].map(M));
      const t: any = await T.findById(tid).lean();
      if (!t) throw new NotFoundException('Teacher not found');
      const login: any = await User.findOne(t.user ? { $or: [{ _id: t.user }, { profile: tid }] } : { profile: tid }).select('_id').lean();
      const [cta, th, tt, cls, att] = await Promise.all([
        CTA.countDocuments({ teacher: tid }), TH.countDocuments({ teacher: tid }), TT.countDocuments({ 'schedule.teacher': tid }),
        Cls.countDocuments({ $or: [{ classTeacher: tid }, { 'sections.classTeacher': tid }, { teachers: tid }] }),
        login ? Att.countDocuments({ $or: [{ markedBy: login._id }, { lastChangedBy: login._id }] }) : Promise.resolve(0),
      ]);
      if (cta + th + tt + cls + att === 0 && !(t.subjects || []).length) {
        await User.deleteMany(t.user ? { $or: [{ _id: t.user }, { profile: tid }] } : { profile: tid });
        await T.deleteOne({ _id: tid });
        return { ...t, deleted: true, message: `${t.firstName} ${t.lastName || ''} was removed.` } as any;
      }
    }

    const teacher = await teacherModel.findOneAndUpdate(
      query,
      { $set: { isActive: false } },
      { new: true },
    );

    if (!teacher) {
      throw new NotFoundException('Teacher not found');
    }
    if (context?.schoolCode) await this.access.pauseLogin(context.schoolCode, teacher);

    return teacher;
  }

  async assignSubject(
    teacherId: string,
    assignSubjectDto: AssignSubjectDto,
    schoolId: string,
    context?: TenantContext,
  ): Promise<Teacher> {
    const teacherModel = await this.getTeacherModel(context);
    const subjectModel = await this.getSubjectModel(context);

    const teacherQuery: any = { _id: teacherId };
    if (!context?.isTenantUser) {
      teacherQuery.school = schoolId;
    }

    const teacher = await teacherModel.findOne(teacherQuery);

    if (!teacher) {
      throw new NotFoundException('Teacher not found');
    }

    const subjectId = new Types.ObjectId(assignSubjectDto.subjectId);

    const subjectQuery: any = { _id: subjectId };
    if (!context?.isTenantUser) {
      subjectQuery.school = schoolId;
    }

    const subject = await subjectModel.findOne(subjectQuery);

    if (!subject) {
      throw new NotFoundException('Subject not found');
    }

    if (teacher.subjects.some((s) => s.equals(subjectId))) {
      throw new BadRequestException('Subject already assigned to teacher');
    }

    teacher.subjects.push(subjectId);
    return teacher.save({ validateModifiedOnly: true });
  }

  async removeSubject(
    teacherId: string,
    subjectId: string,
    schoolId: string,
    context?: TenantContext,
  ): Promise<Teacher> {
    const teacherModel = await this.getTeacherModel(context);
    const query: any = { _id: teacherId };
    if (!context?.isTenantUser) {
      query.school = schoolId;
    }

    const teacher = await teacherModel.findOneAndUpdate(
      query,
      { $pull: { subjects: new Types.ObjectId(subjectId) } },
      { new: true },
    );

    if (!teacher) {
      throw new NotFoundException('Teacher not found');
    }

    return teacher;
  }

  async assignClass(
    teacherId: string,
    assignClassDto: AssignClassDto,
    schoolId: string,
    context?: TenantContext,
  ): Promise<Teacher> {
    const teacherModel = await this.getTeacherModel(context);
    const classModel = await this.getClassModel(context);

    const teacherQuery: any = { _id: teacherId };
    if (!context?.isTenantUser) {
      teacherQuery.school = schoolId;
    }

    const teacher = await teacherModel.findOne(teacherQuery);

    if (!teacher) {
      throw new NotFoundException('Teacher not found');
    }

    const classId = new Types.ObjectId(assignClassDto.classId);

    const classQuery: any = { _id: classId };
    if (!context?.isTenantUser) {
      classQuery.school = schoolId;
    }

    const classExists = await classModel.findOne(classQuery);

    if (!classExists) {
      throw new NotFoundException('Class not found');
    }

    if (teacher.assignedClasses.some((c) => c.equals(classId))) {
      throw new BadRequestException('Class already assigned to teacher');
    }

    const updateData: {
      $push: { assignedClasses: Types.ObjectId };
      $set?: { classTeacherOf: Types.ObjectId };
    } = {
      $push: { assignedClasses: classId },
    };

    if (assignClassDto.setAsClassTeacher) {
      if (teacher.classTeacherOf) {
        throw new BadRequestException(
          'Teacher is already a class teacher of another class',
        );
      }
      updateData.$set = { classTeacherOf: classId };
    }

    return teacherModel.findOneAndUpdate(teacherQuery, updateData, {
      new: true,
    });
  }

  async removeClass(
    teacherId: string,
    classId: string,
    schoolId: string,
    context?: TenantContext,
  ): Promise<Teacher> {
    const teacherModel = await this.getTeacherModel(context);
    const query: any = { _id: teacherId };
    if (!context?.isTenantUser) {
      query.school = schoolId;
    }

    const teacher = await teacherModel.findOne(query);

    if (!teacher) {
      throw new NotFoundException('Teacher not found');
    }

    const classObjectId = new Types.ObjectId(classId);
    const updateData: {
      $pull: { assignedClasses: Types.ObjectId };
      $unset?: { classTeacherOf: number };
    } = {
      $pull: { assignedClasses: classObjectId },
    };

    if (teacher.classTeacherOf?.equals(classObjectId)) {
      updateData.$unset = { classTeacherOf: 1 };
    }

    return teacherModel.findOneAndUpdate(query, updateData, { new: true });
  }

  async setAsClassTeacher(
    teacherId: string,
    classId: string,
    schoolId: string,
    context?: TenantContext,
  ): Promise<Teacher> {
    const teacherModel = await this.getTeacherModel(context);
    const query: any = { _id: teacherId };
    if (!context?.isTenantUser) {
      query.school = schoolId;
    }

    const teacher = await teacherModel.findOne(query);

    if (!teacher) {
      throw new NotFoundException('Teacher not found');
    }

    if (teacher.classTeacherOf) {
      throw new BadRequestException(
        'Teacher is already a class teacher of another class',
      );
    }

    const classObjectId = new Types.ObjectId(classId);

    if (!teacher.assignedClasses.some((c) => c.equals(classObjectId))) {
      throw new BadRequestException(
        'Teacher must be assigned to the class first',
      );
    }

    teacher.classTeacherOf = classObjectId;
    return teacher.save({ validateModifiedOnly: true });
  }

  async getSchedule(
    teacherId: string,
    schoolId: string,
    context?: TenantContext,
  ) {
    const teacherModel = await this.getTeacherModel(context);
    const query: any = { _id: teacherId };
    if (!context?.isTenantUser) {
      query.school = schoolId;
    }

    const teacher = await teacherModel
      .findOne(query)
      .populate('subjects', 'name code')
      .populate('assignedClasses', 'name grade')
      .populate('classTeacherOf', 'name grade')
      .lean();

    if (!teacher) {
      throw new NotFoundException('Teacher not found');
    }

    return {
      teacher: {
        id: teacher._id,
        firstName: teacher.firstName,
        lastName: teacher.lastName,
        employeeId: teacher.employeeId,
      },
      subjects: teacher.subjects || [],
      assignedClasses: teacher.assignedClasses || [],
      classTeacherOf: teacher.classTeacherOf || null,
    };
  }

  async getStatistics(
    teacherId: string,
    schoolId: string,
    context?: TenantContext,
  ) {
    const teacherModel = await this.getTeacherModel(context);
    const query: any = { _id: teacherId };
    if (!context?.isTenantUser) {
      query.school = schoolId;
    }

    const teacher = await teacherModel.findOne(query).lean();

    if (!teacher) {
      throw new NotFoundException('Teacher not found');
    }

    const totalSubjects = teacher.subjects?.length || 0;
    const totalClasses = teacher.assignedClasses?.length || 0;
    const isClassTeacher = !!teacher.classTeacherOf;
    const totalQualifications = teacher.qualifications?.length || 0;
    const totalExperience = teacher.experience?.length || 0;

    let yearsOfExperience = 0;
    if (teacher.joiningDate) {
      const today = new Date();
      const joiningDate = new Date(teacher.joiningDate);
      // Calculate years more accurately by comparing year/month/day differences
      let years = today.getFullYear() - joiningDate.getFullYear();
      const monthDiff = today.getMonth() - joiningDate.getMonth();
      const dayDiff = today.getDate() - joiningDate.getDate();

      // Adjust if birthday hasn't occurred this year yet
      if (monthDiff < 0 || (monthDiff === 0 && dayDiff < 0)) {
        years--;
      }

      // Add fractional year based on months
      const additionalMonths = monthDiff >= 0 ? monthDiff : 12 + monthDiff;
      yearsOfExperience = years + additionalMonths / 12;
      yearsOfExperience = Math.floor(yearsOfExperience * 10) / 10;
    }

    return {
      teacher: {
        id: teacher._id,
        firstName: teacher.firstName,
        lastName: teacher.lastName,
        employeeId: teacher.employeeId,
        designation: teacher.designation,
        department: teacher.department,
      },
      statistics: {
        totalSubjects,
        totalClasses,
        isClassTeacher,
        totalQualifications,
        totalExperience,
        yearsOfExperience,
      },
    };
  }

  /**
   * Assign a teacher to teach a specific subject in a specific class and sections
   */
  async assignSubjectToClass(
    teacherId: string,
    dto: { subjectId: string; classId: string; sections: string[]; academicYearId?: string; startDate?: string },
    schoolId: string,
    context?: TenantContext,
  ): Promise<Teacher> {
    const teacherModel = await this.getTeacherModel(context);
    const subjectModel = await this.getSubjectModel(context);
    const classModel = await this.getClassModel(context);

    const query: any = { _id: teacherId };
    if (!context?.isTenantUser) {
      query.school = schoolId;
    }

    const teacher = await teacherModel.findOne(query);
    if (!teacher) {
      throw new NotFoundException('Teacher not found');
    }

    // Verify subject exists
    const subjectQuery: any = { _id: dto.subjectId };
    if (!context?.isTenantUser) {
      subjectQuery.school = schoolId;
    }
    const subject = await subjectModel.findOne(subjectQuery);
    if (!subject) {
      throw new NotFoundException('Subject not found');
    }

    // Verify class exists
    const classQuery: any = { _id: dto.classId };
    if (!context?.isTenantUser) {
      classQuery.school = schoolId;
    }
    const classEntity = await classModel.findOne(classQuery);
    if (!classEntity) {
      throw new NotFoundException('Class not found');
    }

    // Initialize subjectAssignments if not exists
    if (!teacher.subjectAssignments) {
      teacher.subjectAssignments = [];
    }

    // Check if assignment already exists
    const existingIndex = teacher.subjectAssignments.findIndex(
      (a: any) => a.subject?.toString() === dto.subjectId && a.class?.toString() === dto.classId
    );

    if (existingIndex >= 0) {
      // Update existing assignment with new sections (merge)
      const existing = teacher.subjectAssignments[existingIndex] as any;
      const allSections = [...new Set([...existing.sections, ...dto.sections])];
      teacher.subjectAssignments[existingIndex] = {
        subject: new Types.ObjectId(dto.subjectId),
        class: new Types.ObjectId(dto.classId),
        sections: allSections,
        academicYear: dto.academicYearId ? new Types.ObjectId(dto.academicYearId) : existing.academicYear,
        assignedDate: existing.assignedDate || new Date(),
        startDate: dto.startDate ? new Date(dto.startDate) : existing.startDate,
      };
    } else {
      // Add new assignment
      teacher.subjectAssignments.push({
        subject: new Types.ObjectId(dto.subjectId),
        class: new Types.ObjectId(dto.classId),
        sections: dto.sections,
        academicYear: dto.academicYearId ? new Types.ObjectId(dto.academicYearId) : undefined,
        assignedDate: new Date(),
        startDate: dto.startDate ? new Date(dto.startDate) : new Date(),
      });
    }

    // Also add to subjects array if not already present
    const subjectObjectId = new Types.ObjectId(dto.subjectId);
    if (!teacher.subjects.some((s) => s.equals(subjectObjectId))) {
      teacher.subjects.push(subjectObjectId);
    }

    // Also add to assignedClasses if not already present
    const classObjectId = new Types.ObjectId(dto.classId);
    if (!teacher.assignedClasses.some((c) => c.equals(classObjectId))) {
      teacher.assignedClasses.push(classObjectId);
    }

    // older teacher records can miss fields that are required today; only check what changed
    if (!(teacher as any).school && schoolId && Types.ObjectId.isValid(schoolId)) (teacher as any).school = new Types.ObjectId(schoolId);
    return teacher.save({ validateModifiedOnly: true });
  }

  /**
   * Remove a subject-class assignment from teacher
   */
  async removeSubjectFromClass(
    teacherId: string,
    dto: { subjectId: string; classId: string; sections?: string[] },
    schoolId: string,
    context?: TenantContext,
  ): Promise<Teacher> {
    const teacherModel = await this.getTeacherModel(context);

    const query: any = { _id: teacherId };
    if (!context?.isTenantUser) {
      query.school = schoolId;
    }

    const teacher = await teacherModel.findOne(query);
    if (!teacher) {
      throw new NotFoundException('Teacher not found');
    }

    if (!teacher.subjectAssignments) {
      throw new BadRequestException('No subject assignments found');
    }

    const same = (a: any) => a.subject?.toString() === dto.subjectId && a.class?.toString() === dto.classId;
    const drop = (dto.sections || []).map((x) => String(x).trim()).filter(Boolean);
    if (!teacher.subjectAssignments.some(same)) {
      throw new NotFoundException('Subject-class assignment not found');
    }
    if (drop.length) {
      // take the teacher off these sections only; the other sections of the class keep them
      const classModel = await this.getClassModel(context);
      const cls: any = await classModel.findById(dto.classId).select('sections').lean();
      const classSections: string[] = (cls?.sections || []).map((x: any) => String(x?.name ?? x)).filter(Boolean);
      const next: any[] = [];
      for (const a of teacher.subjectAssignments as any[]) {
        if (!same(a)) { next.push(a); continue; }
        // no sections listed means the whole class
        const had: string[] = (a.sections || []).length ? (a.sections || []).map(String) : classSections;
        const left = had.filter((x) => !drop.includes(x));
        if (left.length) { a.sections = left; next.push(a); }
      }
      teacher.subjectAssignments = next as any;
    } else {
      teacher.subjectAssignments = teacher.subjectAssignments.filter((a: any) => !same(a));
    }

    return teacher.save({ validateModifiedOnly: true });
  }

  /**
   * Get all subject-class assignments for a teacher with populated data
   */
  async getSubjectClassAssignments(
    teacherId: string,
    schoolId: string,
    context?: TenantContext,
  ) {
    const teacherModel = await this.getTeacherModel(context);

    const query: any = { _id: teacherId };
    if (!context?.isTenantUser) {
      query.school = schoolId;
    }

    const teacher = await teacherModel
      .findOne(query)
      .populate({
        path: 'subjectAssignments.subject',
        select: 'name code',
      })
      .populate({
        path: 'subjectAssignments.class',
        select: 'name grade sections',
      })
      .populate({
        path: 'subjectAssignments.academicYear',
        select: 'name start end isCurrent',
      });

    if (!teacher) {
      throw new NotFoundException('Teacher not found');
    }

    // Enrich assignments with populated data
    const enrichedAssignments = (teacher.subjectAssignments || []).map((assignment: any) => ({
      _id: assignment._id,
      subject: assignment.subject,
      class: assignment.class,
      sections: assignment.sections,
      academicYear: assignment.academicYear,
      assignedDate: assignment.assignedDate,
      startDate: assignment.startDate,
    }));

    return {
      teacherId: teacher._id,
      teacherName: `${teacher.firstName} ${teacher.lastName}`,
      assignments: enrichedAssignments,
    };
  }

  private async generateEmployeeId(
    schoolId: string,
    context?: TenantContext,
  ): Promise<string> {
    const teacherModel = await this.getTeacherModel(context);
    const currentYear = new Date().getFullYear();
    const prefix = `EMP${currentYear}`;

    // Find the last teacher with an employeeId starting with this year's prefix
    // Note: This query uses the compound index (school, employeeId) efficiently
    // The sort works correctly because we use zero-padded numbers (00001, 00002, etc.)
    // which sort lexicographically in the same order as numerically
    const query: any = { employeeId: { $regex: `^${prefix}` } };
    if (!context?.isTenantUser) {
      query.school = schoolId;
    }

    const lastTeacher = await teacherModel
      .findOne(query)
      .sort({ employeeId: -1 })
      .select('employeeId')
      .lean();

    let nextNumber = 1;
    if (lastTeacher && lastTeacher.employeeId) {
      const lastNumber = parseInt(
        lastTeacher.employeeId.replace(prefix, ''),
        10,
      );
      if (!isNaN(lastNumber)) {
        nextNumber = lastNumber + 1;
      }
    }

    return `${prefix}${String(nextNumber).padStart(5, '0')}`;
  }
}
