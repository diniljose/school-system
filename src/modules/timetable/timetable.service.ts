import { currentSchoolCode } from '../../database/tenant-context';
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
  Timetable,
  TimetableDocument,
  DayOfWeek,
} from '../../database/schemas/timetable.schema';
import { Class, ClassDocument } from '../../database/schemas/class.schema';
import {
  Teacher,
  TeacherDocument,
} from '../../database/schemas/teacher.schema';
import {
  Subject,
  SubjectDocument,
} from '../../database/schemas/subject.schema';
import {
  AcademicYear,
  AcademicYearDocument,
} from '../../database/schemas/academic-year.schema';
import { CreateTimetableDto } from './dto/create-timetable.dto';
import { UpdateTimetableDto } from './dto/update-timetable.dto';
import { AddPeriodDto } from './dto/add-period.dto';
import { QueryTimetableDto } from './dto/query-timetable.dto';
import { TenantDatabaseService } from '../../database/tenant-database.service';

export interface TenantContext {
  schoolId?: string;
  schoolCode?: string;
  isTenantUser?: boolean;
}

interface TeacherConflictPeriod {
  periodNumber: number;
  day: string;
  teacher?: string | Types.ObjectId;
  startTime: string;
  endTime: string;
}

@Injectable()
export class TimetableService {
  private readonly logger = new Logger(TimetableService.name);

  constructor(
    @InjectModel(Timetable.name)
    private timetableModel: Model<TimetableDocument>,
    @InjectModel(Class.name) private classModel: Model<ClassDocument>,
    @InjectModel(Teacher.name) private teacherModel: Model<TeacherDocument>,
    @InjectModel(Subject.name) private subjectModel: Model<SubjectDocument>,
    @InjectModel(AcademicYear.name)
    private academicYearModel: Model<AcademicYearDocument>,
    private tenantDatabaseService: TenantDatabaseService,
  ) {}

  /** Class model of the signed-in school (falls back to the main database). */
  private async classModelOf(): Promise<Model<ClassDocument>> {
    const code = currentSchoolCode();
    return code ? this.tenantDatabaseService.getTenantModel<ClassDocument>(code, 'Class') : this.classModel;
  }

  /** Teacher model of the signed-in school (falls back to the main database). */
  private async teacherModelOf(): Promise<Model<TeacherDocument>> {
    const code = currentSchoolCode();
    return code ? this.tenantDatabaseService.getTenantModel<TeacherDocument>(code, 'Teacher') : this.teacherModel;
  }

  /** Subject model of the signed-in school (falls back to the main database). */
  private async subjectModelOf(): Promise<Model<SubjectDocument>> {
    const code = currentSchoolCode();
    return code ? this.tenantDatabaseService.getTenantModel<SubjectDocument>(code, 'Subject') : this.subjectModel;
  }

  /** AcademicYear model of the signed-in school (falls back to the main database). */
  private async academicYearModelOf(): Promise<Model<AcademicYearDocument>> {
    const code = currentSchoolCode();
    return code ? this.tenantDatabaseService.getTenantModel<AcademicYearDocument>(code, 'AcademicYear') : this.academicYearModel;
  }


  /** Timetable model of the signed-in school (falls back to the main database). */
  private async timetableModelOf(): Promise<Model<TimetableDocument>> {
    const code = currentSchoolCode();
    return code ? this.tenantDatabaseService.getTenantModel<TimetableDocument>(code, 'Timetable') : this.timetableModel;
  }


  // Helper methods to get tenant-aware models
  private async getTimetableModel(context?: TenantContext): Promise<Model<TimetableDocument>> {
    if (context?.isTenantUser && context?.schoolCode) {
      return this.tenantDatabaseService.getTenantModel<TimetableDocument>(
        context.schoolCode,
        'Timetable',
      );
    }
    return (await this.timetableModelOf());
  }

  private async getClassModel(context?: TenantContext): Promise<Model<ClassDocument>> {
    if (context?.isTenantUser && context?.schoolCode) {
      return this.tenantDatabaseService.getTenantModel<ClassDocument>(
        context.schoolCode,
        'Class',
      );
    }
    return (await this.classModelOf());
  }

  private async getTeacherModel(context?: TenantContext): Promise<Model<TeacherDocument>> {
    if (context?.isTenantUser && context?.schoolCode) {
      return this.tenantDatabaseService.getTenantModel<TeacherDocument>(
        context.schoolCode,
        'Teacher',
      );
    }
    return (await this.teacherModelOf());
  }

  private async getSubjectModel(context?: TenantContext): Promise<Model<SubjectDocument>> {
    if (context?.isTenantUser && context?.schoolCode) {
      return this.tenantDatabaseService.getTenantModel<SubjectDocument>(
        context.schoolCode,
        'Subject',
      );
    }
    return (await this.subjectModelOf());
  }

  private async getAcademicYearModel(context?: TenantContext): Promise<Model<AcademicYearDocument>> {
    if (context?.isTenantUser && context?.schoolCode) {
      return this.tenantDatabaseService.getTenantModel<AcademicYearDocument>(
        context.schoolCode,
        'AcademicYear',
      );
    }
    return (await this.academicYearModelOf());
  }

  /** plain-language checks on the school day and the periods placed in it */
  private checkDayPlan(dto: { timeSlots?: any[]; schedule?: any[] }): void {
    const mins = (t?: string) => { const [h, m] = String(t || '').split(':').map(Number); return h * 60 + m; };
    const slots = [...(dto.timeSlots || [])].sort((a, b) => mins(a.startTime) - mins(b.startTime));
    slots.forEach((sl, i) => {
      const label = sl.isBreak ? (sl.breakName || 'A break') : `Period ${sl.periodNumber}`;
      if (mins(sl.endTime) <= mins(sl.startTime)) throw new BadRequestException(`${label} must end after it starts (${sl.startTime} - ${sl.endTime}).`);
      const next = slots[i + 1];
      if (next && mins(next.startTime) < mins(sl.endTime)) {
        const nl = next.isBreak ? (next.breakName || 'a break') : `period ${next.periodNumber}`;
        throw new BadRequestException(`${label} (${sl.startTime} - ${sl.endTime}) overlaps ${nl} (${next.startTime} - ${next.endTime}).`);
      }
    });
    const seen = new Set<string>();
    for (const p of dto.schedule || []) {
      const key = `${p.day}|${p.periodNumber}`;
      if (seen.has(key)) throw new BadRequestException(`Period ${p.periodNumber} on ${String(p.day).charAt(0).toUpperCase() + String(p.day).slice(1)} is filled twice. Keep only one.`);
      seen.add(key);
      if (p.startTime && p.endTime && mins(p.endTime) <= mins(p.startTime)) throw new BadRequestException(`Period ${p.periodNumber} on ${p.day} must end after it starts.`);
    }
  }

