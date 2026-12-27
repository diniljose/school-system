import { SubjectTeachingService } from './subject-teaching.service';
import {
  Optional,
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  Logger,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  Subject,
  SubjectDocument,
  AssessmentComponentCategory,
} from '../../database/schemas/subject.schema';
import { Class, ClassDocument } from '../../database/schemas/class.schema';
import {
  Teacher,
  TeacherDocument,
} from '../../database/schemas/teacher.schema';
import { CreateSubjectDto } from './dto/create-subject.dto';
import { UpdateSubjectDto } from './dto/update-subject.dto';
import { QuerySubjectDto } from './dto/query-subject.dto';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { ActivityLoggerService } from '../activity-logs/activity-logger.service';

export interface TenantContext {
  schoolId?: string;
  schoolCode?: string;
  isTenantUser?: boolean;
}

@Injectable()
export class SubjectsService {
  private readonly logger = new Logger(SubjectsService.name);
  
  constructor(
    @InjectModel(Subject.name) private subjectModel: Model<SubjectDocument>,
    @InjectModel(Class.name) private classModel: Model<ClassDocument>,
    @InjectModel(Teacher.name) private teacherModel: Model<TeacherDocument>,
    private tenantDatabaseService: TenantDatabaseService,
    private activityLogger: ActivityLoggerService,
    @Optional() private teaching?: SubjectTeachingService,
  ) {}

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

  private validateAssessmentScheme(
    scheme: { components: { name: string; category?: AssessmentComponentCategory; maxMarks: number }[]; passingMarks: number },
    label: string,
  ) {
    const components = scheme.components.map((component) => ({
      name: component.name.trim(),
      category: component.category || AssessmentComponentCategory.OTHER,
      maxMarks: Number(component.maxMarks),
    }));
    const totalMarks = components.reduce(
      (total, component) => total + component.maxMarks,
      0,
    );
    const names = components.map((component) => component.name.toLowerCase());

    if (
      components.some(
        (component) =>
          !component.name ||
          !Number.isFinite(component.maxMarks) ||
          component.maxMarks < 0,
      ) ||
      new Set(names).size !== names.length ||
      !Number.isFinite(Number(scheme.passingMarks)) ||
      scheme.passingMarks < 0 ||
      scheme.passingMarks > totalMarks ||
      totalMarks <= 0
    ) {
      throw new BadRequestException(
        `${label} must have unique component names, a positive total, and passing marks within the total`,
      );
    }

    return {
      components,
      passingMarks: Number(scheme.passingMarks),
      maxMarks: totalMarks,
    };
  }

  private async validateClassAssignments(
    classIds: string[],
    schoolId: string,
    context?: TenantContext,
  ): Promise<void> {
    const uniqueIds = [...new Set(classIds)];
    if (uniqueIds.length !== classIds.length) {
      throw new BadRequestException('A class can only be selected once');
    }
    if (uniqueIds.some((id) => !Types.ObjectId.isValid(id))) {
      throw new BadRequestException('One or more class IDs are invalid');
    }
    if (!uniqueIds.length) {
      return;
    }

    const classModel = await this.getClassModel(context);
    const classes = await classModel
      .find({ _id: { $in: uniqueIds.map((id) => new Types.ObjectId(id)) } })
      .select('_id school')
      .exec();

    if (classes.length !== uniqueIds.length) {
      throw new BadRequestException('One or more selected classes were not found');
    }
    if (
      !context?.isTenantUser &&
      classes.some((classEntity) => classEntity.school?.toString() !== schoolId)
    ) {
      throw new BadRequestException(
        'Subjects can only be assigned to classes in the same school',
      );
    }
  }

