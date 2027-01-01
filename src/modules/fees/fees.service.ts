import { todayIn } from '../../common/utils/school-day';
import { currentSchoolCode } from '../../database/tenant-context';
import { StudentStatus } from '../../common/enums/student-status.enum';
import { applyRulesToFee, rulesForBill, statusFor, AdjustmentRule } from './fee-adjustments.util';
import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  Logger,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Fee, FeeDocument, FeePeriodType } from '../../database/schemas/fee.schema';
import {
  FeeStructure,
  FeeStructureDocument,
  BillingCycle,
  FeeComponent,
  FeeComponentApplicability,
  FeeComponentPricingType,
  SplitOption,
} from '../../database/schemas/fee-structure.schema';
import {
  Student,
  StudentDocument,
} from '../../database/schemas/student.schema';
import { Class, ClassDocument } from '../../database/schemas/class.schema';
import {
  AcademicYear,
  AcademicYearDocument,
} from '../../database/schemas/academic-year.schema';
import { CreateFeeDto } from './dto/create-fee.dto';
import { UpdateFeeDto } from './dto/update-fee.dto';
import { RecordPaymentDto } from './dto/record-payment.dto';
import { ApplyDiscountDto } from './dto/apply-discount.dto';
import { ApplyFineDto } from './dto/apply-fine.dto';
import { FeeLateService } from './fee-late.service';
import { GenerateFeesDto } from './dto/generate-fees.dto';
import { QueryFeeDto } from './dto/query-fee.dto';
import { CreateFeeStructureDto, FeeComponentDto, UpdateFeeStructureDto } from './dto/fee-structure.dto';
import { GenerateFeesFromStructureDto, BulkMarkPaidDto, MarkFeeAsPaidDto, CreateIndividualFeeDto, QueryFeeStructureDto } from './dto/fee-operations.dto';
import { FeeStatus } from '../../common/enums/student-status.enum';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import {
  getFeeStructureStartingAmount,
  resolveFeeComponentPricing,
} from './fee-pricing.utils';
import { createHash } from 'crypto';
import { SchoolCacheInterceptor } from '../../common/interceptors/school-cache.interceptor';

@Injectable()
export class FeesService {
  private readonly logger = new Logger(FeesService.name);
  
  constructor(
    @InjectModel(Fee.name) private feeModel: Model<FeeDocument>,
    @InjectModel(Student.name) private studentModel: Model<StudentDocument>,
    @InjectModel(Class.name) private classModel: Model<ClassDocument>,
    @InjectModel(AcademicYear.name)
    private academicYearModel: Model<AcademicYearDocument>,
    private tenantDatabaseService: TenantDatabaseService,
    private readonly lateFees: FeeLateService,
  ) {}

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


  /** Fee model of the signed-in school (falls back to the main database). */
  private async feeModelOf(): Promise<Model<FeeDocument>> {
    const code = currentSchoolCode();
    return code ? this.tenantDatabaseService.getTenantModel<FeeDocument>(code, 'Fee') : this.feeModel;
  }

  /** Student model of the signed-in school (falls back to the main database). */
  private async studentModelOf(): Promise<Model<StudentDocument>> {
    const code = currentSchoolCode();
    return code ? this.tenantDatabaseService.getTenantModel<StudentDocument>(code, 'Student') : this.studentModel;
  }


  async create(createFeeDto: CreateFeeDto, schoolId: string) {
    try {
      const existingFee = await (await this.feeModelOf()).findOne({
        school: new Types.ObjectId(schoolId),
        student: new Types.ObjectId(createFeeDto.student),
        periodType: FeePeriodType.MONTHLY,
        periodNumber: createFeeDto.month,
        year: createFeeDto.year,
      });

      if (existingFee) {
        throw new ConflictException('Fee already exists for this month');
      }

      const totalAmount = createFeeDto.feeComponents.reduce(
        (sum, comp) => sum + comp.amount,
        0,
      );
      const discount = createFeeDto.feeComponents.reduce(
        (sum, comp) => sum + (comp.discount || 0),
        0,
      );
      const fine = createFeeDto.feeComponents.reduce(
        (sum, comp) => sum + (comp.fine || 0),
        0,
      );
      const netAmount = totalAmount - discount + fine;

      const feeData = {
        ...createFeeDto,
        school: new Types.ObjectId(schoolId),
        student: new Types.ObjectId(createFeeDto.student),
        academicYear: new Types.ObjectId(createFeeDto.academicYear),
        totalAmount,
        discount,
        fine,
        netAmount,
        paidAmount: 0,
        balanceAmount: netAmount,
        status: FeeStatus.PENDING,
        // a bill made here is a monthly bill: fill the period the bill layout needs
        periodType: FeePeriodType.MONTHLY,
        periodNumber: createFeeDto.month,
        periodLabel: this.generatePeriodLabel(FeePeriodType.MONTHLY, createFeeDto.month, createFeeDto.year),
      };

      const newFee = new (await this.feeModelOf())(feeData);
      await newFee.save();

      return newFee;
    } catch (error) {
      if (error instanceof ConflictException) {
        throw error;
      }
      throw new BadRequestException('Failed to create fee: ' + error.message);
    }
  }

