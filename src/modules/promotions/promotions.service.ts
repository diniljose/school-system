import { currentSchoolCode } from '../../database/tenant-context';
import { moveToNextYear } from '../../database/year-moves';
import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  Promotion,
  PromotionDocument,
} from '../../database/schemas/promotion.schema';
import {
  Student,
  StudentDocument,
} from '../../database/schemas/student.schema';
import { Class, ClassDocument } from '../../database/schemas/class.schema';
import {
  AcademicYear,
  AcademicYearDocument,
} from '../../database/schemas/academic-year.schema';
import { Result, ResultDocument } from '../../database/schemas/result.schema';
import {
  Attendance,
  AttendanceDocument,
} from '../../database/schemas/attendance.schema';
import { PromoteStudentDto } from './dto/promote-student.dto';
import { RetainStudentDto } from './dto/retain-student.dto';
import { BulkPromoteDto } from './dto/bulk-promote.dto';
import {
  PromotionStatus,
  StudentStatus,
  AttendanceStatus,
} from '../../common/enums/student-status.enum';
import { TenantDatabaseService } from '../../database/tenant-database.service';

const DEFAULT_MINIMUM_PERCENTAGE = 40;
const DEFAULT_MINIMUM_ATTENDANCE = 75;
const VALID_ATTENDANCE_STATUSES = [
  AttendanceStatus.PRESENT,
  AttendanceStatus.LATE,
  AttendanceStatus.HALF_DAY,
];

@Injectable()
export class PromotionsService {
  constructor(
    @InjectModel(Promotion.name)
    private promotionModel: Model<PromotionDocument>,
    @InjectModel(Student.name) private studentModel: Model<StudentDocument>,
    @InjectModel(Class.name) private classModel: Model<ClassDocument>,
    @InjectModel(AcademicYear.name)
    private academicYearModel: Model<AcademicYearDocument>,
    @InjectModel(Result.name) private resultModel: Model<ResultDocument>,
    @InjectModel(Attendance.name)
    private attendanceModel: Model<AttendanceDocument>,
    private tenantDatabaseService: TenantDatabaseService,
  ) {}

  /** Result model of the signed-in school (falls back to the main database). */
  private async resultModelOf(): Promise<Model<ResultDocument>> {
    const code = currentSchoolCode();
    return code ? this.tenantDatabaseService.getTenantModel<ResultDocument>(code, 'Result') : this.resultModel;
  }

  /** Attendance model of the signed-in school (falls back to the main database). */
  private async attendanceModelOf(): Promise<Model<AttendanceDocument>> {
    const code = currentSchoolCode();
    return code ? this.tenantDatabaseService.getTenantModel<AttendanceDocument>(code, 'Attendance') : this.attendanceModel;
  }


  /** Promotion model of the signed-in school (falls back to the main database). */
  private async promotionModelOf(): Promise<Model<PromotionDocument>> {
    const code = currentSchoolCode();
    return code ? this.tenantDatabaseService.getTenantModel<PromotionDocument>(code, 'Promotion') : this.promotionModel;
  }

  /** Student model of the signed-in school (falls back to the main database). */
  private async studentModelOf(): Promise<Model<StudentDocument>> {
    const code = currentSchoolCode();
    return code ? this.tenantDatabaseService.getTenantModel<StudentDocument>(code, 'Student') : this.studentModel;
  }

  /** Class model of the signed-in school (falls back to the main database). */
  private async classModelOf(): Promise<Model<ClassDocument>> {
    const code = currentSchoolCode();
    return code ? this.tenantDatabaseService.getTenantModel<ClassDocument>(code, 'Class') : this.classModel;
  }

  /** AcademicYear model of the signed-in school (falls back to the main database). */
  private async academicYearModelOf(): Promise<Model<AcademicYearDocument>> {
    const code = currentSchoolCode();
    return code ? this.tenantDatabaseService.getTenantModel<AcademicYearDocument>(code, 'AcademicYear') : this.academicYearModel;
  }