  private prepareAssessmentSettings(
    assessmentScheme: CreateSubjectDto['assessmentScheme'],
    classAssessmentSchemes: CreateSubjectDto['classAssessmentSchemes'] | undefined,
    classIds: string[],
    existingSchemes: Subject['classAssessmentSchemes'] = [],
  ): Partial<Subject> {
    const overrides = classAssessmentSchemes
      ? classAssessmentSchemes.map((override) => ({
          classId: override.classId,
          components: override.components,
          passingMarks: override.passingMarks,
        }))
      : (existingSchemes || []).map((override) => ({
          classId: override.class.toString(),
          components: override.components,
          passingMarks: override.passingMarks,
        }));

    if (
      classAssessmentSchemes &&
      overrides.some((override) => !classIds.includes(override.classId))
    ) {
      throw new BadRequestException(
        'Custom assessment setups can only be saved for classes assigned to this subject',
      );
    }

    const usedClassIds = new Set<string>();
    const normalizedOverrides = overrides
      .filter((override) => classIds.includes(override.classId))
      .map((override) => {
        if (usedClassIds.has(override.classId)) {
          throw new BadRequestException(
            'Only one custom assessment setup is allowed per class',
          );
        }
        usedClassIds.add(override.classId);
        const scheme = this.validateAssessmentScheme(
          override,
          'Class assessment setup',
        );
        return {
          class: new Types.ObjectId(override.classId),
          components: scheme.components,
          passingMarks: scheme.passingMarks,
        };
      });

    const result: Partial<Subject> = {
      classAssessmentSchemes: normalizedOverrides,
    };
    if (assessmentScheme) {
      const scheme = this.validateAssessmentScheme(
        assessmentScheme,
        'Default assessment setup',
      );
      result.assessmentScheme = {
        components: scheme.components,
        passingMarks: scheme.passingMarks,
      };
      result.maxMarks = scheme.maxMarks;
      result.passingMarks = scheme.passingMarks;
    }
    return result;
  }

  private async syncSubjectClasses(
    subjectId: Types.ObjectId,
    previousClassIds: string[],
    nextClassIds: string[],
    context?: TenantContext,
  ): Promise<void> {
    const previous = new Set(previousClassIds);
    const next = new Set(nextClassIds);
    const added = [...next].filter((id) => !previous.has(id));
    const removed = [...previous].filter((id) => !next.has(id));
    const classModel = await this.getClassModel(context);

    await Promise.all([
      added.length
        ? classModel.updateMany(
            { _id: { $in: added.map((id) => new Types.ObjectId(id)) } },
            { $addToSet: { subjects: subjectId } },
          )
        : Promise.resolve(),
      removed.length
        ? classModel.updateMany(
            { _id: { $in: removed.map((id) => new Types.ObjectId(id)) } },
            { $pull: { subjects: subjectId } },
          )
        : Promise.resolve(),
    ]);
  }

  async create(
    createSubjectDto: CreateSubjectDto,
    schoolId: string,
    context?: TenantContext,
    userId?: string,
  ): Promise<Subject> {
    try {
      const subjectModel = await this.getSubjectModel(context);
      
      const filter: any = { code: createSubjectDto.code };
      if (!context?.isTenantUser) {
        filter.school = new Types.ObjectId(schoolId);
      }
      
      const existingSubject = await subjectModel.findOne(filter);

      if (existingSubject) {
        throw new ConflictException('Subject with this code already exists');
      }

      const classIds = createSubjectDto.classes || [];
      await this.validateClassAssignments(classIds, schoolId, context);
      const {
        assessmentScheme,
        classAssessmentSchemes,
        ...subjectFields
      } = createSubjectDto;
      const subjectData: any = {
        ...subjectFields,
        ...this.prepareAssessmentSettings(
          assessmentScheme,
          classAssessmentSchemes,
          classIds,
        ),
        classes: classIds.map((id) => new Types.ObjectId(id)),
        teachers: createSubjectDto.teachers?.map(
          (id) => new Types.ObjectId(id),
        ),
        // Always set school - required by schema
        school: new Types.ObjectId(schoolId),
      };

      const newSubject = new subjectModel(subjectData);
      await newSubject.save();
      await this.syncSubjectClasses(
        newSubject._id,
        [],
        classIds,
        context,
      );

      // Log activity (non-blocking)
      if (userId) {
        this.activityLogger.crud('create', 'Subject', newSubject._id.toString(), {
          schoolId,
          userId,
          schoolCode: context?.schoolCode,
          isTenantUser: context?.isTenantUser,
        }, {
          resourceName: createSubjectDto.name,
          newData: { name: createSubjectDto.name, code: createSubjectDto.code },
        });
      }

      return newSubject;
    } catch (error) {
      if (
        error instanceof ConflictException ||
        error instanceof BadRequestException
      ) {
        throw error;
      }
      throw new BadRequestException(
        'Failed to create subject: ' + error.message,
      );
    }
  }

