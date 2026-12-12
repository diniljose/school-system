import { BadRequestException, Injectable } from '@nestjs/common';
import { Types } from 'mongoose';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { FeeStatus } from '../../common/enums/student-status.enum';
import { FeesService } from './fees.service';
import { statusFor } from './fee-adjustments.util';
import { CollectPaymentDto, StudentsWithDuesQueryDto } from './dto/fee-collection.dto';

const UNSETTLED = [FeeStatus.PENDING, FeeStatus.OVERDUE, FeeStatus.PARTIAL];
const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * The office counter: who owes money, and taking a payment that may cover
 * several bills at once (one receipt).
 */
@Injectable()
export class FeeCollectionService {
  constructor(private readonly tenantDb: TenantDatabaseService, private readonly fees: FeesService) {}

  async collect(schoolCode: string, dto: CollectPaymentDto, userId?: string) {
    const Fee = await this.tenantDb.getTenantModel<any>(schoolCode, 'Fee');
    const filter: any = { student: new Types.ObjectId(dto.studentId), status: { $in: UNSETTLED } };
    if (dto.feeIds?.length) filter._id = { $in: dto.feeIds.map(id => new Types.ObjectId(id)) };
    const bills = await Fee.find(filter).sort({ dueDate: 1, createdAt: 1 });
    const balance = (f: any) => round2(f.balanceAmount ?? (Number(f.netAmount) || 0) - (Number(f.paidAmount) || 0));
    const totalDue = round2(bills.reduce((t: number, f: any) => t + Math.max(0, balance(f)), 0));
    const amount = round2(dto.amount);
    if (!bills.length || totalDue <= 0) throw new BadRequestException('Nothing is due for this student');
    if (amount > totalDue + 0.001) throw new BadRequestException(`The amount is more than what is due (${totalDue})`);

    const receiptNumber = await this.fees.nextReceiptNumber(schoolCode);
    const date = dto.date ? new Date(dto.date) : new Date();
    const allocations: { feeId: string; periodLabel: string; amount: number; balanceAfter: number }[] = [];
    let left = amount;
    for (const fee of bills) {
      if (left <= 0) break;
      const pay = round2(Math.min(left, balance(fee)));
      if (pay <= 0) continue;
      fee.payments.push({
        amount: pay, date, method: dto.method, transactionId: dto.transactionId || '', receiptNumber,
        ...(userId && Types.ObjectId.isValid(userId) ? { receivedBy: new Types.ObjectId(userId) } : {}),
        remarks: dto.remarks || '',
      });
      fee.paidAmount = round2((Number(fee.paidAmount) || 0) + pay);
      fee.balanceAmount = round2(Math.max(0, (Number(fee.netAmount) || 0) - fee.paidAmount));
      fee.status = statusFor(fee);
      fee.markModified('payments');
      await fee.save();
      allocations.push({ feeId: String(fee._id), periodLabel: fee.periodLabel || '', amount: pay, balanceAfter: fee.balanceAmount });
      left = round2(left - pay);
    }
    return { receiptNumber, amount, method: dto.method, date, allocations, dueAfter: round2(totalDue - amount) };
  }

  /** Students who still owe money, most overdue first. */
  async studentsWithDues(schoolCode: string, q: StudentsWithDuesQueryDto) {
    const [Fee, Student, Klass] = await Promise.all([
      this.tenantDb.getTenantModel<any>(schoolCode, 'Fee'),
      this.tenantDb.getTenantModel<any>(schoolCode, 'Student'),
      this.tenantDb.getTenantModel<any>(schoolCode, 'Class'),
    ]);
    const now = new Date();
    const match: any = { status: { $in: UNSETTLED } };
    if (q.classId) match.class = new Types.ObjectId(q.classId);
    if (q.academicYear) match.academicYear = new Types.ObjectId(q.academicYear);
    const page = Math.max(1, Number(q.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(q.limit) || 20));

    const [res] = await Fee.aggregate([
      { $match: match },
      { $group: {
        _id: '$student',
        due: { $sum: '$balanceAmount' },
        overdue: { $sum: { $cond: [{ $lt: ['$dueDate', now] }, '$balanceAmount', 0] } },
        bills: { $sum: 1 },
        oldestDue: { $min: '$dueDate' },
      } },
      { $match: { due: { $gt: 0 } } },
      { $facet: {
        totals: [{ $group: { _id: null, students: { $sum: 1 }, due: { $sum: '$due' }, overdue: { $sum: '$overdue' } } }],
        rows: [
          { $sort: { overdue: -1, due: -1 } },
          { $skip: (page - 1) * limit },
          { $limit: limit },
          { $lookup: { from: Student.collection.name, localField: '_id', foreignField: '_id', as: 's',
            pipeline: [{ $project: { firstName: 1, lastName: 1, admissionNumber: 1, currentClass: 1, currentSection: 1 } }] } },
          { $unwind: { path: '$s', preserveNullAndEmptyArrays: true } },
          { $lookup: { from: Klass.collection.name, localField: 's.currentClass', foreignField: '_id', as: 'c', pipeline: [{ $project: { name: 1 } }] } },
          { $project: {
            _id: 0, studentId: '$_id', due: { $round: ['$due', 2] }, overdue: { $round: ['$overdue', 2] }, bills: 1, oldestDue: 1,
            firstName: '$s.firstName', lastName: '$s.lastName', admissionNumber: '$s.admissionNumber',
            section: '$s.currentSection', className: { $arrayElemAt: ['$c.name', 0] },
          } },
        ],
      } },
    ]);
    const t = res?.totals?.[0] || { students: 0, due: 0, overdue: 0 };
    return { data: res?.rows || [], total: t.students, totalDue: round2(t.due), totalOverdue: round2(t.overdue), page, limit, totalPages: Math.ceil(t.students / limit) };
  }
}