  async checkEligibility(studentId: string, fromAcademicYear: string, schoolCode?: string) {
    const StudentModel = schoolCode
      ? await this.tenantDatabaseService.getTenantModel<StudentDocument>(schoolCode, 'Student')
      : (await this.studentModelOf());
    const ClassModel = schoolCode
      ? await this.tenantDatabaseService.getTenantModel<ClassDocument>(schoolCode, 'Class')
      : (await this.classModelOf());
    const AcademicYearModel = schoolCode
      ? await this.tenantDatabaseService.getTenantModel<AcademicYearDocument>(schoolCode, 'AcademicYear')
      : (await this.academicYearModelOf());
    const ResultModel = schoolCode
      ? await this.tenantDatabaseService.getTenantModel<ResultDocument>(schoolCode, 'Result')
      : (await this.resultModelOf());
    const AttendanceModel = schoolCode
      ? await this.tenantDatabaseService.getTenantModel<AttendanceDocument>(schoolCode, 'Attendance')
      : (await this.attendanceModelOf());
    const student = await StudentModel.findById(studentId);
    if (!student) {
      throw new NotFoundException('Student not found');
    }

    const academicYear =
      await AcademicYearModel.findById(fromAcademicYear);
    if (!academicYear) {
      throw new NotFoundException('Academic year not found');
    }

    const classData = await ClassModel.findById(student.currentClass);
    if (!classData) {
      throw new NotFoundException('Class not found');
    }

    const results = await ResultModel
      .find({
        student: new Types.ObjectId(studentId),
        academicYear: new Types.ObjectId(fromAcademicYear),
      })
      .exec();

    let totalPercentage = 0;
    let resultCount = 0;

    if (results.length > 0) {
      totalPercentage = results.reduce(
        (sum, result) => sum + (result.percentage || 0),
        0,
      );
      resultCount = results.length;
    }

    const averagePercentage =
      resultCount > 0 ? totalPercentage / resultCount : 0;

    const attendanceRecords = await AttendanceModel
      .find({
        academicYear: new Types.ObjectId(fromAcademicYear),
        class: student.currentClass,
      })
      .exec();

    let totalDays = 0;
    let presentDays = 0;

    attendanceRecords.forEach((record) => {
      const studentRecord = record.records.find(
        (r) => r.student.toString() === studentId,
      );
      if (studentRecord) {
        totalDays++;
        if (VALID_ATTENDANCE_STATUSES.includes(studentRecord.status)) {
          presentDays++;
        }
      }
    });

    const attendancePercentage =
      totalDays > 0 ? (presentDays / totalDays) * 100 : 0;

    const promotionCriteria = classData.promotionCriteria || {
      minimumPercentage: DEFAULT_MINIMUM_PERCENTAGE,
      minimumAttendance: DEFAULT_MINIMUM_ATTENDANCE,
    };

    const isEligible =
      averagePercentage >= promotionCriteria.minimumPercentage &&
      attendancePercentage >= promotionCriteria.minimumAttendance;

    return {
      studentId,
      student: student,
      isEligible,
      averagePercentage: Math.round(averagePercentage * 100) / 100,
      attendancePercentage: Math.round(attendancePercentage * 100) / 100,
      totalDays,
      presentDays,
      requiredPercentage: promotionCriteria.minimumPercentage,
      requiredAttendance: promotionCriteria.minimumAttendance,
      results: results.length,
    };
  }