  async findAll(
    schoolId: string,
    query: QuerySubjectDto,
    context?: TenantContext,
  ): Promise<{
    data: Subject[];
    meta: { total: number; page: number; limit: number; totalPages: number };
  }> {
    const {
      type,
      isActive,
      classId,
      teacherId,
      search,
      page = 1,
      limit = 20,
    } = query;
    const skip = (page - 1) * limit;

    const subjectModel = await this.getSubjectModel(context);
    const filter: any = {};
    
    if (!context?.isTenantUser) {
      filter.school = new Types.ObjectId(schoolId);
    }

    if (type) {
      filter.type = type;
    }

    if (isActive !== undefined) {
      filter.isActive = isActive;
    }

    if (classId) {
      filter.classes = new Types.ObjectId(classId);
    }

    if (teacherId) {
      filter.teachers = new Types.ObjectId(teacherId);
    }

    if (search) {
      filter.$or = [
        { name: { $regex: search, $options: 'i' } },
        { code: { $regex: search, $options: 'i' } },
        { description: { $regex: search, $options: 'i' } },
      ];
    }

    const [subjects, total] = await Promise.all([
      subjectModel
        .find(filter)
        .populate('classes', 'name grade')
        .populate('teachers', 'firstName lastName employeeId')
        .sort({ name: 1 })
        .skip(skip)
        .limit(limit)
        .exec(),
      subjectModel.countDocuments(filter),
    ]);

    return {
      data: subjects,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async findOne(id: string, context?: TenantContext): Promise<Subject> {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException('Invalid subject ID');
    }

    const subjectModel = await this.getSubjectModel(context);
    const subject = await subjectModel
      .findById(id)
      .populate('classes', 'name grade description')
      .populate('teachers', 'firstName lastName employeeId email phone')
      .exec();

    if (!subject) {
      throw new NotFoundException('Subject not found');
    }

    return subject;
  }

  async update(
    id: string,
    updateSubjectDto: UpdateSubjectDto,
    schoolId: string,
    context?: TenantContext,
    userId?: string,
  ): Promise<Subject> {
    this.logger.debug(`UPDATE called: id=${id}, schoolId=${schoolId}, userId=${userId}, context=${JSON.stringify(context)}`);
    
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException('Invalid subject ID');
    }

    const subjectModel = await this.getSubjectModel(context);
    const subject = await subjectModel.findById(id);

    if (!subject) {
      throw new NotFoundException('Subject not found');
    }

    // Store previous data for audit
    const previousData = subject.toObject();

    if (updateSubjectDto.code && updateSubjectDto.code !== subject.code) {
      const filter: any = {
        code: updateSubjectDto.code,
        _id: { $ne: id },
      };
      if (!context?.isTenantUser) {
        filter.school = subject.school;
      }
      
      const existingSubject = await subjectModel.findOne(filter);

      if (existingSubject) {
        throw new ConflictException('Subject with this code already exists');
      }
    }

    const nextClassIds = updateSubjectDto.classes
      ? updateSubjectDto.classes
      : (subject.classes || []).map((id) => id.toString());
    await this.validateClassAssignments(nextClassIds, schoolId, context);

    // classes being taken off: refuse while their timetable / upcoming exams use the subject,
    // otherwise take the subject's teachers off those classes too (so no screen keeps showing it there)
    if (updateSubjectDto.classes && context?.schoolCode && this.teaching) {
      const [classModel, teacherModel] = await Promise.all([this.getClassModel(context), this.getTeacherModel(context)]);
      const [viaClass, viaTeacher] = await Promise.all([
        classModel.find({ subjects: subject._id }).distinct('_id'),
        teacherModel.distinct('subjectAssignments.class', { 'subjectAssignments.subject': subject._id }),
      ]);
      const before = new Set<string>([...(subject.classes || []), ...viaClass, ...viaTeacher].map(String));
      const next = new Set(nextClassIds.map(String));
      const removed = [...before].filter(c => !next.has(c));
      await this.teaching.beforeClassesRemoved(context.schoolCode, String(subject._id), removed);
      if (removed.length) await classModel.updateMany({ _id: { $in: removed.map(c => new Types.ObjectId(c)) } }, { $pull: { subjects: subject._id } });
    }

    const {
      assessmentScheme,
      classAssessmentSchemes,
      ...subjectFields
    } = updateSubjectDto;
    const updateData: any = {
      ...subjectFields,
      ...this.prepareAssessmentSettings(
        assessmentScheme,
        classAssessmentSchemes,
        nextClassIds,
        subject.classAssessmentSchemes,
      ),
    };

    if (updateSubjectDto.classes) {
      updateData.classes = nextClassIds.map((id) => new Types.ObjectId(id));
    }

    if (updateSubjectDto.teachers) {
      updateData.teachers = updateSubjectDto.teachers.map(
        (id) => new Types.ObjectId(id),
      );
    }

    const updatedSubject = await subjectModel
      .findByIdAndUpdate(id, updateData, { new: true })
      .populate('classes', 'name grade')
      .populate('teachers', 'firstName lastName employeeId')
      .exec();

    if (updateSubjectDto.classes) {
      await this.syncSubjectClasses(
        subject._id,
        (subject.classes || []).map((id) => id.toString()),
        nextClassIds,
        context,
      );
    }

    // Log activity (non-blocking)
    this.logger.debug(`Activity logging: userId=${userId}, will log=${!!userId}`);
    if (userId) {
      this.logger.debug(`Calling activityLogger.crud for Subject update`);
      this.activityLogger.crud('update', 'Subject', id, {
        schoolId,
        userId,
        schoolCode: context?.schoolCode,
        isTenantUser: context?.isTenantUser,
      }, {
        resourceName: updatedSubject.name,
        previousData: { name: previousData.name, code: previousData.code },
        newData: updateSubjectDto,
      });
    } else {
      this.logger.warn(`userId is not provided, skipping activity logging`);
    }

    return updatedSubject;
  }