  async generateMonthlyFees(
    generateFeesDto: GenerateFeesDto,
    schoolId: string,
  ) {
    try {
      const classData = await (await this.classModelOf())
        .findOne({
          _id: new Types.ObjectId(generateFeesDto.classId),
          school: new Types.ObjectId(schoolId),
        })
        .exec();

      if (!classData) {
        throw new NotFoundException('Class not found');
      }

      if (!classData.feeStructure) {
        throw new BadRequestException(
          'Fee structure not defined for this class',
        );
      }

      const students = await (await this.studentModelOf())
        .find({
          currentClass: new Types.ObjectId(generateFeesDto.classId),
          school: new Types.ObjectId(schoolId),
        })
        .exec();

      if (students.length === 0) {
        throw new BadRequestException('No students found in this class');
      }

      const currentAcademicYear = await (await this.academicYearModelOf())
        .findOne({
          school: new Types.ObjectId(schoolId),
          isCurrent: true,
        })
        .exec();

      if (!currentAcademicYear) {
        throw new BadRequestException('No active academic year found');
      }

      const createdFees = [];
      const errors = [];

      for (const student of students) {
        try {
          const existingFee = await (await this.feeModelOf()).findOne({
            school: new Types.ObjectId(schoolId),
            student: student._id,
            month: generateFeesDto.month,
            year: generateFeesDto.year,
          });

          if (existingFee) {
            errors.push({
              studentId: student._id,
              studentName: `${student.firstName} ${student.lastName}`,
              error: 'Fee already exists',
            });
            continue;
          }

          const feeComponents = [];
          const feeStructure = classData.feeStructure;

          feeComponents.push({
            name: 'Tuition Fee',
            amount: feeStructure.tuitionFee,
            dueDate: generateFeesDto.dueDate,
            discount: 0,
            fine: 0,
          });

          if (feeStructure.admissionFee) {
            feeComponents.push({
              name: 'Admission Fee',
              amount: feeStructure.admissionFee,
              dueDate: generateFeesDto.dueDate,
              discount: 0,
              fine: 0,
            });
          }

          if (feeStructure.examFee) {
            feeComponents.push({
              name: 'Exam Fee',
              amount: feeStructure.examFee,
              dueDate: generateFeesDto.dueDate,
              discount: 0,
              fine: 0,
            });
          }

          if (feeStructure.libraryFee) {
            feeComponents.push({
              name: 'Library Fee',
              amount: feeStructure.libraryFee,
              dueDate: generateFeesDto.dueDate,
              discount: 0,
              fine: 0,
            });
          }

          if (feeStructure.labFee) {
            feeComponents.push({
              name: 'Lab Fee',
              amount: feeStructure.labFee,
              dueDate: generateFeesDto.dueDate,
              discount: 0,
              fine: 0,
            });
          }

          if (feeStructure.sportsFee) {
            feeComponents.push({
              name: 'Sports Fee',
              amount: feeStructure.sportsFee,
              dueDate: generateFeesDto.dueDate,
              discount: 0,
              fine: 0,
            });
          }

          if (feeStructure.otherFees) {
            for (const otherFee of feeStructure.otherFees) {
              feeComponents.push({
                name: otherFee.name,
                amount: otherFee.amount,
                dueDate: generateFeesDto.dueDate,
                discount: 0,
                fine: 0,
              });
            }
          }

          const totalAmount = feeComponents.reduce(
            (sum, comp) => sum + comp.amount,
            0,
          );

          const newFee = new (await this.feeModelOf())({
            school: new Types.ObjectId(schoolId),
            academicYear: currentAcademicYear._id,
            student: student._id,
            month: generateFeesDto.month,
            year: generateFeesDto.year,
            feeComponents,
            totalAmount,
            discount: 0,
            fine: 0,
            netAmount: totalAmount,
            paidAmount: 0,
            balanceAmount: totalAmount,
            status: FeeStatus.PENDING,
            dueDate: generateFeesDto.dueDate,
            remarks: generateFeesDto.remarks,
          });

          await newFee.save();
          createdFees.push(newFee);
        } catch (error) {
          errors.push({
            studentId: student._id,
            studentName: `${student.firstName} ${student.lastName}`,
            error: error.message,
          });
        }
      }

      return {
        success: createdFees.length,
        failed: errors.length,
        totalStudents: students.length,
        createdFees: createdFees.map((f) => f._id),
        errors,
      };
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof BadRequestException
      ) {
        throw error;
      }
      throw new BadRequestException(
        'Failed to generate fees: ' + error.message,
      );
    }
  }

  private overdueCheckedAt = new Map<string, number>();

  /** Mark unpaid bills whose due date has passed as overdue (at most every 10 minutes per school unless forced). */
  async markOverdue(schoolCode: string, force = false): Promise<number> {
    // late fees from the school's own fee plans (has its own 10-minute pace)
    await this.lateFees.applyLateFees(schoolCode, force).catch(e => this.logger?.warn?.(`late fees: ${e?.message}`));
    const last = this.overdueCheckedAt.get(schoolCode) || 0;
    if (!force && Date.now() - last < 10 * 60 * 1000) return 0;
    this.overdueCheckedAt.set(schoolCode, Date.now());
    const FeeModel = await this.tenantDatabaseService.getTenantModel<any>(schoolCode, 'Fee');
    const res: any = await FeeModel.updateMany(
      { status: FeeStatus.PENDING, dueDate: { $lt: new Date() }, balanceAmount: { $gt: 0 } },
      { $set: { status: FeeStatus.OVERDUE } },
    );
    return res?.modifiedCount || 0;
  }

  async findAll(schoolCode: string, query: QueryFeeDto) {
    await this.markOverdue(schoolCode).catch(() => 0);
    const {
      studentId,
      academicYearId,
      classId,
      section,
      status,
      periodType,
      month,
      year,
      page = 1,
      limit = 20,
    } = query;
    const skip = (page - 1) * limit;

    // Use tenant-specific database
    const FeeModel = await this.tenantDatabaseService.getTenantModel<FeeDocument>(
      schoolCode,
      'Fee',
    );
    const StudentModel = await this.tenantDatabaseService.getTenantModel<StudentDocument>(
      schoolCode,
      'Student',
    );

    const filter: any = {};

    if (studentId) {
      filter.student = new Types.ObjectId(studentId);
    }

    if (academicYearId) {
      filter.academicYear = new Types.ObjectId(academicYearId);
    }

    if (status === 'late') {
      // same rule as the home dashboard: due date passed and money still owed
      filter.status = { $in: [FeeStatus.PENDING, FeeStatus.PARTIAL, FeeStatus.OVERDUE] };
      filter.dueDate = { ...(filter.dueDate || {}), $lt: new Date(new Date().setHours(0, 0, 0, 0)) };
      filter.balanceAmount = { $gt: 0 };
    } else if (status) {
      filter.status = status;
    }

    if (periodType) {
      filter.periodType = periodType;
    }

    // one fee plan, or the bills that were not made from a plan
    const plan = (query as any).feeStructure;
    if (plan === 'none') filter.feeStructure = { $in: [null] };
    else if (plan && Types.ObjectId.isValid(plan)) filter.feeStructure = new Types.ObjectId(plan);

    if (month !== undefined) {
      filter.month = month;
    }

    if (year !== undefined) {
      filter.year = year;
    }

    // Filter by class and optionally section
    if (classId) {
      const studentFilter: any = {
        currentClass: new Types.ObjectId(classId),
      };
      
      if (section) {
        studentFilter.currentSection = section;
      }

      const students = await StudentModel
        .find(studentFilter)
        .select('_id')
        .exec();

      filter.student = { $in: students.map((s) => s._id) };
    }

    // the count and money totals are the same for every page of this filter: worked out once and shared
    const filterKey = createHash('sha1').update(JSON.stringify(filter)).digest('hex');
    const [fees, total] = await Promise.all([
      FeeModel
        .find(filter)
        .populate('student', 'firstName lastName admissionNumber rollNumber currentClass currentSection')
        .populate('academicYear', 'name year')
        .populate('feeStructure', 'name billingCycle lateFeePenalty lateFeeType lateFeeRepeat gracePeriodDays')
        .sort({ year: -1, month: -1, dueDate: -1 })
        .skip(skip)
        .limit(limit)
        .exec(),
      SchoolCacheInterceptor.remember(schoolCode, `fees-count|${filterKey}`, () => FeeModel.countDocuments(filter).exec()),
    ]);

    // Totals for everything that matches the filter (not just this page)
    const now = new Date();
    const open = { $in: ['$status', [FeeStatus.PENDING, FeeStatus.PARTIAL, FeeStatus.OVERDUE]] };
    const [agg] = await SchoolCacheInterceptor.remember(schoolCode, `fees-totals|${filterKey}`, () => FeeModel.aggregate([
      { $match: filter },
      { $group: {
        _id: null,
        total: { $sum: { $ifNull: ['$netAmount', '$totalAmount'] } },
        collected: { $sum: { $ifNull: ['$paidAmount', 0] } },
        pending: { $sum: { $cond: [{ $and: [open, { $gte: ['$dueDate', now] }] }, '$balanceAmount', 0] } },
        overdue: { $sum: { $cond: [{ $and: [open, { $lt: ['$dueDate', now] }] }, '$balanceAmount', 0] } },
      } },
    ]).exec());
    const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

    return {
      data: fees,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      summary: { total: r2(agg?.total), collected: r2(agg?.collected), pending: r2(agg?.pending), overdue: r2(agg?.overdue) },
    };
  }

  /**
   * Get fees for the currently logged-in student
   */
  async getMyFees(
    profileId: string,
    profileModel: string,
    schoolCode: string,
    query: { status?: string; page?: number; limit?: number },
  ) {
    // Only allow students to access their own fees
    if (profileModel !== 'Student' || !profileId) {
      return {
        success: true,
        data: [],
        total: 0,
        page: 1,
        limit: 20,
        totalPages: 0,
        summary: { pending: 0, collected: 0, overdue: 0, total: 0 },
      };
    }

    const { status, page = 1, limit = 20 } = query;
    const skip = (page - 1) * limit;
    const studentId = new Types.ObjectId(profileId);

    // Get fee model (tenant-aware if needed)
    let feeModel = (await this.feeModelOf());
    if (schoolCode) {
      try {
        feeModel = await this.tenantDatabaseService.getTenantModel<FeeDocument>(
          schoolCode,
          'Fee',
        );
      } catch {
        // Fall back to main model
      }
    }

    const filter: any = { student: studentId };
    if (status) {
      filter.status = status;
    }

    const [fees, total] = await Promise.all([
      feeModel
        .find(filter)
        .populate('student', 'firstName lastName admissionNumber')
        .populate('class', 'name')
        .populate('academicYear', 'name year')
        .sort({ year: -1, periodNumber: -1, dueDate: -1 })
        .skip(skip)
        .limit(limit)
        .exec(),
      feeModel.countDocuments(filter),
    ]);

    // Calculate summary
    const allFees = await feeModel.find({ student: studentId });
    let pending = 0, collected = 0, overdue = 0, totalAmount = 0;
    
    allFees.forEach((f: any) => {
      totalAmount += f.totalAmount || 0;
      collected += f.paidAmount || 0;
      if (f.status === 'overdue') {
        overdue += f.dueAmount || f.balanceAmount || 0;
      } else if (f.status === 'pending' || f.status === 'partial') {
        pending += f.dueAmount || f.balanceAmount || 0;
      }
    });

    return {
      success: true,
      data: fees,
      total,
      page: Number(page),
      limit: Number(limit),
      totalPages: Math.ceil(total / limit),
      summary: { pending, collected, overdue, total: totalAmount },
    };
  }

  async findById(id: string, schoolId: string, schoolCode?: string) {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException('Invalid fee ID');
    }

    // Each school's bills live in that school's own database
    const Model: any = schoolCode
      ? await this.tenantDatabaseService.getTenantModel<FeeDocument>(schoolCode, 'Fee')
      : (await this.feeModelOf());
    const fee = await Model
      .findOne(schoolCode ? { _id: new Types.ObjectId(id) } : {
        _id: new Types.ObjectId(id),
        school: new Types.ObjectId(schoolId),
      })
      .populate(
        'student',
        'firstName lastName admissionNumber rollNumber contact',
      )
      .populate('academicYear', 'name year')
      .exec();

    if (!fee) {
      throw new NotFoundException('Fee not found');
    }

    return fee;
  }

  async findByStudent(studentId: string, academicYearId: string) {
    if (
      !Types.ObjectId.isValid(studentId) ||
      !Types.ObjectId.isValid(academicYearId)
    ) {
      throw new BadRequestException('Invalid student or academic year ID');
    }

    const fees = await (await this.feeModelOf())
      .find({
        student: new Types.ObjectId(studentId),
        academicYear: new Types.ObjectId(academicYearId),
      })
      .populate('academicYear', 'name year')
      .sort({ year: 1, month: 1 })
      .exec();

    return fees;
  }

  async update(id: string, updateFeeDto: UpdateFeeDto, schoolId: string) {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException('Invalid fee ID');
    }

    const existingFee = await (await this.feeModelOf()).findOne({
      _id: new Types.ObjectId(id),
      school: new Types.ObjectId(schoolId),
    });

    if (!existingFee) {
      throw new NotFoundException('Fee not found');
    }

    if (existingFee.paidAmount > 0) {
      throw new BadRequestException('Cannot update fee with existing payments');
    }

    const updateData: any = { ...updateFeeDto };

    if (updateFeeDto.feeComponents) {
      const totalAmount = updateFeeDto.feeComponents.reduce(
        (sum, comp) => sum + comp.amount,
        0,
      );
      const discount = updateFeeDto.feeComponents.reduce(
        (sum, comp) => sum + (comp.discount || 0),
        0,
      );
      const fine = updateFeeDto.feeComponents.reduce(
        (sum, comp) => sum + (comp.fine || 0),
        0,
      );
      const netAmount = totalAmount - discount + fine;

      updateData.totalAmount = totalAmount;
      updateData.discount = discount;
      updateData.fine = fine;
      updateData.netAmount = netAmount;
      updateData.balanceAmount = netAmount;
    }

    if (updateFeeDto.student) {
      updateData.student = new Types.ObjectId(updateFeeDto.student);
    }

    if (updateFeeDto.academicYear) {
      updateData.academicYear = new Types.ObjectId(updateFeeDto.academicYear);
    }

    const updatedFee = await (await this.feeModelOf())
      .findByIdAndUpdate(id, updateData, { new: true })
      .populate('student', 'firstName lastName admissionNumber')
      .populate('academicYear', 'name year')
      .exec();

    return updatedFee;
  }

  async recordPayment(
    feeId: string,
    paymentDto: RecordPaymentDto,
    receivedBy: string,
    schoolCode: string,
  ) {
    if (!Types.ObjectId.isValid(feeId)) {
      throw new BadRequestException('Invalid fee ID');
    }

    // Use tenant-specific database
    const FeeModel = await this.tenantDatabaseService.getTenantModel<FeeDocument>(
      schoolCode,
      'Fee',
    );

    const fee = await FeeModel.findById(feeId).exec();

    if (!fee) {
      throw new NotFoundException('Fee not found');
    }

    if (fee.status === FeeStatus.PAID) {
      throw new BadRequestException('Fee is already fully paid');
    }
    if (fee.status === FeeStatus.WAIVED) {
      throw new BadRequestException('This bill was waived; nothing to pay');
    }
    if (!(paymentDto.amount > 0)) {
      throw new BadRequestException('Enter an amount greater than 0');
    }

    if (paymentDto.amount > fee.balanceAmount) {
      throw new BadRequestException(
        `Payment amount (${paymentDto.amount}) exceeds balance amount (${fee.balanceAmount})`,
      );
    }

    const receiptNumber = await this.generateReceiptNumber(schoolCode);

    const payment = {
      amount: paymentDto.amount,
      date: paymentDto.date ? new Date(paymentDto.date) : new Date(),
      method: paymentDto.method,
      transactionId: paymentDto.transactionId || '',
      receiptNumber,
      receivedBy: new Types.ObjectId(receivedBy),
      remarks: paymentDto.remarks || '',
    };

    const paidBefore = fee.paidAmount;
    fee.payments.push(payment);
    fee.paidAmount = Math.round(((Number(fee.paidAmount) || 0) + paymentDto.amount) * 100) / 100;
    fee.balanceAmount = Math.max(0, Math.round((fee.netAmount - fee.paidAmount) * 100) / 100);

    if (fee.balanceAmount === 0) {
      fee.status = FeeStatus.PAID;
    } else if (fee.paidAmount > 0) {
      fee.status = FeeStatus.PARTIAL;
    }

    // only write if nobody else paid this bill since we read it (two people at the same moment)
    const saved = await FeeModel.updateOne(
      { _id: fee._id, paidAmount: paidBefore == null ? { $in: [null, 0] } : paidBefore },
      { $push: { payments: payment }, $set: { paidAmount: fee.paidAmount, balanceAmount: fee.balanceAmount, status: fee.status } },
    );
    if (!saved.modifiedCount) {
      throw new ConflictException('Someone else just took a payment for this bill. Please open it again and check before paying.');
    }

    return {
      fee,
      payment,
      receiptNumber,
    };
  }

  private async tenantFee(feeId: string, schoolCode: string) {
    if (!Types.ObjectId.isValid(feeId)) throw new BadRequestException('Invalid fee ID');
    const FeeModel = schoolCode
      ? await this.tenantDatabaseService.getTenantModel<FeeDocument>(schoolCode, 'Fee')
      : (await this.feeModelOf());
    const fee: any = await FeeModel.findById(feeId).exec();
    if (!fee) throw new NotFoundException('Fee not found');
    return fee;
  }

  private static round2(n: number) { return Math.round((Number(n) || 0) * 100) / 100; }

  private static recalc(fee: any) {
    fee.netAmount = FeesService.round2(Math.max(0, (Number(fee.totalAmount) || 0) - (Number(fee.discount) || 0) + (Number(fee.fine) || 0)));
    fee.balanceAmount = FeesService.round2(Math.max(0, fee.netAmount - (Number(fee.paidAmount) || 0)));
    fee.status = statusFor(fee);
  }

  private static logChange(fee: any, type: string, amount: number, reason: string, userId?: string) {
    fee.changeLog = [...(fee.changeLog || []), {
      id: new Types.ObjectId().toHexString(), type, amount, reason: reason || '', at: new Date(),
      ...(userId && Types.ObjectId.isValid(userId) ? { by: new Types.ObjectId(userId) } : {}),
    }];
    fee.markModified?.('changeLog');
  }

  /** One-off discount on one bill (amount, or % of the bill before discounts). */
  async applyDiscount(feeId: string, discountDto: ApplyDiscountDto & { valueType?: string }, schoolCode?: string, userId?: string) {
    const fee = await this.tenantFee(feeId, schoolCode);
    if (fee.status === FeeStatus.PAID || fee.status === FeeStatus.WAIVED) {
      throw new BadRequestException('This bill is already settled');
    }
    const raw = discountDto.valueType === 'percent'
      ? (Number(fee.totalAmount) || 0) * Math.min(100, Number(discountDto.amount) || 0) / 100
      : Number(discountDto.amount) || 0;
    const room = Math.max(0, (Number(fee.netAmount) || 0) - (Number(fee.paidAmount) || 0));
    const amount = FeesService.round2(Math.min(raw, room));
    if (amount <= 0) throw new BadRequestException('Nothing left to discount on this bill');
    fee.discount = FeesService.round2((Number(fee.discount) || 0) + amount);
    FeesService.recalc(fee);
    FeesService.logChange(fee, 'discount', amount, discountDto.reason, userId);
    await fee.save();
    return fee;
  }

  /** One-off fine / extra charge on one bill. */
  async applyFine(feeId: string, fineDto: ApplyFineDto, schoolCode?: string, userId?: string) {
    const fee = await this.tenantFee(feeId, schoolCode);
    if (fee.status === FeeStatus.WAIVED) throw new BadRequestException('This bill was waived');
    const amount = FeesService.round2(Number(fineDto.amount) || 0);
    if (amount <= 0) throw new BadRequestException('Enter an amount greater than 0');
    fee.fine = FeesService.round2((Number(fee.fine) || 0) + amount);
    FeesService.recalc(fee);
    FeesService.logChange(fee, 'fine', amount, fineDto.reason, userId);
    await fee.save();
    return fee;
  }

  /** Waive what is still unpaid on one bill. */
  async waiveFee(feeId: string, reason: string, schoolCode?: string, userId?: string) {
    const fee = await this.tenantFee(feeId, schoolCode);
    if (fee.status === FeeStatus.PAID || fee.status === FeeStatus.WAIVED) {
      throw new BadRequestException('This bill is already settled');
    }
    const amount = FeesService.round2(Math.max(0, (Number(fee.netAmount) || 0) - (Number(fee.paidAmount) || 0)));
    fee.discount = FeesService.round2((Number(fee.discount) || 0) + amount);
    FeesService.recalc(fee);
    fee.status = FeeStatus.WAIVED;
    fee.remarks = reason || fee.remarks;
    FeesService.logChange(fee, 'waive', amount, reason, userId);
    await fee.save();
    return fee;
  }

  async getPaymentHistory(studentId: string) {
    if (!Types.ObjectId.isValid(studentId)) {
      throw new BadRequestException('Invalid student ID');
    }

    const fees = await (await this.feeModelOf())
      .find({
        student: new Types.ObjectId(studentId),
        'payments.0': { $exists: true },
      })
      .populate('academicYear', 'name year')
      .sort({ 'payments.date': -1 })
      .exec();

    const payments = [];
    for (const fee of fees) {
      for (const payment of fee.payments) {
        payments.push({
          feeId: fee._id,
          month: fee.month,
          year: fee.year,
          ...payment,
        });
      }
    }

    return payments.sort(
      (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime(),
    );
  }

  async getPendingFees(schoolId: string, query: QueryFeeDto) {
    const filter: any = {
      school: new Types.ObjectId(schoolId),
      status: { $in: [FeeStatus.PENDING, FeeStatus.PARTIAL] },
    };

    if (query.classId) {
      const students = await (await this.studentModelOf())
        .find({
          currentClass: new Types.ObjectId(query.classId),
          school: new Types.ObjectId(schoolId),
        })
        .select('_id')
        .exec();

      filter.student = { $in: students.map((s) => s._id) };
    }

    const page = query.page || 1;
    const limit = query.limit || 20;
    const skip = (page - 1) * limit;

    const [fees, total] = await Promise.all([
      (await this.feeModelOf())
        .find(filter)
        .populate('student', 'firstName lastName admissionNumber rollNumber')
        .populate('academicYear', 'name year')
        .sort({ dueDate: 1 })
        .skip(skip)
        .limit(limit)
        .exec(),
      (await this.feeModelOf()).countDocuments(filter),
    ]);

    return {
      data: fees,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async getOverdueFees(schoolId: string) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const fees = await (await this.feeModelOf())
      .find({
        school: new Types.ObjectId(schoolId),
        status: {
          $in: [FeeStatus.PENDING, FeeStatus.PARTIAL, FeeStatus.OVERDUE],
        },
        dueDate: { $lt: today },
      })
      .populate(
        'student',
        'firstName lastName admissionNumber rollNumber contact',
      )
      .populate('academicYear', 'name year')
      .sort({ dueDate: 1 })
      .exec();

    for (const fee of fees) {
      if (fee.status !== FeeStatus.OVERDUE) {
        fee.status = FeeStatus.OVERDUE;
        await fee.save();
      }
    }

    return fees;
  }

  async getDefaulters(schoolId: string, classId?: string) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const filter: any = {
      school: new Types.ObjectId(schoolId),
      status: {
        $in: [FeeStatus.PENDING, FeeStatus.PARTIAL, FeeStatus.OVERDUE],
      },
      dueDate: { $lt: today },
    };

    if (classId) {
      const students = await (await this.studentModelOf())
        .find({
          currentClass: new Types.ObjectId(classId),
          school: new Types.ObjectId(schoolId),
        })
        .select('_id')
        .exec();

      filter.student = { $in: students.map((s) => s._id) };
    }

    const fees = await (await this.feeModelOf())
      .find(filter)
      .populate(
        'student',
        'firstName lastName admissionNumber rollNumber contact',
      )
      .exec();

    const defaultersMap = new Map();

    for (const fee of fees) {
      const studentId = fee.student._id.toString();
      if (!defaultersMap.has(studentId)) {
        defaultersMap.set(studentId, {
          student: fee.student,
          totalPending: 0,
          pendingCount: 0,
          fees: [],
        });
      }

      const defaulter = defaultersMap.get(studentId);
      defaulter.totalPending += fee.balanceAmount;
      defaulter.pendingCount += 1;
      defaulter.fees.push({
        feeId: fee._id,
        month: fee.month,
        year: fee.year,
        balanceAmount: fee.balanceAmount,
        dueDate: fee.dueDate,
      });
    }

    return Array.from(defaultersMap.values());
  }

  async getFeeStatistics(schoolId: string, month?: number, year?: number) {
    const filter: any = { school: new Types.ObjectId(schoolId) };

    if (month !== undefined) {
      filter.month = month;
    }

    if (year !== undefined) {
      filter.year = year;
    }

    const fees = await (await this.feeModelOf()).find(filter).exec();

    const totalExpected = fees.reduce((sum, fee) => sum + fee.netAmount, 0);
    const totalCollected = fees.reduce((sum, fee) => sum + fee.paidAmount, 0);
    const totalPending = fees.reduce((sum, fee) => sum + fee.balanceAmount, 0);

    const statusBreakdown = {
      pending: fees.filter((f) => f.status === FeeStatus.PENDING).length,
      partial: fees.filter((f) => f.status === FeeStatus.PARTIAL).length,
      paid: fees.filter((f) => f.status === FeeStatus.PAID).length,
      overdue: fees.filter((f) => f.status === FeeStatus.OVERDUE).length,
      waived: fees.filter((f) => f.status === FeeStatus.WAIVED).length,
    };

    return {
      totalFees: fees.length,
      totalExpected,
      totalCollected,
      totalPending,
      collectionRate:
        totalExpected > 0 ? (totalCollected / totalExpected) * 100 : 0,
      statusBreakdown,
    };
  }

  async getCollectionReport(schoolId: string, startDate: Date, endDate: Date) {
    const fees = await (await this.feeModelOf())
      .find({
        school: new Types.ObjectId(schoolId),
        'payments.date': {
          $gte: startDate,
          $lte: endDate,
        },
      })
      .populate('student', 'firstName lastName admissionNumber')
      .exec();

    const collections = [];
    let totalCollection = 0;

    for (const fee of fees) {
      for (const payment of fee.payments) {
        const paymentDate = new Date(payment.date);
        if (paymentDate >= startDate && paymentDate <= endDate) {
          collections.push({
            date: payment.date,
            receiptNumber: payment.receiptNumber,
            student: fee.student,
            amount: payment.amount,
            method: payment.method,
            transactionId: payment.transactionId,
          });
          totalCollection += payment.amount;
        }
      }
    }

    const methodBreakdown = collections.reduce((acc, c) => {
      acc[c.method] = (acc[c.method] || 0) + c.amount;
      return acc;
    }, {});

    return {
      startDate,
      endDate,
      totalCollection,
      transactionCount: collections.length,
      methodBreakdown,
      collections: collections.sort(
        (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime(),
      ),
    };
  }

  async getStudentFeeStatement(studentId: string, academicYearId: string) {
    if (
      !Types.ObjectId.isValid(studentId) ||
      !Types.ObjectId.isValid(academicYearId)
    ) {
      throw new BadRequestException('Invalid student or academic year ID');
    }

    const student = await (await this.studentModelOf()).findById(studentId).exec();
    if (!student) {
      throw new NotFoundException('Student not found');
    }

    const fees = await (await this.feeModelOf())
      .find({
        student: new Types.ObjectId(studentId),
        academicYear: new Types.ObjectId(academicYearId),
      })
      .populate('academicYear', 'name year')
      .sort({ year: 1, month: 1 })
      .exec();

    const totalExpected = fees.reduce((sum, fee) => sum + fee.netAmount, 0);
    const totalPaid = fees.reduce((sum, fee) => sum + fee.paidAmount, 0);
    const totalPending = fees.reduce((sum, fee) => sum + fee.balanceAmount, 0);

    return {
      student: {
        id: student._id,
        name: `${student.firstName} ${student.lastName}`,
        admissionNumber: student.admissionNumber,
      },
      academicYear: fees[0]?.academicYear,
      summary: {
        totalExpected,
        totalPaid,
        totalPending,
        totalFees: fees.length,
      },
      fees: fees.map((fee) => ({
        id: fee._id,
        month: fee.month,
        year: fee.year,
        totalAmount: fee.totalAmount,
        discount: fee.discount,
        fine: fee.fine,
        netAmount: fee.netAmount,
        paidAmount: fee.paidAmount,
        balanceAmount: fee.balanceAmount,
        status: fee.status,
        dueDate: fee.dueDate,
        payments: fee.payments,
      })),
    };
  }

  /** Next receipt number for a school: FEE-YYYYMMDD-0001 (counted in that school's own database). */
  async nextReceiptNumber(schoolCode?: string): Promise<string> {
    return this.generateReceiptNumber(schoolCode);
  }

  /**
   * Next receipt number for today: FEE-YYYYMMDD-0001, -0002 …
   * Taken from an atomic counter in the school's database, so two payments at the same
   * moment can never get the same number. The first time a day's counter is used it starts
   * after the highest receipt already issued that day.
   */
  private async generateReceiptNumber(schoolCode?: string): Promise<string> {
    // the school's own date (a payment at 1 a.m. on 1 January in India is a 1 January receipt, not 31 December)
    let tz: string | undefined;
    try {
      const School: any = (this as any).feeModel?.db?.models?.['School'];
      if (School && schoolCode) tz = (await School.findOne({ code: new RegExp(`^${String(schoolCode).replace(/[^\w-]/g, '')}$`, 'i') }).select('settings.timezone').lean())?.settings?.timezone;
    } catch { /* fall back to the default zone */ }
    const dateStr = todayIn(tz).toISOString().slice(0, 10).replace(/-/g, '');
    const Model: any = schoolCode
      ? await this.tenantDatabaseService.getTenantModel<FeeDocument>(schoolCode, 'Fee')
      : (await this.feeModelOf());
    const counters = Model.db.collection('counters');
    const key = `receipt-${dateStr}`;
    if (!(await counters.findOne({ _id: key }))) {
      const prefix = `^FEE-${dateStr}-`;
      const [top] = await Model.aggregate([
        { $match: { 'payments.receiptNumber': { $regex: prefix } } },
        { $unwind: '$payments' },
        { $match: { 'payments.receiptNumber': { $regex: prefix } } },
        { $group: { _id: null, last: { $max: '$payments.receiptNumber' } } },
      ]);
      const already = top?.last ? parseInt(String(top.last).split('-').pop() || '0', 10) || 0 : 0;
      try {
        await counters.updateOne({ _id: key }, { $max: { seq: already } }, { upsert: true });
      } catch (e: any) {
        if (e?.code !== 11000) throw e; // another payment created it at the same moment
      }
    }
    const r = await counters.findOneAndUpdate({ _id: key }, { $inc: { seq: 1 } }, { returnDocument: 'after', upsert: true });
    const seq = (r?.value ?? r)?.seq ?? 1;
    return `FEE-${dateStr}-${String(seq).padStart(4, '0')}`;
  }

  // =====================================================
  // FEE STRUCTURE METHODS (New)
  // =====================================================

  /**
   * Create a new fee structure for a class/section
   */
  async createFeeStructure(
    dto: CreateFeeStructureDto,
    schoolCode: string,
    userId: string,
  ) {
    const FeeStructureModel = await this.tenantDatabaseService.getTenantModel<FeeStructureDocument>(
      schoolCode,
      'FeeStructure',
    );

    const components = this.normalizeFeeComponents(dto.components);
    const totalAmount = getFeeStructureStartingAmount(components);

    const structure = new FeeStructureModel({
      academicYear: new Types.ObjectId(dto.academicYear),
      class: new Types.ObjectId(dto.class),
      section: dto.section || null,
      name: dto.name,
      billingCycle: dto.billingCycle,
      splitOption: dto.billingCycle === BillingCycle.YEARLY ? dto.splitOption : SplitOption.NO_SPLIT,
      components,
      totalAmount,
      dueDays: dto.dueDays || [10],
      lateFeePenalty: dto.lateFeePenalty || 0,
      lateFeeType: (dto as any).lateFeeType || 'percent',
      lateFeeRepeat: (dto as any).lateFeeRepeat || 'once',
      lateFeeMax: (dto as any).lateFeeMax || 0,
      gracePeriodDays: dto.gracePeriodDays ?? 5,
      description: dto.description,
      isActive: true,
      createdBy: new Types.ObjectId(userId),
    });

    await structure.save();
    this.logger.log(`Created fee structure ${dto.name} for class ${dto.class}`);
    return structure;
  }

  /**
   * Get all fee structures for a school
   */
  async getFeeStructures(schoolCode: string, query: QueryFeeStructureDto) {
    const FeeStructureModel = await this.tenantDatabaseService.getTenantModel<FeeStructureDocument>(
      schoolCode,
      'FeeStructure',
    );

    const filter: any = {};
    if (query.academicYear) filter.academicYear = new Types.ObjectId(query.academicYear);
    if (query.classId) filter.class = new Types.ObjectId(query.classId);
    if (query.section) filter.section = query.section;
    if (query.isActive !== undefined) filter.isActive = query.isActive;

    const structures = await FeeStructureModel.find(filter)
      .populate('academicYear', 'name year')
      .populate('class', 'name grade')
      .sort({ createdAt: -1 })
      .exec();

    return structures;
  }

  /**
   * Get fee structure by ID
   */
  async getFeeStructureById(id: string, schoolCode: string) {
    const FeeStructureModel = await this.tenantDatabaseService.getTenantModel<FeeStructureDocument>(
      schoolCode,
      'FeeStructure',
    );

    const structure = await FeeStructureModel.findById(id)
      .populate('academicYear', 'name year')
      .populate('class', 'name grade')
      .exec();

    if (!structure) {
      throw new NotFoundException('Fee structure not found');
    }

    return structure;
  }

  async previewFeeStructure(id: string, schoolCode: string) {
    const FeeStructureModel = await this.tenantDatabaseService.getTenantModel<FeeStructureDocument>(
      schoolCode,
      'FeeStructure',
    );
    const StudentModel = await this.tenantDatabaseService.getTenantModel<StudentDocument>(
      schoolCode,
      'Student',
    );
    const structure = await FeeStructureModel.findById(id).exec();
    if (!structure) {
      throw new NotFoundException('Fee structure not found');
    }

    const studentFilter: any = { currentClass: structure.class };
    if (structure.section) studentFilter.currentSection = structure.section;
    const students = await StudentModel.find(studentFilter)
      .select('transportInfo')
      .lean()
      .exec();
    const transportUsers = students.filter(student => student.transportInfo?.usesTransport === true);
    const personalizedComponents = structure.components.filter(component =>
      component.pricingType === FeeComponentPricingType.DISTANCE_TIERED ||
      component.appliesTo === FeeComponentApplicability.TRANSPORT_USERS,
    );

    return {
      totalStudents: students.length,
      transportUsers: transportUsers.length,
      missingDistanceCount: personalizedComponents.some(component =>
        component.pricingType === FeeComponentPricingType.DISTANCE_TIERED,
      ) ? transportUsers.filter(student =>
        typeof student.transportInfo?.distanceKm !== 'number' ||
        !Number.isFinite(student.transportInfo.distanceKm) ||
        student.transportInfo.distanceKm < 0,
      ).length : 0,
      components: personalizedComponents.map(component => {
        const isDistanceTiered = component.pricingType === FeeComponentPricingType.DISTANCE_TIERED;
        const tierCounts = (component.distanceTiers || []).map((tier, index) => {
          const previousMax = index > 0 ? component.distanceTiers![index - 1].maxDistanceKm : null;
          const label = tier.maxDistanceKm == null
            ? previousMax == null ? 'All distances' : `Over ${previousMax} km`
            : previousMax == null
              ? `0-${tier.maxDistanceKm} km`
              : `Over ${previousMax}-${tier.maxDistanceKm} km`;
          const studentCount = transportUsers.filter(student => {
            const distanceKm = student.transportInfo?.distanceKm;
            if (typeof distanceKm !== 'number' || !Number.isFinite(distanceKm) || distanceKm < 0) {
              return false;
            }
            return (previousMax == null || distanceKm > previousMax) &&
              (tier.maxDistanceKm == null || distanceKm <= tier.maxDistanceKm);
          }).length;
          return { label, amount: tier.amount, studentCount };
        });

        return {
          name: component.name,
          pricingType: component.pricingType || FeeComponentPricingType.FIXED,
          eligibleStudents: transportUsers.length,
          tiers: isDistanceTiered ? tierCounts : [],
        };
      }),
    };
  }

  /**
   * Update fee structure
   */
  async updateFeeStructure(
    id: string,
    dto: UpdateFeeStructureDto,
    schoolCode: string,
  ) {
    const FeeStructureModel = await this.tenantDatabaseService.getTenantModel<FeeStructureDocument>(
      schoolCode,
      'FeeStructure',
    );

    const updateData: any = { ...dto };
    if (dto.components) {
      updateData.components = this.normalizeFeeComponents(dto.components);
      updateData.totalAmount = getFeeStructureStartingAmount(updateData.components);
    }

    const structure = await FeeStructureModel.findByIdAndUpdate(id, updateData, { new: true })
      .populate('academicYear', 'name year')
      .populate('class', 'name grade')
      .exec();

    if (!structure) {
      throw new NotFoundException('Fee structure not found');
    }

    // a changed late fee rule applies to this plan's unpaid bills straight away (not at the next hourly check)
    const lateKeys = ['lateFeePenalty', 'lateFeeType', 'lateFeeRepeat', 'lateFeeMax', 'gracePeriodDays'];
    if (lateKeys.some(k => (dto as any)[k] !== undefined)) {
      await this.lateFees.applyLateFeesForPlan(schoolCode, id).catch(e => this.logger?.warn?.(`late fees: ${e?.message}`));
    }

    // Unpaid bills follow the plan (new prices, new due day, or new billing cycle).
    const sync = await this.syncUnpaidBills(structure, schoolCode);
    const out: any = typeof (structure as any).toObject === 'function' ? (structure as any).toObject() : structure;
    return { ...out, billsUpdated: sync.updated, billsRemoved: sync.removed };
  }

  /**
   * Bring a plan's unsettled bills in line with the plan after it was edited or replaced.
   *  - same billing cycle: fee heads/prices and due day are recalculated per student
   *    (bus distance, the student's discounts / waivers / extras, and one-off discounts
   *    and fines that staff added by hand are all kept)
   *  - billing cycle changed: untouched bills of the old cycle are removed so the student
   *    is not charged twice (the new cycle is billed right after)
   * Bills with any payment are never removed, and paid / waived bills are never touched.
   */
  async syncUnpaidBills(structure: any, schoolCode: string): Promise<{ updated: number; removed: number }> {
    const FeeModel = await this.tenantDatabaseService.getTenantModel<any>(schoolCode, 'Fee');
    const bills = await FeeModel.find({
      feeStructure: structure._id,
      status: { $in: [FeeStatus.PENDING, FeeStatus.OVERDUE, FeeStatus.PARTIAL] },
    });
    if (!bills.length) return { updated: 0, removed: 0 };

    const [StudentModel, AdjModel] = await Promise.all([
      this.tenantDatabaseService.getTenantModel<any>(schoolCode, 'Student'),
      this.tenantDatabaseService.getTenantModel<any>(schoolCode, 'FeeAdjustment'),
    ]);
    const studentIds = [...new Set(bills.map((b: any) => String(b.student)))].map(id => new Types.ObjectId(id));
    const students = await StudentModel.find({ _id: { $in: studentIds } }).select('transportInfo').lean();
    const transportOf = new Map(students.map((st: any) => [String(st._id), st.transportInfo]));
    const rules = await AdjModel.find({ student: { $in: studentIds }, academicYear: structure.academicYear?._id || structure.academicYear }).lean();
    const rulesOf = new Map<string, any[]>();
    for (const r of rules as any[]) {
      const k = String(r.student);
      if (!rulesOf.has(k)) rulesOf.set(k, []);
      rulesOf.get(k)!.push(r);
    }
    const dueDay = Math.min(28, Math.max(1, Number(structure.dueDays?.[0]) || 10));
    const round = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

    let updated = 0, removed = 0;
    for (const bill of bills as any[]) {
      if (bill.periodType !== structure.billingCycle) {
        const touched = (Number(bill.paidAmount) || 0) > 0 || (bill.changeLog || []).length > 0;
        if (!touched) { await bill.deleteOne(); removed++; }
        continue;
      }
      const before = JSON.stringify([bill.totalAmount, bill.netAmount, bill.balanceAmount, bill.dueDate, bill.adjustments]);
      const transport = transportOf.get(String(bill.student));
      const base: any[] = [];
      for (const component of structure.components || []) {
        const pricing = resolveFeeComponentPricing(component, transport);
        if (pricing.status === 'excluded') continue;
        if (pricing.status === 'missing_distance') {
          const old = (bill.feeComponents || []).find((c: any) => !c.adjustmentId && c.name === component.name);
          if (old) base.push(old);
          continue;
        }
        base.push({
          name: component.name, amount: pricing.amount, dueDate: bill.dueDate,
          discount: 0, discountReason: '', fine: 0, fineReason: '',
          ...(pricing.distanceKm !== undefined ? { calculationDetails: { pricingType: FeeComponentPricingType.DISTANCE_TIERED, distanceKm: pricing.distanceKm, distanceBand: pricing.distanceBand } } : {}),
        });
      }
      const due = new Date(bill.dueDate);
      // a bill added late keeps the fresh due date it was given
      if (!bill.addedLateDue) bill.dueDate = new Date(Date.UTC(due.getUTCFullYear(), due.getUTCMonth(), dueDay, 12));
      bill.feeComponents = [...base, ...(bill.feeComponents || []).filter((c: any) => c.adjustmentId)];
      // only rules already on this bill or regular ones; unused "next bill only" rules stay for the next new bill
      const studentRules = (rulesOf.get(String(bill.student)) || []).filter((r: any) => r.repeat !== 'once' || String(r.usedOnFee) === String(bill._id));
      applyRulesToFee(bill, rulesForBill(studentRules, bill));
      bill.netAmount = round(bill.netAmount);
      if (JSON.stringify([bill.totalAmount, bill.netAmount, bill.balanceAmount, bill.dueDate, bill.adjustments]) !== before) {
        bill.markModified('feeComponents');
        await bill.save();
        updated++;
      }
    }
    if (updated || removed) this.logger.log(`Plan "${structure.name}": ${updated} unpaid bill(s) updated, ${removed} removed`);
    return { updated, removed };
  }

  /**
   * Delete fee structure
   */
  async deleteFeeStructure(id: string, schoolCode: string) {
    const FeeStructureModel = await this.tenantDatabaseService.getTenantModel<FeeStructureDocument>(
      schoolCode,
      'FeeStructure',
    );

    const plan: any = await FeeStructureModel.findById(id).select('name').lean().exec();
    if (!plan) throw new NotFoundException('Fee plan not found');
    // money already taken against this plan is part of the accounts: keep the plan, let the school turn it off
    const FeeModel: any = await this.tenantDatabaseService.getTenantModel<any>(schoolCode, 'Fee');
    const paid = await FeeModel.countDocuments({ feeStructure: plan._id, $or: [{ paidAmount: { $gt: 0 } }, { 'payments.0': { $exists: true } }] });
    if (paid) {
      throw new BadRequestException(`${plan.name} has ${paid} ${paid === 1 ? 'bill' : 'bills'} with payments, so it can't be deleted. Turn the plan off instead; past bills stay for the accounts.`);
    }
    const removedBills = await FeeModel.deleteMany({ feeStructure: plan._id });
    await FeeStructureModel.deleteOne({ _id: plan._id }).exec();
    const n = removedBills?.deletedCount || 0;
    return { message: `${plan.name} deleted${n ? `, with its ${n} unpaid ${n === 1 ? 'bill' : 'bills'}` : ''}.` };
  }

  /**
   * Generate fees for all students in a class/section from a fee structure
   */
  /**
   * Students who should receive fees: currently enrolled ones only
   * (not graduated, dropped, transferred out, rejected or still pending approval).
   */
  static billableStudentFilter(classId: any, section?: string | null): any {
    const filter: any = {
      currentClass: classId,
      $or: [
        { status: { $in: [StudentStatus.ACTIVE, StudentStatus.TRANSFERRED_IN] } },
        { status: { $exists: false } },
        { status: null },
      ],
    };
    if (section) filter.currentSection = section;
    return filter;
  }

  async generateFeesFromStructure(
    dto: GenerateFeesFromStructureDto,
    schoolCode: string,
    userId: string,
  ) {
    const FeeStructureModel = await this.tenantDatabaseService.getTenantModel<FeeStructureDocument>(
      schoolCode,
      'FeeStructure',
    );
    const FeeModel = await this.tenantDatabaseService.getTenantModel<FeeDocument>(
      schoolCode,
      'Fee',
    );
    const StudentModel = await this.tenantDatabaseService.getTenantModel<StudentDocument>(
      schoolCode,
      'Student',
    );

    // Get the fee structure
    const structure = await FeeStructureModel.findById(dto.feeStructureId).exec();
    if (!structure) {
      throw new NotFoundException('Fee structure not found');
    }

    // Get students in this class/section
    const studentFilter: any = FeesService.billableStudentFilter(structure.class, structure.section);
    const students = await StudentModel.find(studentFilter).exec();

    // Each student's standing discounts / waivers / extra charges for this year
    const rulesByStudent = new Map<string, AdjustmentRule[]>();
    try {
      const AdjModel = await this.tenantDatabaseService.getTenantModel<any>(schoolCode, 'FeeAdjustment');
      const rules = await AdjModel.find({
        student: { $in: students.map(st => st._id) },
        academicYear: structure.academicYear,
        isActive: true,
      }).lean();
      for (const r of rules as any[]) {
        const k = String(r.student);
        if (!rulesByStudent.has(k)) rulesByStudent.set(k, []);
        rulesByStudent.get(k)!.push(r);
      }
    } catch (e) {
      this.logger.warn(`Could not load fee adjustments: ${(e as any)?.message}`);
    }

    if (students.length === 0) {
      throw new BadRequestException('No students found in this class/section');
    }

    // Determine which periods to generate
    const periodsToGenerate: number[] = [];
    if (dto.generateAllPeriods) {
      const periodsCount = this.getPeriodsCountForType(dto.periodType);
      for (let i = 1; i <= periodsCount; i++) {
        periodsToGenerate.push(i);
      }
    } else {
      periodsToGenerate.push(dto.periodNumber);
    }

    const totalCreated: any[] = [];
    const totalErrors: any[] = [];
    let skipped = 0;

    for (const periodNumber of periodsToGenerate) {
      // Generate period label if not provided
      const periodLabel = this.generatePeriodLabel(dto.periodType, periodNumber, dto.year);

      // Calculate due date
      const dueDate = (dto as any).dueDate
        ? new Date((dto as any).dueDate)
        : this.calculateDueDate(dto.periodType, periodNumber, dto.year, structure.dueDays[0] || 10);

      // A bill made after its normal due date (a student who joined late, a plan set up mid-period, earlier periods
      // charged on purpose) is not late the moment it appears: it is due 7 days from today.
      const startToday = new Date(); startToday.setUTCHours(0, 0, 0, 0);
      const lateAdded = dueDate < startToday;
      const freshDue = new Date(Date.UTC(startToday.getUTCFullYear(), startToday.getUTCMonth(), startToday.getUTCDate() + 7, 12));
      const billDue = lateAdded ? freshDue : dueDate;

      for (const student of students) {
        try {
          // Check if fee already exists for this period
          const existingFee = await FeeModel.findOne({
            student: student._id,
            periodType: dto.periodType,
            periodNumber: periodNumber,
            year: dto.year,
          }).exec();

          if (existingFee) {
            totalErrors.push({
              studentId: student._id.toString(),
              studentName: `${student.firstName} ${student.lastName}`,
              periodNumber,
              error: 'Fee already exists for this period',
            });
            continue;
          }

          const feeComponents: any[] = [];
          let missingDistanceComponent: string | null = null;
          for (const component of structure.components) {
            const pricing = resolveFeeComponentPricing(component, student.transportInfo);
            if (pricing.status === 'missing_distance') {
              missingDistanceComponent = component.name;
              break;
            }
            if (pricing.status === 'excluded') continue;

            feeComponents.push({
              name: component.name,
              amount: pricing.amount,
              dueDate: billDue,
              discount: 0,
              discountReason: '',
              fine: 0,
              fineReason: '',
              ...(pricing.distanceKm !== undefined ? {
                calculationDetails: {
                  pricingType: FeeComponentPricingType.DISTANCE_TIERED,
                  distanceKm: pricing.distanceKm,
                  distanceBand: pricing.distanceBand,
                },
              } : {}),
            });
          }

          if (missingDistanceComponent) {
            totalErrors.push({
              studentId: student._id.toString(),
              studentName: `${student.firstName} ${student.lastName}`,
              periodNumber,
              error: `Add this student's distance in Transport before charging ${missingDistanceComponent}`,
            });
            continue;
          }
          if (feeComponents.length === 0) {
            skipped++;
            continue;
          }

          const totalAmount = feeComponents.reduce((sum, component) => sum + component.amount, 0);
          const netAmount = totalAmount;

          const fee = new FeeModel({
            academicYear: structure.academicYear,
            student: student._id,
            class: structure.class,
            section: structure.section,
            feeStructure: structure._id,
            periodType: dto.periodType,
            periodNumber: periodNumber,
            periodLabel,
            month: this.getPeriodStartMonth(dto.periodType, periodNumber),
            year: dto.year,
            feeComponents,
            totalAmount,
            discount: 0,
            fine: 0,
            netAmount,
            paidAmount: 0,
            balanceAmount: netAmount,
            status: billDue < new Date() ? FeeStatus.OVERDUE : FeeStatus.PENDING,
            dueDate: billDue,
            ...(lateAdded ? { addedLateDue: billDue } : {}),
            remarks: dto.remarks || '',
            isCustom: false,
          });

          // Apply the student's discounts / waivers / extra charges
          const studentRules = rulesByStudent.get(String(student._id));
          if (studentRules?.length) {
            const applicable = rulesForBill(studentRules, fee);
            if (applicable.length) applyRulesToFee(fee, applicable);
            await fee.save();
            const onceIds = applicable.filter(r => r.repeat === 'once').map(r => r._id);
            if (onceIds.length) {
              const AdjModel = await this.tenantDatabaseService.getTenantModel<any>(schoolCode, 'FeeAdjustment');
              await AdjModel.updateMany({ _id: { $in: onceIds }, usedOnFee: { $exists: false } }, { usedOnFee: fee._id });
              for (const r of studentRules) if (onceIds.some(id => String(id) === String(r._id))) r.usedOnFee = fee._id;
            }
          } else {
            await fee.save();
          }
          totalCreated.push(fee);
        } catch (error) {
          totalErrors.push({
            studentId: student._id.toString(),
            studentName: `${student.firstName} ${student.lastName}`,
            periodNumber,
            error: error.message,
          });
        }
      }
    }

    this.logger.log(`Generated ${totalCreated.length} fees from structure ${structure.name} for ${periodsToGenerate.length} period(s)`);
    return {
      success: totalCreated.length,
      totalSuccess: totalCreated.length,
      failed: totalErrors.length,
      totalStudents: students.length,
      skipped,
      periodsGenerated: periodsToGenerate.length,
      errors: totalErrors,
    };
  }

  private normalizeFeeComponents(components: FeeComponentDto[]): FeeComponent[] {
    if (!Array.isArray(components) || components.length === 0) {
      throw new BadRequestException('Add at least one fee component');
    }

    return components.map(component => {
      const pricingType = component.pricingType || FeeComponentPricingType.FIXED;
      const appliesTo = pricingType === FeeComponentPricingType.DISTANCE_TIERED
        ? FeeComponentApplicability.TRANSPORT_USERS
        : component.appliesTo || FeeComponentApplicability.ALL_STUDENTS;

      if (pricingType === FeeComponentPricingType.FIXED) {
        if (typeof component.amount !== 'number' || !Number.isFinite(component.amount) || component.amount < 0) {
          throw new BadRequestException(`Enter a valid amount for fee component ${component.name}`);
        }
        return {
          ...component,
          isOptional: component.isOptional ?? false,
          amount: component.amount,
          pricingType,
          appliesTo,
          distanceTiers: [],
        };
      }

      const tiers = component.distanceTiers || [];
      if (tiers.length === 0) {
        throw new BadRequestException(`Add distance bands for fee component ${component.name}`);
      }

      let previousMax = 0;
      tiers.forEach((tier, tierIndex) => {
        if (typeof tier.amount !== 'number' || !Number.isFinite(tier.amount) || tier.amount < 0) {
          throw new BadRequestException(`Enter a valid amount in every distance band for ${component.name}`);
        }
        if (tier.maxDistanceKm == null) {
          if (tierIndex !== tiers.length - 1) {
            throw new BadRequestException(`Only the last distance band may have no upper limit for ${component.name}`);
          }
        } else {
          if (!Number.isFinite(tier.maxDistanceKm) || tier.maxDistanceKm <= previousMax) {
            throw new BadRequestException(`Distance bands must increase without gaps or overlaps for ${component.name}`);
          }
          previousMax = tier.maxDistanceKm;
        }
      });
      if (tiers[tiers.length - 1].maxDistanceKm != null) {
        throw new BadRequestException(`Add an open-ended last distance band for ${component.name}`);
      }

      return {
        ...component,
        isOptional: component.isOptional ?? false,
        amount: 0,
        pricingType,
        appliesTo,
        distanceTiers: tiers.map(tier => ({
          maxDistanceKm: tier.maxDistanceKm ?? null,
          amount: tier.amount,
        })),
      };
    });
  }

  /**
   * Get the number of periods for a given period type
   */
  private getPeriodsCountForType(periodType: FeePeriodType): number {
    switch (periodType) {
      case FeePeriodType.MONTHLY:
        return 12;
      case FeePeriodType.QUARTERLY:
        return 4;
      case FeePeriodType.HALF_YEARLY:
        return 2;
      case FeePeriodType.YEARLY:
        return 1;
      default:
        return 1;
    }
  }

  /**
   * Create individual fee for a specific student
   */
  async createIndividualFee(
    dto: CreateIndividualFeeDto,
    schoolCode: string,
    userId: string,
  ) {
    const FeeModel = await this.tenantDatabaseService.getTenantModel<FeeDocument>(
      schoolCode,
      'Fee',
    );
    const StudentModel = await this.tenantDatabaseService.getTenantModel<StudentDocument>(
      schoolCode,
      'Student',
    );

    // Verify student exists
    const student = await StudentModel.findById(dto.studentId).exec();
    if (!student) {
      throw new NotFoundException('Student not found');
    }

    // Check for existing fee
    const existingFee = await FeeModel.findOne({
      student: new Types.ObjectId(dto.studentId),
      periodType: dto.periodType,
      periodNumber: dto.periodNumber,
      year: dto.year,
    }).exec();

    if (existingFee) {
      throw new ConflictException('Fee already exists for this student and period');
    }

    const periodLabel = dto.periodLabel || this.generatePeriodLabel(dto.periodType, dto.periodNumber, dto.year);
    const dueDate = this.calculateDueDate(dto.periodType, dto.periodNumber, dto.year, 10);

    const feeComponents = dto.components.map((comp) => ({
      name: comp.name,
      amount: comp.amount,
      dueDate,
      discount: 0,
      discountReason: '',
      fine: 0,
      fineReason: '',
    }));

    const totalAmount = dto.components.reduce((sum, c) => sum + c.amount, 0);
    const discount = dto.discount || 0;
    const netAmount = totalAmount - discount;

    const fee = new FeeModel({
      academicYear: new Types.ObjectId(dto.academicYear),
      student: new Types.ObjectId(dto.studentId),
      class: student.currentClass,
      section: student.currentSection,
      periodType: dto.periodType,
      periodNumber: dto.periodNumber,
      periodLabel,
      month: this.getPeriodStartMonth(dto.periodType, dto.periodNumber),
      year: dto.year,
      feeComponents,
      totalAmount,
      discount,
      fine: 0,
      netAmount,
      paidAmount: 0,
      balanceAmount: netAmount,
      status: FeeStatus.PENDING,
      dueDate,
      remarks: dto.remarks || dto.discountReason || '',
      isCustom: true,
    });

    await fee.save();
    return fee;
  }

  /**
   * Mark a fee as paid (partial or full)
   */
  async markFeeAsPaid(
    feeId: string,
    dto: MarkFeeAsPaidDto,
    schoolCode: string,
    userId: string,
  ) {
    const FeeModel = await this.tenantDatabaseService.getTenantModel<FeeDocument>(
      schoolCode,
      'Fee',
    );

    const fee = await FeeModel.findById(feeId).exec();
    if (!fee) {
      throw new NotFoundException('Fee not found');
    }

    if (fee.status === FeeStatus.PAID) {
      throw new BadRequestException('Fee is already fully paid');
    }
    if (fee.status === FeeStatus.WAIVED) {
      throw new BadRequestException('This bill was waived; nothing to pay');
    }

    const amount = dto.markFullyPaid || dto.amount == null ? fee.balanceAmount : dto.amount;
    if (!(amount > 0)) throw new BadRequestException('Nothing left to pay on this bill');

    if (amount > fee.balanceAmount) {
      throw new BadRequestException(`Amount exceeds balance (${fee.balanceAmount})`);
    }

    const receiptNumber = await this.generateReceiptNumber(schoolCode);

    const payment = {
      amount,
      date: new Date(),
      method: dto.paymentMethod || 'cash',
      transactionId: dto.transactionId || '',
      receiptNumber,
      receivedBy: new Types.ObjectId(userId),
      remarks: dto.remarks || '',
    };

    fee.payments.push(payment);
    fee.paidAmount = Math.round((fee.paidAmount + amount) * 100) / 100;
    fee.balanceAmount = Math.round((fee.netAmount - fee.paidAmount) * 100) / 100;
    fee.markedPaidBy = new Types.ObjectId(userId);
    fee.markedPaidAt = new Date();

    if (fee.balanceAmount <= 0) {
      fee.status = FeeStatus.PAID;
      fee.balanceAmount = 0;
    } else if (fee.paidAmount > 0) {
      fee.status = FeeStatus.PARTIAL;
    }

    await fee.save();

    return fee.populate('student', 'firstName lastName admissionNumber');
  }

  /**
   * Bulk mark fees as paid
   */
  async bulkMarkPaid(
    dto: BulkMarkPaidDto,
    schoolCode: string,
    userId: string,
  ) {
    const results = {
      success: 0,
      failed: 0,
      errors: [] as any[],
      receipts: [] as { feeId: string; receiptNumber: string; amount: number }[],
    };

    for (const feeId of dto.feeIds) {
      try {
        const paid: any = await this.markFeeAsPaid(
          feeId,
          {
            paymentMethod: dto.paymentMethod || 'cash',
            transactionId: dto.transactionId,
            remarks: dto.remarks,
            markFullyPaid: true,
          },
          schoolCode,
          userId,
        );
        const last = paid?.payments?.[paid.payments.length - 1];
        if (last) results.receipts.push({ feeId, receiptNumber: last.receiptNumber, amount: last.amount });
        results.success++;
      } catch (error) {
        results.failed++;
        results.errors.push({ feeId, error: error.message });
      }
    }

    return results;
  }

  /**
   * Get fees for a class/section with filters
   */
  async getClassFees(
    schoolCode: string,
    query: {
      academicYear?: string;
      classId?: string;
      section?: string;
      periodType?: FeePeriodType;
      periodNumber?: number;
      year?: number;
      status?: FeeStatus;
      page?: number;
      limit?: number;
    },
  ) {
    const FeeModel = await this.tenantDatabaseService.getTenantModel<FeeDocument>(
      schoolCode,
      'Fee',
    );

    const filter: any = {};
    if (query.academicYear) filter.academicYear = new Types.ObjectId(query.academicYear);
    if (query.classId) filter.class = new Types.ObjectId(query.classId);
    if (query.section) filter.section = query.section;
    if (query.periodType) filter.periodType = query.periodType;
    if (query.periodNumber) filter.periodNumber = query.periodNumber;
    if (query.year) filter.year = query.year;
    if (query.status) filter.status = query.status;

    const page = query.page || 1;
    const limit = query.limit || 50;
    const skip = (page - 1) * limit;

    const [fees, total] = await Promise.all([
      FeeModel.find(filter)
        .populate('student', 'firstName lastName admissionNumber rollNumber')
        .populate('class', 'name grade')
        .sort({ 'student.firstName': 1 })
        .skip(skip)
        .limit(limit)
        .exec(),
      FeeModel.countDocuments(filter),
    ]);

    // Calculate summary
    const allFees = await FeeModel.find(filter).exec();
    const summary = {
      totalStudents: allFees.length,
      totalAmount: allFees.reduce((sum, f) => sum + f.netAmount, 0),
      totalPaid: allFees.reduce((sum, f) => sum + f.paidAmount, 0),
      totalPending: allFees.reduce((sum, f) => sum + f.balanceAmount, 0),
      paidCount: allFees.filter(f => f.status === FeeStatus.PAID).length,
      partialCount: allFees.filter(f => f.status === FeeStatus.PARTIAL).length,
      pendingCount: allFees.filter(f => f.status === FeeStatus.PENDING).length,
      overdueCount: allFees.filter(f => f.status === FeeStatus.OVERDUE).length,
    };

    return {
      data: fees,
      summary,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  // Helper methods
  private generatePeriodLabel(periodType: FeePeriodType, periodNumber: number, year: number): string {
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    
    switch (periodType) {
      case FeePeriodType.MONTHLY:
        return `${months[periodNumber - 1]} ${year}`;
      case FeePeriodType.QUARTERLY:
        const quarterNames = ['Q1 (Jan-Mar)', 'Q2 (Apr-Jun)', 'Q3 (Jul-Sep)', 'Q4 (Oct-Dec)'];
        return `${quarterNames[periodNumber - 1]} ${year}`;
      case FeePeriodType.HALF_YEARLY:
        return periodNumber === 1 ? `H1 (Jan-Jun) ${year}` : `H2 (Jul-Dec) ${year}`;
      case FeePeriodType.YEARLY:
        return `${year}-${(year + 1).toString().slice(-2)}`;
      default:
        return `${periodNumber}/${year}`;
    }
  }

  private calculateDueDate(periodType: FeePeriodType, periodNumber: number, year: number, dueDay: number): Date {
    let month: number;
    
    switch (periodType) {
      case FeePeriodType.MONTHLY:
        month = periodNumber - 1; // 0-indexed
        break;
      case FeePeriodType.QUARTERLY:
        month = (periodNumber - 1) * 3; // Q1=0, Q2=3, Q3=6, Q4=9
        break;
      case FeePeriodType.HALF_YEARLY:
        month = periodNumber === 1 ? 0 : 6;
        break;
      case FeePeriodType.YEARLY:
        month = 3; // April (start of academic year typically)
        break;
      default:
        month = 0;
    }
    
    return new Date(Date.UTC(year, month, Math.min(dueDay, 28), 12));
  }

  private getPeriodStartMonth(periodType: FeePeriodType, periodNumber: number): number {
    switch (periodType) {
      case FeePeriodType.MONTHLY:
        return periodNumber;
      case FeePeriodType.QUARTERLY:
        return (periodNumber - 1) * 3 + 1;
      case FeePeriodType.HALF_YEARLY:
        return periodNumber === 1 ? 1 : 7;
      case FeePeriodType.YEARLY:
        return 1;
      default:
        return 1;
    }
  }
}