  async promoteStudent(dto: PromoteStudentDto, promotedBy: string) {
    const student = await (await this.studentModelOf()).findById(dto.studentId);
    if (!student) {
      throw new NotFoundException('Student not found');
    }

    const [fromClass, toClass, fromAcademicYear, toAcademicYear] =
      await Promise.all([
        (await this.classModelOf()).findById(dto.fromClass),
        (await this.classModelOf()).findById(dto.toClass),
        (await this.academicYearModelOf()).findById(dto.fromAcademicYear),
        (await this.academicYearModelOf()).findById(dto.toAcademicYear),
      ]);

    if (!fromClass) {
      throw new NotFoundException('From class not found');
    }
    if (!toClass) {
      throw new NotFoundException('To class not found');
    }
    if (!fromAcademicYear) {
      throw new NotFoundException('From academic year not found');
    }
    if (!toAcademicYear) {
      throw new NotFoundException('To academic year not found');
    }

    const existingPromotion = await (await this.promotionModelOf()).findOne({
      student: new Types.ObjectId(dto.studentId),
      fromAcademicYear: new Types.ObjectId(dto.fromAcademicYear),
      status: PromotionStatus.PROMOTED,
    });

    if (existingPromotion) {
      throw new ConflictException(
        'Student already promoted for this academic year',
      );
    }

    const eligibility = await this.checkEligibility(
      dto.studentId,
      dto.fromAcademicYear,
    );

    const promotionData = {
      school: student.school,
      fromAcademicYear: new Types.ObjectId(dto.fromAcademicYear),
      toAcademicYear: new Types.ObjectId(dto.toAcademicYear),
      student: new Types.ObjectId(dto.studentId),
      fromClass: new Types.ObjectId(dto.fromClass),
      toClass: new Types.ObjectId(dto.toClass),
      fromSection: dto.fromSection,
      toSection: dto.toSection,
      status: PromotionStatus.PROMOTED,
      previousPercentage: eligibility.averagePercentage,
      previousAttendance: eligibility.attendancePercentage,
      remarks: dto.remarks,
      promotedBy: new Types.ObjectId(promotedBy),
      promotedAt: new Date(),
    };

    const promotion = new (await this.promotionModelOf())(promotionData);
    await promotion.save();

    await (await this.studentModelOf()).findByIdAndUpdate(dto.studentId, {
      currentClass: new Types.ObjectId(dto.toClass),
      currentSection: dto.toSection,
      currentAcademicYear: new Types.ObjectId(dto.toAcademicYear),
    });

    return promotion;
  }

  async retainStudent(dto: RetainStudentDto, retainedBy: string) {
    const student = await (await this.studentModelOf()).findById(dto.studentId);
    if (!student) {
      throw new NotFoundException('Student not found');
    }

    const [classData, academicYear] = await Promise.all([
      (await this.classModelOf()).findById(dto.classId),
      (await this.academicYearModelOf()).findById(dto.academicYear),
    ]);

    if (!classData) {
      throw new NotFoundException('Class not found');
    }
    if (!academicYear) {
      throw new NotFoundException('Academic year not found');
    }

    const eligibility = await this.checkEligibility(
      dto.studentId,
      dto.academicYear,
    );

    const promotionData = {
      school: student.school,
      fromAcademicYear: new Types.ObjectId(dto.academicYear),
      toAcademicYear: new Types.ObjectId(dto.academicYear),
      student: new Types.ObjectId(dto.studentId),
      fromClass: new Types.ObjectId(dto.classId),
      toClass: new Types.ObjectId(dto.classId),
      fromSection: dto.section,
      toSection: dto.section,
      status: PromotionStatus.RETAINED,
      previousPercentage: eligibility.averagePercentage,
      previousAttendance: eligibility.attendancePercentage,
      remarks: dto.remarks,
      promotedBy: new Types.ObjectId(retainedBy),
      promotedAt: new Date(),
    };

    const retention = new (await this.promotionModelOf())(promotionData);
    await retention.save();

    return retention;
  }