  async remove(
    id: string,
    schoolId: string,
    context?: TenantContext,
    userId?: string,
  ): Promise<{ message: string }> {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException('Invalid subject ID');
    }

    const subjectModel = await this.getSubjectModel(context);
    const classModel = await this.getClassModel(context);
    const teacherModel = await this.getTeacherModel(context);
    
    const subject = await subjectModel.findById(id);

    if (!subject) {
      throw new NotFoundException('Subject not found');
    }

    if (context?.schoolCode && this.teaching) await this.teaching.assertCanDelete(context.schoolCode, id);

    const subjectName = subject.name;

    await subjectModel.findByIdAndDelete(id);

    await classModel.updateMany(
      { subjects: new Types.ObjectId(id) },
      { $pull: { subjects: new Types.ObjectId(id) } },
    );

    await teacherModel.updateMany(
      { subjects: new Types.ObjectId(id) },
      { $pull: { subjects: new Types.ObjectId(id) } },
    );
    if (context?.schoolCode && this.teaching) await this.teaching.afterDelete(context.schoolCode, id);

    // Log activity (non-blocking)
    if (userId) {
      this.activityLogger.crud('delete', 'Subject', id, {
        schoolId,
        userId,
        schoolCode: context?.schoolCode,
        isTenantUser: context?.isTenantUser,
      }, {
        resourceName: subjectName,
      });
    }