  async create(
    createTimetableDto: CreateTimetableDto,
    schoolId: string,
    createdBy: string,
    context?: TenantContext,
  ) {
    try {
      this.checkDayPlan(createTimetableDto);
      const { allowTeacherConflicts = false, ...timetableInput } =
        createTimetableDto;
      const classModel = await this.getClassModel(context);
      const academicYearModel = await this.getAcademicYearModel(context);
      const timetableModel = await this.getTimetableModel(context);

      // For tenant users, don't filter by school (tenant DB is school-specific)
      const classQuery: any = { _id: new Types.ObjectId(createTimetableDto.class) };
      if (!context?.isTenantUser) {
        classQuery.school = new Types.ObjectId(schoolId);
      }
      
      const classExists = await classModel.findOne(classQuery);

      if (!classExists) {
        throw new NotFoundException('Class not found');
      }

      const academicYearQuery: any = { _id: new Types.ObjectId(createTimetableDto.academicYear) };
      if (!context?.isTenantUser) {
        academicYearQuery.school = new Types.ObjectId(schoolId);
      }

      const academicYearExists = await academicYearModel.findOne(academicYearQuery);

      if (!academicYearExists) {
        throw new NotFoundException('Academic year not found');
      }

      const existingFilter: any = {
        class: new Types.ObjectId(createTimetableDto.class),
        section: createTimetableDto.section,
        academicYear: new Types.ObjectId(createTimetableDto.academicYear),
        isActive: true,
      };
      if (!context?.isTenantUser) {
        existingFilter.school = new Types.ObjectId(schoolId);
      }

      const existingTimetable = await timetableModel.findOne(existingFilter);

      if (existingTimetable) {
        throw new ConflictException(
          'Active timetable already exists for this class and section',
        );
      }

      const schedule = createTimetableDto.schedule.map((period) => ({
        day: period.day,
        periodNumber: period.periodNumber,
        periodType: period.periodType,
        subject: period.subject
          ? new Types.ObjectId(period.subject)
          : undefined,
        teacher: period.teacher
          ? new Types.ObjectId(period.teacher)
          : undefined,
        startTime: period.startTime,
        endTime: period.endTime,
        room: period.room,
        duration: period.duration,
        notes: period.notes,
      }));

      if (createTimetableDto.isActive !== false && !allowTeacherConflicts) {
        const conflicts = await this.findTeacherScheduleConflicts(
          schedule,
          createTimetableDto.academicYear,
          schoolId,
          context,
        );
        if (conflicts.length > 0) {
          throw new ConflictException({
            message: this.conflictMessage(conflicts),
            conflicts,
          });
        }
      }

      const timetableData: any = {
        ...timetableInput,
        school: new Types.ObjectId(schoolId),
        class: new Types.ObjectId(createTimetableDto.class),
        academicYear: new Types.ObjectId(createTimetableDto.academicYear),
        schedule,
        createdBy: new Types.ObjectId(createdBy),
      };

      const newTimetable = new timetableModel(timetableData);
      await newTimetable.save();

      return newTimetable;
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof ConflictException ||
        error instanceof BadRequestException
      ) {
        throw error;
      }
      throw new BadRequestException(
        'Could not save the timetable: ' + error.message,
      );
    }
  }

  async findAll(schoolId: string, query: QueryTimetableDto, context?: TenantContext) {
    const {
      academicYearId,
      classId,
      section,
      isActive,
      search,
      page = 1,
      limit = 20,
    } = query;
    const skip = (page - 1) * limit;

    const timetableModel = await this.getTimetableModel(context);
    
    const filter: any = {};
    
    // Only filter by school for non-tenant users
    if (!context?.isTenantUser) {
      filter.school = new Types.ObjectId(schoolId);
    }

    if (academicYearId) {
      filter.academicYear = new Types.ObjectId(academicYearId);
    }

    if (classId) {
      filter.class = new Types.ObjectId(classId);
    }

    if (section) {
      filter.section = section;
    }

    if (isActive !== undefined) {
      filter.isActive = isActive;
    }

    if (search) {
      filter.$or = [
        { name: { $regex: search, $options: 'i' } },
        { description: { $regex: search, $options: 'i' } },
      ];
    }

    const [timetables, total] = await Promise.all([
      timetableModel
        .find(filter)
        .populate('class', 'name grade')
        .populate('academicYear', 'name startDate endDate')
        .populate('schedule.subject', 'name code')
        .populate('schedule.teacher', 'firstName lastName email')
        .sort({ effectiveFrom: -1 })
        .skip(skip)
        .limit(limit)
        .exec(),
      timetableModel.countDocuments(filter),
    ]);

    return {
      data: timetables,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async findById(id: string, schoolId: string) {
    const timetable = await (await this.timetableModelOf())
      .findOne({
        _id: new Types.ObjectId(id),
        school: new Types.ObjectId(schoolId),
      })
      .populate('class', 'name grade')
      .populate('academicYear', 'name startDate endDate')
      .populate('schedule.subject', 'name code')
      .populate('schedule.teacher', 'firstName lastName email')
      .exec();

    if (!timetable) {
      throw new NotFoundException('Timetable not found');
    }

    return timetable;
  }

  /** schedule is stored as plain objects, so populate() cannot add names; attach them here. */
  private async withPeriodNames<T>(docs: T[]): Promise<any[]> {
    const rows: any[] = docs.map((d: any) => (typeof d?.toObject === 'function' ? d.toObject() : d));
    const subIds = new Set<string>(), teacherIds = new Set<string>();
    const idOf = (v: any) => (v?._id ? String(v._id) : v ? String(v) : '');
    for (const r of rows) for (const p of r.schedule || []) {
      if (Types.ObjectId.isValid(idOf(p.subject))) subIds.add(idOf(p.subject));
      if (Types.ObjectId.isValid(idOf(p.teacher))) teacherIds.add(idOf(p.teacher));
    }
    const [subs, teachers] = await Promise.all([
      subIds.size ? (await this.subjectModelOf()).find({ _id: { $in: [...subIds].map((i) => new Types.ObjectId(i)) } }).select('name code').lean() : [],
      teacherIds.size ? (await this.teacherModelOf()).find({ _id: { $in: [...teacherIds].map((i) => new Types.ObjectId(i)) } }).select('firstName lastName').lean() : [],
    ]);
    const sMap = new Map((subs as any[]).map((x) => [String(x._id), x]));
    const tMap = new Map((teachers as any[]).map((x) => [String(x._id), x]));
    for (const r of rows) for (const p of r.schedule || []) {
      const sub = sMap.get(idOf(p.subject));
      const t = tMap.get(idOf(p.teacher));
      if (sub) { p.subject = { _id: sub._id, name: sub.name, code: sub.code }; p.subjectName = sub.name; }
      if (t) { p.teacher = { _id: t._id, firstName: t.firstName, lastName: t.lastName }; p.teacherName = `${t.firstName || ''} ${t.lastName || ''}`.trim(); }
    }
    return rows;
  }

  async findByClass(classId: string, section: string, academicYearId: string) {
    const timetable = await (await this.timetableModelOf())
      .findOne({
        class: new Types.ObjectId(classId),
        section,
        academicYear: new Types.ObjectId(academicYearId),
        isActive: true,
      })
      .populate('class', 'name grade')
      .populate('academicYear', 'name startDate endDate')
      .populate('schedule.subject', 'name code')
      .populate('schedule.teacher', 'firstName lastName email')
      .exec();

    if (!timetable) {
      throw new NotFoundException('Timetable not found for this class');
    }

    return (await this.withPeriodNames([timetable]))[0];
  }

  private async findTeacherScheduleConflicts(
    schedule: TeacherConflictPeriod[],
    academicYearId: string,
    schoolId: string,
    context?: TenantContext,
    excludeTimetableId?: string,
  ): Promise<any[]> {
    const teacherIds = Array.from(
      new Set(
        schedule
          .map((period) => period.teacher?.toString())
          .filter((teacherId): teacherId is string => !!teacherId),
      ),
    );
    if (teacherIds.length === 0) return [];

    const timetableModel = await this.getTimetableModel(context);
    const query: any = {
      academicYear: new Types.ObjectId(academicYearId),
      isActive: true,
      'schedule.teacher': {
        $in: teacherIds.map((teacherId) => new Types.ObjectId(teacherId)),
      },
    };
    if (!context?.isTenantUser) {
      query.school = new Types.ObjectId(schoolId);
    }
    if (excludeTimetableId) {
      query._id = { $ne: new Types.ObjectId(excludeTimetableId) };
    }

    const existingTimetables = await timetableModel
      .find(query)
      .populate('class', 'name grade')
      .exec();
    const conflicts: any[] = [];

    for (const candidate of schedule) {
      const teacherId = candidate.teacher?.toString();
      if (!teacherId) continue;

      for (const timetable of existingTimetables) {
        for (const existingPeriod of timetable.schedule) {
          if (
            existingPeriod.teacher?.toString() === teacherId &&
            existingPeriod.day === candidate.day &&
            this.isTimeOverlap(
              candidate.startTime,
              candidate.endTime,
              existingPeriod.startTime,
              existingPeriod.endTime,
            )
          ) {
            conflicts.push({
              teacher: teacherId,
              day: candidate.day,
              time: `${candidate.startTime} - ${candidate.endTime}`,
              conflictingClass: timetable.class,
              conflictingSection: timetable.section,
              className: `${(timetable.class as any)?.name || 'another class'}${timetable.section ? ' ' + timetable.section : ''}`,
            });
          }
        }
      }
    }
    if (conflicts.length) {
      // names, so the message can say who is busy (not just that someone is)
      try {
        const Teacher = await this.getTeacherModel(context);
        const ts: any[] = await Teacher.find({ _id: { $in: [...new Set(conflicts.map((c) => c.teacher))].map((x) => new Types.ObjectId(x)) } }).select('firstName lastName').lean();
        const name = new Map(ts.map((t) => [String(t._id), `${t.firstName || ''} ${t.lastName || ''}`.trim()]));
        for (const c of conflicts) c.teacherName = name.get(String(c.teacher)) || 'That teacher';
      } catch { /* names are a nicety */ }
    }
    return conflicts;
  }

  /** "ZZ One already teaches class 9 A on Friday at 08:00 - 08:45." */
  private conflictMessage(conflicts: any[]): string {
    const c = conflicts[0];
    if (!c) return 'Teacher schedule conflicts detected';
    const day = String(c.day || '').charAt(0).toUpperCase() + String(c.day || '').slice(1);
    const more = conflicts.length > 1 ? ` (and ${conflicts.length - 1} more)` : '';
    return `${c.teacherName || 'That teacher'} already teaches ${c.className || 'another class'} on ${day} at ${c.time}${more}. Pick another teacher or another period.`;
  }

  async update(
    id: string,
    updateTimetableDto: UpdateTimetableDto,
    schoolId: string,
    modifiedBy: string,
    context?: TenantContext,
  ) {
    try {
      const timetableModel = await this.getTimetableModel(context);
      const classModel = await this.getClassModel(context);
      const academicYearModel = await this.getAcademicYearModel(context);
      const timetableQuery: any = {
        _id: new Types.ObjectId(id),
      };
      if (!context?.isTenantUser) {
        timetableQuery.school = new Types.ObjectId(schoolId);
      }
      const timetable = await timetableModel.findOne(timetableQuery);

      if (!timetable) {
        throw new NotFoundException('Timetable not found');
      }

      if (updateTimetableDto.class) {
        const classQuery: any = {
          _id: new Types.ObjectId(updateTimetableDto.class),
        };
        if (!context?.isTenantUser) {
          classQuery.school = new Types.ObjectId(schoolId);
        }
        const classExists = await classModel.findOne(classQuery);

        if (!classExists) {
          throw new NotFoundException('Class not found');
        }
      }

      if (updateTimetableDto.academicYear) {
        const academicYearQuery: any = {
          _id: new Types.ObjectId(updateTimetableDto.academicYear),
        };
        if (!context?.isTenantUser) {
          academicYearQuery.school = new Types.ObjectId(schoolId);
        }
        const academicYearExists = await academicYearModel.findOne(academicYearQuery);

        if (!academicYearExists) {
          throw new NotFoundException('Academic year not found');
        }
      }

      this.checkDayPlan(updateTimetableDto);
      const {
        allowTeacherConflicts = false,
        ...timetableUpdateInput
      } = updateTimetableDto;
      const willBeActive = updateTimetableDto.isActive ?? timetable.isActive;
      const academicYearChanged =
        updateTimetableDto.academicYear !== undefined &&
        updateTimetableDto.academicYear.toString() !==
          timetable.academicYear.toString();
      const isBeingActivated =
        updateTimetableDto.isActive === true && !timetable.isActive;
      if (
        willBeActive &&
        !allowTeacherConflicts &&
        (updateTimetableDto.schedule !== undefined ||
          academicYearChanged ||
          isBeingActivated)
      ) {
        const fullSchedule: TeacherConflictPeriod[] = (
          updateTimetableDto.schedule || timetable.schedule
        ).map((period) => ({
          periodNumber: period.periodNumber,
          day: period.day,
          teacher: period.teacher?.toString(),
          startTime: period.startTime,
          endTime: period.endTime,
        }));
        const checkAllPeriods =
          !updateTimetableDto.schedule ||
          academicYearChanged ||
          isBeingActivated;
        const scheduleToCheck = checkAllPeriods
          ? fullSchedule
          : fullSchedule.filter((candidate) => {
              const previousPeriod = timetable.schedule.find(
                (period) =>
                  period.day === candidate.day &&
                  period.periodNumber === candidate.periodNumber,
              );
              return (
                !previousPeriod ||
                previousPeriod.teacher?.toString() !==
                  candidate.teacher?.toString() ||
                previousPeriod.startTime !== candidate.startTime ||
                previousPeriod.endTime !== candidate.endTime
              );
            });

        if (scheduleToCheck.length > 0) {
          const conflicts = await this.findTeacherScheduleConflicts(
            scheduleToCheck,
            updateTimetableDto.academicYear || timetable.academicYear.toString(),
            schoolId,
            context,
            id,
          );
          if (conflicts.length > 0) {
            throw new ConflictException({
              message: this.conflictMessage(conflicts),
              conflicts,
            });
          }
        }
      }

      const updateData: any = {
        ...timetableUpdateInput,
        lastModifiedBy: new Types.ObjectId(modifiedBy),
      };

      if (updateTimetableDto.class) {
        updateData.class = new Types.ObjectId(updateTimetableDto.class);
      }

      if (updateTimetableDto.academicYear) {
        updateData.academicYear = new Types.ObjectId(
          updateTimetableDto.academicYear,
        );
      }

      if (updateTimetableDto.schedule) {
        updateData.schedule = updateTimetableDto.schedule.map((period) => ({
          day: period.day,
          periodNumber: period.periodNumber,
          periodType: period.periodType,
          subject: period.subject
            ? new Types.ObjectId(period.subject)
            : undefined,
          teacher: period.teacher
            ? new Types.ObjectId(period.teacher)
            : undefined,
          startTime: period.startTime,
          endTime: period.endTime,
          room: period.room,
          duration: period.duration,
          notes: period.notes,
        }));
      }

      const updatedTimetable = await timetableModel
        .findByIdAndUpdate(id, updateData, { new: true })
        .populate('class', 'name grade')
        .populate('academicYear', 'name startDate endDate')
        .populate('schedule.subject', 'name code')
        .populate('schedule.teacher', 'firstName lastName email')
        .exec();

      return updatedTimetable;
    } catch (error) {
      if (error instanceof NotFoundException || error instanceof ConflictException || error instanceof BadRequestException) {
        throw error;
      }
      throw new BadRequestException(
        'Could not save the timetable: ' + error.message,
      );
    }
  }

  async delete(id: string, schoolId: string) {
    const timetable = await (await this.timetableModelOf()).findOne({
      _id: new Types.ObjectId(id),
      school: new Types.ObjectId(schoolId),
    });

    if (!timetable) {
      throw new NotFoundException('Timetable not found');
    }

    await (await this.timetableModelOf()).findByIdAndDelete(id);

    return { message: 'Timetable deleted successfully' };
  }

  async addPeriod(
    timetableId: string,
    day: DayOfWeek,
    periodDto: AddPeriodDto,
  ) {
    try {
      const timetable = await (await this.timetableModelOf()).findById(
        new Types.ObjectId(timetableId),
      );

      if (!timetable) {
        throw new NotFoundException('Timetable not found');
      }

      const newPeriod = {
        day,
        periodNumber: periodDto.periodNumber,
        periodType: periodDto.periodType,
        subject: periodDto.subject
          ? new Types.ObjectId(periodDto.subject)
          : undefined,
        teacher: periodDto.teacher
          ? new Types.ObjectId(periodDto.teacher)
          : undefined,
        startTime: periodDto.startTime,
        endTime: periodDto.endTime,
        room: periodDto.room,
        duration: periodDto.duration,
        notes: periodDto.notes,
      };

      timetable.schedule.push(newPeriod as any);
      await timetable.save();

      return await (await this.timetableModelOf())
        .findById(timetableId)
        .populate('schedule.subject', 'name code')
        .populate('schedule.teacher', 'firstName lastName email')
        .exec();
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      throw new BadRequestException('Failed to add period: ' + error.message);
    }
  }

  async updatePeriod(
    timetableId: string,
    day: DayOfWeek,
    periodIndex: number,
    periodDto: AddPeriodDto,
  ) {
    try {
      const timetable = await (await this.timetableModelOf()).findById(
        new Types.ObjectId(timetableId),
      );

      if (!timetable) {
        throw new NotFoundException('Timetable not found');
      }

      const periodToUpdate = timetable.schedule.find(
        (p, index) => p.day === day && index === periodIndex,
      );

      if (!periodToUpdate) {
        throw new NotFoundException('Period not found');
      }

      const updatedPeriod = {
        day,
        periodNumber: periodDto.periodNumber,
        periodType: periodDto.periodType,
        subject: periodDto.subject
          ? new Types.ObjectId(periodDto.subject)
          : undefined,
        teacher: periodDto.teacher
          ? new Types.ObjectId(periodDto.teacher)
          : undefined,
        startTime: periodDto.startTime,
        endTime: periodDto.endTime,
        room: periodDto.room,
        duration: periodDto.duration,
        notes: periodDto.notes,
      };

      timetable.schedule[periodIndex] = updatedPeriod as any;
      await timetable.save();

      return await (await this.timetableModelOf())
        .findById(timetableId)
        .populate('schedule.subject', 'name code')
        .populate('schedule.teacher', 'firstName lastName email')
        .exec();
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      throw new BadRequestException(
        'Failed to update period: ' + error.message,
      );
    }
  }

  async removePeriod(timetableId: string, day: DayOfWeek, periodIndex: number) {
    try {
      const timetable = await (await this.timetableModelOf()).findById(
        new Types.ObjectId(timetableId),
      );

      if (!timetable) {
        throw new NotFoundException('Timetable not found');
      }

      const periodToRemove = timetable.schedule.find(
        (p, index) => p.day === day && index === periodIndex,
      );

      if (!periodToRemove) {
        throw new NotFoundException('Period not found');
      }

      timetable.schedule.splice(periodIndex, 1);
      await timetable.save();

      return await (await this.timetableModelOf())
        .findById(timetableId)
        .populate('schedule.subject', 'name code')
        .populate('schedule.teacher', 'firstName lastName email')
        .exec();
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      throw new BadRequestException(
        'Failed to remove period: ' + error.message,
      );
    }
  }

  async getTeacherTimetable(teacherId: string, academicYearId: string) {
    const timetables = await (await this.timetableModelOf())
      .find({
        'schedule.teacher': new Types.ObjectId(teacherId),
        academicYear: new Types.ObjectId(academicYearId),
        isActive: true,
      })
      .populate('class', 'name grade')
      .populate('academicYear', 'name startDate endDate')
      .populate('schedule.subject', 'name code')
      .exec();

    const named = await this.withPeriodNames(timetables);
    const teacherSchedule = named.flatMap((timetable: any) => {
      return timetable.schedule
        .filter((period: any) => String(period.teacher?._id || period.teacher || '') === teacherId.toString())
        .map((period: any) => ({
          timetableId: timetable._id,
          class: timetable.class,
          section: timetable.section,
          day: period.day,
          periodNumber: period.periodNumber,
          periodType: period.periodType,
          subject: period.subject,
          subjectName: period.subjectName || '',
          startTime: period.startTime,
          endTime: period.endTime,
          room: period.room,
          duration: period.duration,
          notes: period.notes,
        }));
    });

    return {
      teacherId,
      academicYearId,
      schedule: teacherSchedule,
    };
  }

  async checkConflicts(timetableId: string) {
    const timetable = await (await this.timetableModelOf()).findById(
      new Types.ObjectId(timetableId),
    );

    if (!timetable) {
      throw new NotFoundException('Timetable not found');
    }

    const conflicts: any[] = [];

    for (const period of timetable.schedule) {
      if (period.teacher) {
        const teacherConflicts = await (await this.timetableModelOf())
          .find({
            _id: { $ne: timetable._id },
            school: timetable.school,
            academicYear: timetable.academicYear,
            isActive: true,
            'schedule.teacher': period.teacher,
            'schedule.day': period.day,
          })
          .populate('class', 'name grade')
          .exec();

        for (const conflictTimetable of teacherConflicts) {
          const conflictPeriods = conflictTimetable.schedule.filter(
            (p) =>
              p.teacher?.toString() === period.teacher?.toString() &&
              p.day === period.day &&
              this.isTimeOverlap(
                period.startTime,
                period.endTime,
                p.startTime,
                p.endTime,
              ),
          );

          if (conflictPeriods.length > 0) {
            conflicts.push({
              type: 'teacher',
              teacher: period.teacher,
              day: period.day,
              time: `${period.startTime} - ${period.endTime}`,
              conflictingClass: conflictTimetable.class,
              conflictingSection: conflictTimetable.section,
            });
          }
        }
      }

      if (period.room) {
        const roomConflicts = await (await this.timetableModelOf())
          .find({
            _id: { $ne: timetable._id },
            school: timetable.school,
            academicYear: timetable.academicYear,
            isActive: true,
            'schedule.room': period.room,
            'schedule.day': period.day,
          })
          .populate('class', 'name grade')
          .exec();

        for (const conflictTimetable of roomConflicts) {
          const conflictPeriods = conflictTimetable.schedule.filter(
            (p) =>
              p.room === period.room &&
              p.day === period.day &&
              this.isTimeOverlap(
                period.startTime,
                period.endTime,
                p.startTime,
                p.endTime,
              ),
          );

          if (conflictPeriods.length > 0) {
            conflicts.push({
              type: 'room',
              room: period.room,
              day: period.day,
              time: `${period.startTime} - ${period.endTime}`,
              conflictingClass: conflictTimetable.class,
              conflictingSection: conflictTimetable.section,
            });
          }
        }
      }
    }

    return {
      timetableId,
      hasConflicts: conflicts.length > 0,
      conflicts,
    };
  }

  async getAvailableTeachers(
    day: DayOfWeek,
    periodTime: string,
    schoolId: string,
  ) {
    const [startTime, endTime] = periodTime.split('-').map((t) => t.trim());

    const allTeachers = await (await this.teacherModelOf())
      .find({
        school: new Types.ObjectId(schoolId),
        status: 'active',
      })
      .select('firstName lastName email employeeId')
      .exec();

    const busyTeachers = await (await this.timetableModelOf())
      .find({
        school: new Types.ObjectId(schoolId),
        isActive: true,
        'schedule.day': day,
      })
      .exec();

    const busyTeacherIds = new Set();

    for (const timetable of busyTeachers) {
      for (const period of timetable.schedule) {
        if (
          period.day === day &&
          period.teacher &&
          this.isTimeOverlap(
            startTime,
            endTime,
            period.startTime,
            period.endTime,
          )
        ) {
          busyTeacherIds.add(period.teacher.toString());
        }
      }
    }

    const availableTeachers = allTeachers.filter(
      (teacher) => !busyTeacherIds.has(teacher._id.toString()),
    );

    return {
      day,
      periodTime,
      availableTeachers,
      totalAvailable: availableTeachers.length,
    };
  }

  async getAvailableRooms(
    day: DayOfWeek,
    periodTime: string,
    schoolId: string,
  ) {
    const [startTime, endTime] = periodTime.split('-').map((t) => t.trim());

    const allTimetables = await (await this.timetableModelOf())
      .find({
        school: new Types.ObjectId(schoolId),
        isActive: true,
        'schedule.day': day,
      })
      .exec();

    const allRooms = new Set<string>();
    const busyRooms = new Set<string>();

    for (const timetable of allTimetables) {
      for (const period of timetable.schedule) {
        if (period.room) {
          allRooms.add(period.room);

          if (
            period.day === day &&
            this.isTimeOverlap(
              startTime,
              endTime,
              period.startTime,
              period.endTime,
            )
          ) {
            busyRooms.add(period.room);
          }
        }
      }
    }

    const availableRooms = Array.from(allRooms).filter(
      (room) => !busyRooms.has(room),
    );

    return {
      day,
      periodTime,
      availableRooms,
      totalAvailable: availableRooms.length,
    };
  }

  // ─────────────────────────── planning helpers ───────────────────────────

  /** subjects taught in a class (and section) with the teachers assigned to each */
  async teachingPlan(classId: string, section: string | undefined, academicYearId: string | undefined, context?: TenantContext) {
    if (!Types.ObjectId.isValid(classId)) throw new BadRequestException('Pick the class again from the list.');
    const cid = new Types.ObjectId(classId);
    const [Klass, Subject, Teacher] = await Promise.all([this.getClassModel(context), this.getSubjectModel(context), this.getTeacherModel(context)]);
    const cls: any = await Klass.findById(cid).select('name sections').lean();
    if (!cls) throw new NotFoundException('Class not found');
    const teachers: any[] = await Teacher.find({ isActive: { $ne: false }, status: { $nin: ['inactive', 'resigned', 'terminated'] } })
      .select('firstName lastName subjects subjectAssignments').lean();
    const sameYear = (a: any) => !a.academicYear || !academicYearId || String(a.academicYear) === String(academicYearId);
    const coversSection = (a: any) => !section || !(a.sections || []).length || (a.sections || []).includes(section);
    const assignedHere = (t: any, sid: string) => (t.subjectAssignments || []).some((a: any) => String(a.subject) === sid && String(a.class) === String(cid) && sameYear(a) && coversSection(a));
    const assignedSubjectIds = new Set<string>();
    for (const t of teachers) for (const a of t.subjectAssignments || []) if (String(a.class) === String(cid) && sameYear(a) && coversSection(a)) assignedSubjectIds.add(String(a.subject));
    const subjects: any[] = await Subject.find({
      isActive: { $ne: false },
      $or: [{ classes: cid }, { _id: { $in: [...assignedSubjectIds].map((x) => new Types.ObjectId(x)) } }],
    }).select('name code hoursPerWeek').sort({ name: 1 }).lean();
    const name = (t: any) => `${t.firstName || ''} ${t.lastName || ''}`.trim();
    // the class teacher of this section: the class-teacher assignment, or the teacher set on the section itself
    let classTeacherId: string | undefined;
    try {
      const CTA: any = await this.tenantDatabaseService.getTenantModel<any>((context as any)?.schoolCode || currentSchoolCode(), 'ClassTeacherAssignment');
      const q: any = { class: cid, isClassTeacher: true, isActive: true };
      if (section) q.section = section;
      if (academicYearId && Types.ObjectId.isValid(academicYearId)) q.academicYear = new Types.ObjectId(academicYearId);
      const a: any = await CTA.findOne(q).select('teacher').lean();
      if (a?.teacher) classTeacherId = String(a.teacher);
    } catch { /* no assignments collection */ }
    if (!classTeacherId) {
      const sec = (cls.sections || []).find((x: any) => x.name === section);
      if (sec?.classTeacher) classTeacherId = String(sec.classTeacher);
    }
    const ctDoc = classTeacherId ? teachers.find((t) => String(t._id) === classTeacherId) : undefined;
    return {
      class: { _id: String(cid), name: cls.name, sections: (cls.sections || []).map((x: any) => x.name) },
      section: section || '',
      classTeacher: ctDoc ? { _id: String(ctDoc._id), name: name(ctDoc) } : null,
      subjects: subjects.map((sub) => {
        const sid = String(sub._id);
        const assigned = teachers.filter((t) => assignedHere(t, sid)).map((t) => ({ _id: String(t._id), name: name(t) }));
        // teachers who list the subject but are not assigned to this class: offered, never auto-picked
        const canTeach = teachers.filter((t) => !assignedHere(t, sid) && (t.subjects || []).some((x: any) => String(x) === sid)).map((t) => ({ _id: String(t._id), name: name(t) }));
        return { _id: sid, name: sub.name, code: sub.code, hoursPerWeek: sub.hoursPerWeek || 0, teachers: assigned, canTeach };
      }),
    };
  }

  /**
   * Make a week for one or more sections: each subject gets its periods, spread over the days,
   * taught by its assigned teacher, never at a time that teacher already teaches elsewhere.
   */
  async autoFill(dto: any, schoolId: string, userId: string, context?: TenantContext) {
    this.checkDayPlan({ timeSlots: dto.timeSlots });
    const mins = (t: string) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
    const Klass = await this.getClassModel(context);
    const TT = await this.getTimetableModel(context);
    const cls: any = await Klass.findById(dto.classId).select('name sections').lean();
    if (!cls) throw new NotFoundException('Class not found');
    const classSections: string[] = (cls.sections || []).map((x: any) => x.name);
    const targets: string[] = dto.sections?.length ? dto.sections : (classSections.length ? classSections : ['']);
    const bad = targets.filter((x) => x && classSections.length && !classSections.includes(x));
    if (bad.length) throw new BadRequestException(`${cls.name} has no section ${bad.join(', ')}.`);
    const order = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
    const days: string[] = [...new Set<string>(dto.workingDays)].sort((a, b) => order.indexOf(a) - order.indexOf(b));
    const periods = [...dto.timeSlots].filter((t: any) => !t.isBreak).sort((a: any, b: any) => mins(a.startTime) - mins(b.startTime));
    if (!periods.length) throw new BadRequestException('The school day needs at least one period (not only breaks).');
    const maxPerDay = Math.max(1, Number(dto.maxPerDay) || 2);
    const ay = new Types.ObjectId(dto.academicYearId);

    // what every teacher already teaches in other classes this year
    const others: any[] = await TT.find({ academicYear: ay, isActive: true, $nor: [{ class: new Types.ObjectId(dto.classId), section: { $in: targets } }] })
      .select('class section schedule').lean();
    const busy = new Map<string, { day: string; s: number; e: number; where: string }[]>();
    const classNames = new Map<string, string>();
    const markBusy = (teacher: any, day: string, st: string, en: string, where: string) => {
      if (!teacher) return;
      const k = String(teacher); if (!busy.has(k)) busy.set(k, []);
      busy.get(k)!.push({ day, s: mins(st), e: mins(en), where });
    };
    for (const t of others) for (const p of t.schedule || []) markBusy(p.teacher, p.day, p.startTime, p.endTime, String(t.class));
    const isFree = (teacher: string, day: string, st: string, en: string) =>
      !(busy.get(teacher) || []).some((b) => b.day === day && mins(st) < b.e && mins(en) > b.s);

    // every class teacher in the school: when the first-period rule is on, their first period is kept for their own class
    const classTeachers = new Set<string>();
    if (Number(dto.classTeacherFirstDays) > 0) {
      try {
        const CTA: any = await this.tenantDatabaseService.getTenantModel<any>((context as any)?.schoolCode || currentSchoolCode(), 'ClassTeacherAssignment');
        for (const a of await CTA.find({ isClassTeacher: true, isActive: true, academicYear: ay }).select('teacher').lean()) classTeachers.add(String(a.teacher));
      } catch { /* none */ }
      for (const c of await Klass.find({}).select('sections').lean()) for (const x of (c as any).sections || []) if (x.classTeacher) classTeachers.add(String(x.classTeacher));
    }

    const results: any[] = [];
    for (const section of targets) {
      const plan = await this.teachingPlan(dto.classId, section || undefined, dto.academicYearId, context);
      const warnings: string[] = [];
      const label = `${cls.name}${section ? ' · ' + section : ''}`;
      if (!plan.subjects.length) {
        results.push({ section, label, schedule: [], placed: 0, wanted: 0, warnings: [`${label} has no subjects yet. Link subjects to this class first.`], saved: false });
        continue;
      }
      const existing: any = await TT.findOne({ class: new Types.ObjectId(dto.classId), section, academicYear: ay, isActive: true }).lean();
      const cells = new Map<string, any>(); // "day|periodNumber" -> entry
      const keyOf = (d: string, n: number) => `${d}|${n}`;
      if (dto.keepExisting && existing) {
        for (const p of existing.schedule || []) {
          const slot = periods.find((x: any) => x.periodNumber === p.periodNumber);
          if (!slot || !days.includes(p.day)) continue;
          cells.set(keyOf(p.day, p.periodNumber), { ...p, startTime: slot.startTime, endTime: slot.endTime });
        }
      }
      for (const p of cells.values()) markBusy(p.teacher, p.day, p.startTime, p.endTime, `${dto.classId}|${section}`);
      const keptSize = cells.size;

      // how many periods each subject gets this week
      const total = days.length * periods.length;
      const free = total - cells.size;
      const given = dto.periodsPerSubject || {};
      const keptCount = new Map<string, number>();
      for (const p of cells.values()) keptCount.set(String(p.subject), (keptCount.get(String(p.subject)) || 0) + 1);
      const want = new Map<string, number>();
      const open: any[] = [];
      for (const sub of plan.subjects) {
        const n = Number.isFinite(+given[sub._id]) && given[sub._id] !== null && given[sub._id] !== '' ? Math.max(0, Math.floor(+given[sub._id])) : (sub.hoursPerWeek > 0 ? sub.hoursPerWeek : -1);
        if (n >= 0) want.set(sub._id, Math.max(0, n - (keptCount.get(sub._id) || 0))); else open.push(sub);
      }
      const fixed = [...want.values()].reduce((a, b) => a + b, 0);
      if (open.length) {
        // subjects without a set number get a fair share: never more than an even split of the week
        const fair = Math.ceil(total / plan.subjects.length);
        const left = Math.max(0, free - fixed);
        const share = Math.min(fair, Math.floor(left / open.length));
        let extra = share < fair ? Math.min(left - share * open.length, open.length) : 0;
        for (const sub of open) { want.set(sub._id, Math.max(0, share + (extra-- > 0 ? 1 : 0) - (keptCount.get(sub._id) || 0))); }
      }
      const wanted = [...want.values()].reduce((a, b) => a + b, 0);
      if (wanted > free) {
        // more asked than the week holds: shrink every subject fairly instead of letting the first ones take it all
        const scale = free / wanted;
        const ids = [...want.keys()];
        let used = 0;
        for (const id of ids) { const v = Math.floor(want.get(id)! * scale); want.set(id, v); used += v; }
        for (const id of [...ids].sort((a, b) => (want.get(b)! - want.get(a)!))) { if (used >= free) break; want.set(id, want.get(id)! + 1); used++; }
        warnings.push(`The subjects ask for ${wanted} periods but the week has ${free} free. Each subject was given a fair part.`);
      }

      // subjects with the fewest teacher choices and the most periods go first
      const subs = plan.subjects.filter((x: any) => (want.get(x._id) || 0) > 0)
        .sort((a: any, b: any) => (a.teachers.length || 99) - (b.teachers.length || 99) || (want.get(b._id)! - want.get(a._id)!));
      for (const sub of plan.subjects) if (!sub.teachers.length && (want.get(sub._id) || 0) > 0)
        warnings.push(`${sub.name} has no teacher assigned for ${label}. Its periods were placed without a teacher.`);

      const perDay = (sid: string, d: string) => [...cells.values()].filter((p) => String(p.subject) === sid && p.day === d).length;

      // ── the class teacher's first periods ──
      const ctWant = Math.min(Math.max(0, Math.floor(Number(dto.classTeacherFirstDays) || 0)), days.length);
      const ctPlaced: string[] = [];
      if (ctWant > 0) {
        const ct = (plan as any).classTeacher as { _id: string; name: string } | null;
        const first = periods[0];
        const ctSubjects = ct ? plan.subjects.filter((x: any) => x.teachers.some((t: any) => t._id === ct._id)) : [];
        if (!ct) warnings.push(`${label} has no class teacher set, so the first periods were filled like the others.`);
        else if (!ctSubjects.length) warnings.push(`${ct.name} is the class teacher of ${label} but is not assigned to teach any subject here, so the first periods were filled like the others.`);
        else {
          // days already given to the class teacher (kept periods) count
          for (const d of days) { const c = cells.get(keyOf(d, first.periodNumber)); if (c && String(c.teacher || '') === ct._id) ctPlaced.push(d); }
          // preferred days spread over the week (3 of 5 → Mon, Wed, Fri), the rest as fall-backs
          const spread: string[] = [];
          for (let i = 0; i < ctWant; i++) spread.push(days[ctWant === 1 ? 0 : Math.round((i * (days.length - 1)) / (ctWant - 1))]);
          const tryOrder = [...new Set([...spread, ...days])];
          let busyElsewhere = 0;
          for (const d of tryOrder) {
            if (ctPlaced.length >= ctWant) break;
            if (ctPlaced.includes(d) || cells.has(keyOf(d, first.periodNumber))) continue;
            if (!isFree(ct._id, d, first.startTime, first.endTime)) { busyElsewhere++; continue; }
            // the class teacher's subject with the most periods still to give
            const sub = [...ctSubjects].sort((a: any, b: any) => (want.get(b._id) || 0) - (want.get(a._id) || 0))[0];
            if (!((want.get(sub._id) || 0) > 0)) { warnings.push(`${ct.name}'s subjects in ${label} have no periods left for more first periods; give them more periods a week.`); break; }
            cells.set(keyOf(d, first.periodNumber), {
              day: d, periodNumber: first.periodNumber, periodType: 'lecture', subject: new Types.ObjectId(sub._id), teacher: new Types.ObjectId(ct._id),
              startTime: first.startTime, endTime: first.endTime, duration: mins(first.endTime) - mins(first.startTime),
            });
            markBusy(ct._id, d, first.startTime, first.endTime, `${dto.classId}|${section}`);
            want.set(sub._id, (want.get(sub._id) || 0) - 1);
            ctPlaced.push(d);
          }
          if (ctPlaced.length < ctWant) {
            warnings.push(busyElsewhere
              ? `${ct.name} takes the first period on ${ctPlaced.length} of ${ctWant} days here: on the other days they already teach another class at that time (for example as class teacher of another section).`
              : `${ct.name} takes the first period on ${ctPlaced.length} of ${ctWant} days here.`);
          }
        }
      }
      const sameNext = (sid: string, d: string, idx: number) =>
        [idx - 1, idx + 1].some((j) => j >= 0 && j < periods.length && String(cells.get(keyOf(d, periods[j].periodNumber))?.subject || '') === sid);
      const load = new Map<string, number>();
      let placed = 0;
      // hand out one period at a time, round-robin over subjects, so no subject is squeezed to the end
      const remaining = new Map(subs.map((x: any) => [x._id, want.get(x._id)!]));
      const shortBy = new Map<string, number>();
      let progress = true;
      while (progress) {
        progress = false;
        for (const sub of subs) {
          if (!(remaining.get(sub._id)! > 0)) continue;
          let done = false;
          for (const strict of [2, 1, 0]) {
            const dayOrder = [...days].sort((a, b) => perDay(sub._id, a) - perDay(sub._id, b) || days.indexOf(a) - days.indexOf(b));
            for (const d of dayOrder) {
              if (strict >= 1 && perDay(sub._id, d) >= maxPerDay) continue;
              for (let i = 0; i < periods.length && !done; i++) {
                const slot = periods[i];
                if (cells.has(keyOf(d, slot.periodNumber))) continue;
                if (strict >= 2 && sameNext(sub._id, d, i)) continue;
                let teacher: string | undefined;
                if (sub.teachers.length) {
                  const choice = [...sub.teachers].sort((a: any, b: any) => (load.get(a._id) || 0) - (load.get(b._id) || 0))
                    .find((t: any) => isFree(t._id, d, slot.startTime, slot.endTime)
                      // a class teacher's first period stays free for their own class (the days chosen for it are filled above)
                      && !(strict >= 1 && ctWant > 0 && i === 0 && classTeachers.has(t._id)));
                  if (!choice) continue; // every teacher of this subject is busy then
                  teacher = choice._id;
                }
                cells.set(keyOf(d, slot.periodNumber), {
                  day: d, periodNumber: slot.periodNumber, periodType: 'lecture', subject: new Types.ObjectId(sub._id),
                  ...(teacher ? { teacher: new Types.ObjectId(teacher) } : {}),
                  startTime: slot.startTime, endTime: slot.endTime, duration: mins(slot.endTime) - mins(slot.startTime),
                });
                if (teacher) { markBusy(teacher, d, slot.startTime, slot.endTime, `${dto.classId}|${section}`); load.set(teacher, (load.get(teacher) || 0) + 1); }
                done = true;
              }
              if (done) break;
            }
            if (done) break;
          }
          if (done) { remaining.set(sub._id, remaining.get(sub._id)! - 1); placed++; progress = true; }
          else { shortBy.set(sub._id, remaining.get(sub._id)!); remaining.set(sub._id, 0); }
        }
      }
      const anyEmpty = days.some((d) => periods.some((p: any) => !cells.has(keyOf(d, p.periodNumber))));
      for (const [sid, n] of shortBy) {
        const sub = plan.subjects.find((x: any) => x._id === sid);
        warnings.push(anyEmpty
          ? `${sub?.name}: ${n} ${n === 1 ? 'period' : 'periods'} could not be placed, because its teacher is teaching other classes at every free time.`
          : `${sub?.name}: ${n} ${n === 1 ? 'period' : 'periods'} did not fit; the week is full.`);
      }
      const schedule = [...cells.values()].sort((a, b) => days.indexOf(a.day) - days.indexOf(b.day) || a.periodNumber - b.periodNumber);
      const emptyLeft = total - schedule.length;
      if (emptyLeft > 0 && !shortBy.size && wanted <= free) warnings.push(`${emptyLeft} ${emptyLeft === 1 ? 'period is' : 'periods are'} left free. Give a subject more periods a week to fill ${emptyLeft === 1 ? 'it' : 'them'}.`);
      const result: any = { section, label, classTeacher: (plan as any).classTeacher?.name || null, classTeacherFirst: ctPlaced.length, schedule, placed: schedule.length, added: placed, kept: keptSize, wanted: Math.min(total, wanted + keptSize), free: total - schedule.length, warnings, saved: false };

      if (dto.save) {
        const starts = periods.map((p: any) => p.startTime), ends = periods.map((p: any) => p.endTime);
        const dur = mins(periods[0].endTime) - mins(periods[0].startTime);
        const breaks = dto.timeSlots.filter((t: any) => t.isBreak);
        const payload: any = {
          academicYear: dto.academicYearId, class: dto.classId, section, effectiveFrom: new Date().toISOString(), workingDays: days,
          timeSlots: dto.timeSlots.map((t: any) => ({ periodNumber: t.periodNumber, startTime: t.startTime, endTime: t.endTime, isBreak: !!t.isBreak, breakName: t.breakName || undefined })),
          timings: { schoolStartTime: [...starts, ...breaks.map((b: any) => b.startTime)].sort()[0], schoolEndTime: [...ends, ...breaks.map((b: any) => b.endTime)].sort().slice(-1)[0], periodDuration: Math.max(1, dur), breakDuration: 15, lunchDuration: 30 },
          breaks: breaks.map((b: any) => ({ name: b.breakName || 'Break', startTime: b.startTime, endTime: b.endTime, duration: Math.max(1, mins(b.endTime) - mins(b.startTime)), days })),
          schedule: schedule.map((p: any) => ({ day: p.day, periodNumber: p.periodNumber, periodType: p.periodType || 'lecture', subject: String(p.subject), teacher: p.teacher ? String(p.teacher) : undefined, startTime: p.startTime, endTime: p.endTime, duration: p.duration || dur, room: p.room })),
        };
        const doc: any = existing ? await this.update(String(existing._id), payload, schoolId, userId, context) : await this.create(payload, schoolId, userId, context);
        result.saved = true; result.timetableId = String(doc?._id || existing?._id || '');
      }
      results.push(result);
    }
    return { class: { _id: String(cls._id), name: cls.name }, results };
  }

  private isTimeOverlap(
    start1: string,
    end1: string,
    start2: string,
    end2: string,
  ): boolean {
    const parseTime = (time: string) => {
      const [hours, minutes] = time.split(':').map(Number);
      return hours * 60 + minutes;
    };

    const start1Minutes = parseTime(start1);
    const end1Minutes = parseTime(end1);
    const start2Minutes = parseTime(start2);
    const end2Minutes = parseTime(end2);

    return start1Minutes < end2Minutes && end1Minutes > start2Minutes;
  }
}