  async bulkPromote(dto: BulkPromoteDto, promotedBy: string, schoolCode?: string) {
    const ClassModel = schoolCode
      ? await this.tenantDatabaseService.getTenantModel<ClassDocument>(schoolCode, 'Class')
      : (await this.classModelOf());
    const AcademicYearModel = schoolCode
      ? await this.tenantDatabaseService.getTenantModel<AcademicYearDocument>(schoolCode, 'AcademicYear')
      : (await this.academicYearModelOf());
    const StudentModel = schoolCode
      ? await this.tenantDatabaseService.getTenantModel<StudentDocument>(schoolCode, 'Student')
      : (await this.studentModelOf());
    const PromotionModel = schoolCode
      ? await this.tenantDatabaseService.getTenantModel<PromotionDocument>(schoolCode, 'Promotion')
      : (await this.promotionModelOf());
    const [fromClass, toClass, fromAcademicYear, toAcademicYear] =
      await Promise.all([
        ClassModel.findById(dto.classId),
        ClassModel.findById(dto.toClassId),
        AcademicYearModel.findById(dto.fromAcademicYear),
        AcademicYearModel.findById(dto.toAcademicYear),
      ]);

    if (!fromClass) {
      throw new NotFoundException('From class not found');
    }
    if (!toClass) {
      throw new NotFoundException('To class not found');
    }
    if (!fromAcademicYear) {
      throw new NotFoundException('From academic year not found');
    }
    if (!toAcademicYear) {
      throw new NotFoundException('To academic year not found');
    }

    // students placed in the "from" year; older records may not have a year at all, which means the current year
    const yearMatch: any[] = [{ currentAcademicYear: new Types.ObjectId(dto.fromAcademicYear) }];
    if ((fromAcademicYear as any).isCurrent) yearMatch.push({ currentAcademicYear: null }, { currentAcademicYear: { $exists: false } });
    const students = await StudentModel
      .find({
        ...(schoolCode ? {} : { school: fromClass.school }),
        currentClass: new Types.ObjectId(dto.classId),
        ...(dto.section ? { currentSection: dto.section } : {}),
        $or: yearMatch,
        status: StudentStatus.ACTIVE,
      })
      .exec();
    const EnrollmentModel = schoolCode ? await this.tenantDatabaseService.getTenantModel<any>(schoolCode, 'Enrollment') : null;

    if (students.length === 0) {
      throw new NotFoundException(
        'No students found in the specified class and section',
      );
    }

    const results = {
      total: students.length,
      promoted: 0,
      failed: [],
    };

    for (const student of students) {
      try {
        const eligibility = await this.checkEligibility(
          student._id.toString(),
          dto.fromAcademicYear,
          schoolCode,
        );

        const existingPromotion = await PromotionModel.findOne({
          student: student._id,
          fromAcademicYear: new Types.ObjectId(dto.fromAcademicYear),
          status: PromotionStatus.PROMOTED,
        });

        if (existingPromotion) {
          results.failed.push({
            studentId: student._id,
            name: `${student.firstName} ${student.lastName}`,
            reason: 'Already promoted',
          });
          continue;
        }

        const promotionData = {
          school: student.school,
          fromAcademicYear: new Types.ObjectId(dto.fromAcademicYear),
          toAcademicYear: new Types.ObjectId(dto.toAcademicYear),
          student: student._id,
          fromClass: new Types.ObjectId(dto.classId),
          toClass: new Types.ObjectId(dto.toClassId),
          fromSection: dto.section,
          toSection: dto.toSection,
          status: PromotionStatus.PROMOTED,
          previousPercentage: eligibility.averagePercentage,
          previousAttendance: eligibility.attendancePercentage,
          remarks: dto.remarks,
          promotedBy: new Types.ObjectId(promotedBy),
          promotedAt: new Date(),
        };

        await PromotionModel.create(promotionData);

        // result for the ending year + next year's place (the student moves when that year becomes current)
        await moveToNextYear(StudentModel.db, {
          student, fromYear: dto.fromAcademicYear, toYear: dto.toAcademicYear, fromClass: dto.classId,
          fromSection: student.currentSection || dto.section || '', toClass: dto.toClassId,
          toSection: dto.toSection || dto.section || student.currentSection || '', outcome: 'promoted',
          percentage: eligibility.averagePercentage, remarks: dto.remarks, by: promotedBy,
        });

        results.promoted++;
      } catch (error) {
        results.failed.push({
          studentId: student._id,
          name: `${student.firstName} ${student.lastName}`,
          reason: error.message,
        });
      }
    }

    return results;
  }

  async bulkCheckEligibility(
    classId: string,
    section: string,
    academicYearId: string,
  ) {
    const classData = await (await this.classModelOf()).findById(classId);
    if (!classData) {
      throw new NotFoundException('Class not found');
    }

    const students = await (await this.studentModelOf())
      .find({
        currentClass: new Types.ObjectId(classId),
        currentSection: section,
        currentAcademicYear: new Types.ObjectId(academicYearId),
        status: StudentStatus.ACTIVE,
      })
      .exec();

    if (students.length === 0) {
      throw new NotFoundException(
        'No students found in the specified class and section',
      );
    }

    const eligibilityResults = [];

    for (const student of students) {
      const eligibility = await this.checkEligibility(
        student._id.toString(),
        academicYearId,
      );
      eligibilityResults.push({
        studentId: student._id,
        studentName: `${student.firstName} ${student.lastName}`,
        admissionNumber: student.admissionNumber,
        ...eligibility,
      });
    }

    const eligible = eligibilityResults.filter((r) => r.isEligible).length;
    const notEligible = eligibilityResults.length - eligible;

    return {
      total: students.length,
      eligible,
      notEligible,
      students: eligibilityResults,
    };
  }