    return { message: 'Subject deleted successfully' };
  }

  async assignToClass(
    subjectId: string,
    classId: string,
    context?: TenantContext,
  ): Promise<{ message: string }> {
    if (!Types.ObjectId.isValid(subjectId)) {
      throw new BadRequestException('Invalid subject ID');
    }
    if (!Types.ObjectId.isValid(classId)) {
      throw new BadRequestException('Invalid class ID');
    }

    const subjectModel = await this.getSubjectModel(context);
    const classModel = await this.getClassModel(context);
    
    const subject = await subjectModel.findById(subjectId);
    if (!subject) {
      throw new NotFoundException('Subject not found');
    }

    const classEntity = await classModel.findById(classId);
    if (!classEntity) {
      throw new NotFoundException('Class not found');
    }

    if (!context?.isTenantUser && subject.school.toString() !== classEntity.school.toString()) {
      throw new BadRequestException('Subject and class must be in same school');
    }

    const classObjectId = new Types.ObjectId(classId);

    if (subject.classes.some((c) => c.toString() === classId)) {
      throw new ConflictException('Subject already assigned to this class');
    }

    await subjectModel.findByIdAndUpdate(subjectId, {
      $addToSet: { classes: classObjectId },
    });

    await classModel.findByIdAndUpdate(classId, {
      $addToSet: { subjects: new Types.ObjectId(subjectId) },
    });

    return { message: 'Subject assigned to class successfully' };
  }

  async removeFromClass(
    subjectId: string,
    classId: string,
    context?: TenantContext,
  ): Promise<{ message: string }> {
    if (!Types.ObjectId.isValid(subjectId)) {
      throw new BadRequestException('Invalid subject ID');
    }
    if (!Types.ObjectId.isValid(classId)) {
      throw new BadRequestException('Invalid class ID');
    }

    const subjectModel = await this.getSubjectModel(context);
    const classModel = await this.getClassModel(context);
    
    const subject = await subjectModel.findById(subjectId);
    if (!subject) {
      throw new NotFoundException('Subject not found');
    }

    const classObjectId = new Types.ObjectId(classId);

    await subjectModel.findByIdAndUpdate(subjectId, {
      $pull: {
        classes: classObjectId,
        classAssessmentSchemes: { class: classObjectId },
      },
    });

    await classModel.findByIdAndUpdate(classId, {
      $pull: { subjects: new Types.ObjectId(subjectId) },
    });

    return { message: 'Subject removed from class successfully' };
  }

  async assignTeacher(
    subjectId: string,
    teacherId: string,
    context?: TenantContext,
  ): Promise<{ message: string }> {
    if (!Types.ObjectId.isValid(subjectId)) {
      throw new BadRequestException('Invalid subject ID');
    }
    if (!Types.ObjectId.isValid(teacherId)) {
      throw new BadRequestException('Invalid teacher ID');
    }

    const subjectModel = await this.getSubjectModel(context);
    const teacherModel = await this.getTeacherModel(context);
    
    const subject = await subjectModel.findById(subjectId);
    if (!subject) {
      throw new NotFoundException('Subject not found');
    }

    const teacher = await teacherModel.findById(teacherId);
    if (!teacher) {
      throw new NotFoundException('Teacher not found');
    }

    if (!context?.isTenantUser && subject.school.toString() !== teacher.school.toString()) {
      throw new BadRequestException(
        'Subject and teacher must be in same school',
      );
    }

    const teacherObjectId = new Types.ObjectId(teacherId);

    if (subject.teachers.some((t) => t.toString() === teacherId)) {
      throw new ConflictException('Teacher already assigned to this subject');
    }

    await subjectModel.findByIdAndUpdate(subjectId, {
      $addToSet: { teachers: teacherObjectId },
    });

    await teacherModel.findByIdAndUpdate(teacherId, {
      $addToSet: { subjects: new Types.ObjectId(subjectId) },
    });

    return { message: 'Teacher assigned to subject successfully' };
  }

  async removeTeacher(
    subjectId: string,
    teacherId: string,
    context?: TenantContext,
  ): Promise<{ message: string }> {
    if (!Types.ObjectId.isValid(subjectId)) {
      throw new BadRequestException('Invalid subject ID');
    }
    if (!Types.ObjectId.isValid(teacherId)) {
      throw new BadRequestException('Invalid teacher ID');
    }

    const subjectModel = await this.getSubjectModel(context);
    const teacherModel = await this.getTeacherModel(context);
    
    const subject = await subjectModel.findById(subjectId);
    if (!subject) {
      throw new NotFoundException('Subject not found');
    }

    const teacherObjectId = new Types.ObjectId(teacherId);

    await subjectModel.findByIdAndUpdate(subjectId, {
      $pull: { teachers: teacherObjectId },
    });

    await teacherModel.findByIdAndUpdate(teacherId, {
      $pull: { subjects: new Types.ObjectId(subjectId) },
    });

    return { message: 'Teacher removed from subject successfully' };
  }

  async getSubjectsByClass(classId: string, context?: TenantContext): Promise<Subject[]> {
    if (!Types.ObjectId.isValid(classId)) {
      throw new BadRequestException('Invalid class ID');
    }

    const subjectModel = await this.getSubjectModel(context);
    const subjects = await subjectModel
      .find({ classes: new Types.ObjectId(classId) })
      .populate('teachers', 'firstName lastName employeeId')
      .sort({ name: 1 })
      .exec();

    return subjects.map((subject) => {
      const result = subject.toObject() as Subject;
      const classScheme = (result.classAssessmentSchemes || []).find(
        (scheme) => scheme.class.toString() === classId,
      );
      const scheme = classScheme || result.assessmentScheme;
      if (!scheme) {
        return result;
      }

      return {
        ...result,
        assessmentScheme: scheme,
        maxMarks: scheme.components.reduce(
          (total, component) => total + component.maxMarks,
          0,
        ),
        passingMarks: scheme.passingMarks,
      } as Subject;
    });
  }

  async getSubjectsByTeacher(teacherId: string, context?: TenantContext): Promise<Subject[]> {
    if (!Types.ObjectId.isValid(teacherId)) {
      throw new BadRequestException('Invalid teacher ID');
    }

    const subjectModel = await this.getSubjectModel(context);
    const subjects = await subjectModel
      .find({ teachers: new Types.ObjectId(teacherId) })
      .populate('classes', 'name grade')
      .sort({ name: 1 })
      .exec();

    return subjects;
  }
}