  async getPromotionHistory(studentId: string) {
    const student = await (await this.studentModelOf()).findById(studentId);
    if (!student) {
      throw new NotFoundException('Student not found');
    }

    const promotions = await (await this.promotionModelOf())
      .find({ student: new Types.ObjectId(studentId) })
      .populate('fromClass', 'name grade')
      .populate('toClass', 'name grade')
      .populate('fromAcademicYear', 'name startDate endDate')
      .populate('toAcademicYear', 'name startDate endDate')
      .populate('promotedBy', 'firstName lastName')
      .sort({ promotedAt: -1 })
      .exec();

    return {
      student: {
        id: student._id,
        name: `${student.firstName} ${student.lastName}`,
        admissionNumber: student.admissionNumber,
      },
      promotions,
    };
  }

  async getAllPromotions(schoolId: string, schoolCode?: string) {
    if (schoolCode) {
      const PromotionModel = await this.tenantDatabaseService.getTenantModel<PromotionDocument>(schoolCode, 'Promotion');
      const promotions = await PromotionModel.find({}).sort({ createdAt: -1 }).exec();
      return { data: promotions };
    }
    const promotions = await (await this.promotionModelOf())
      .find({ school: new Types.ObjectId(schoolId) })
      .sort({ createdAt: -1 })
      .exec();
    return { data: promotions };
  }

  async getPendingPromotions(schoolId: string, academicYearId: string) {
    const promotions = await (await this.promotionModelOf())
      .find({
        school: new Types.ObjectId(schoolId),
        fromAcademicYear: new Types.ObjectId(academicYearId),
        status: PromotionStatus.PENDING,
      })
      .populate('student', 'firstName lastName admissionNumber')
      .populate('fromClass', 'name grade')
      .populate('toClass', 'name grade')
      .exec();

    return promotions;
  }

  async getPromotionStatistics(schoolId: string, academicYearId: string) {
    const promotions = await (await this.promotionModelOf())
      .find({
        school: new Types.ObjectId(schoolId),
        fromAcademicYear: new Types.ObjectId(academicYearId),
      })
      .exec();

    const total = promotions.length;
    const promoted = promotions.filter(
      (p) => p.status === PromotionStatus.PROMOTED,
    ).length;
    const retained = promotions.filter(
      (p) => p.status === PromotionStatus.RETAINED,
    ).length;
    const pending = promotions.filter(
      (p) => p.status === PromotionStatus.PENDING,
    ).length;

    const averagePercentage =
      promotions.length > 0
        ? promotions.reduce((sum, p) => sum + (p.previousPercentage || 0), 0) /
          promotions.length
        : 0;

    const averageAttendance =
      promotions.length > 0
        ? promotions.reduce((sum, p) => sum + (p.previousAttendance || 0), 0) /
          promotions.length
        : 0;

    return {
      total,
      promoted,
      retained,
      pending,
      averagePercentage: Math.round(averagePercentage * 100) / 100,
      averageAttendance: Math.round(averageAttendance * 100) / 100,
    };
  }

  async undoPromotion(promotionId: string) {
    const promotion = await (await this.promotionModelOf()).findById(promotionId);
    if (!promotion) {
      throw new NotFoundException('Promotion not found');
    }

    if (promotion.status !== PromotionStatus.PROMOTED) {
      throw new BadRequestException('Can only undo promoted students');
    }

    await (await this.studentModelOf()).findByIdAndUpdate(promotion.student, {
      currentClass: promotion.fromClass,
      currentSection: promotion.fromSection,
      currentAcademicYear: promotion.fromAcademicYear,
    });

    await (await this.promotionModelOf()).findByIdAndDelete(promotionId);

    return { message: 'Promotion undone successfully' };
  }
}
