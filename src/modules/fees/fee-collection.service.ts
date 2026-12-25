import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { Types } from 'mongoose';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { FeeStatus } from '../../common/enums/student-status.enum';
import { FeesService } from './fees.service';
import { statusFor } from './fee-adjustments.util';
import { SchoolCacheInterceptor } from '../../common/interceptors/school-cache.interceptor';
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

  /** Payments for one student are taken one after another (in this server), never at the same time. */
  private static queues = new Map<string, Promise<unknown>>();
  private oneAtATime<T>(key: string, job: () => Promise<T>): Promise<T> {
    const q = FeeCollectionService.queues;
    const run = (q.get(key) || Promise.resolve()).catch(() => undefined).then(job);
    const tail = run.catch(() => undefined);
    q.set(key, tail);
    void tail.then(() => {
      if (q.get(key) === tail) q.delete(key);
    });
    return run;
  }

  collect(schoolCode: string, dto: CollectPaymentDto, userId?: string) {
    return this.oneAtATime(`${schoolCode}:${dto.studentId}`, () => this.collectNow(schoolCode, dto, userId));
  }

  private async collectNow(schoolCode: string, dto: CollectPaymentDto, userId?: string) {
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
      const payment = {
        amount: pay, date, method: dto.method, transactionId: dto.transactionId || '', receiptNumber,
        ...(userId && Types.ObjectId.isValid(userId) ? { receivedBy: new Types.ObjectId(userId) } : {}),
        remarks: dto.remarks || '',
      };
      const paidBefore = fee.paidAmount;
      fee.payments.push(payment);
      fee.paidAmount = round2((Number(fee.paidAmount) || 0) + pay);
      fee.balanceAmount = round2(Math.max(0, (Number(fee.netAmount) || 0) - fee.paidAmount));
      fee.status = statusFor(fee);
      // write only if the bill is unchanged since we read it (another server or device paying it now)
      const saved = await Fee.updateOne(
        { _id: fee._id, paidAmount: paidBefore == null ? { $in: [null, 0] } : paidBefore },
        { $push: { payments: payment }, $set: { paidAmount: fee.paidAmount, balanceAmount: fee.balanceAmount, status: fee.status } },
      );
      if (!saved.modifiedCount) {
        if (allocations.length) {
          throw new ConflictException(`Receipt ${receiptNumber} covered ${allocations.map(a => a.periodLabel).join(', ')}, but another payment changed the next bill at the same moment. Please check the student's bills.`);
        }
        throw new ConflictException('Someone else just took a payment for this student. Please refresh and check what is still due.');
      }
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

    // everyone who owes, most overdue first: worked out once and shared by every page for a few seconds
    const ledger: any[] = await SchoolCacheInterceptor.remember(schoolCode, `dues|${q.classId || ''}|${q.academicYear || ''}`, () =>
      Fee.aggregate([
        { $match: match },
        { $group: {
          _id: '$student',
          due: { $sum: '$balanceAmount' },
          overdue: { $sum: { $cond: [{ $lt: ['$dueDate', now] }, '$balanceAmount', 0] } },
          bills: { $sum: 1 },
          oldestDue: { $min: '$dueDate' },
        } },
        { $match: { due: { $gt: 0 } } },
        { $sort: { overdue: -1, due: -1, _id: 1 } },
      ]).allowDiskUse(true),
    );
    const totals = ledger.reduce((t, r) => ({ due: t.due + r.due, overdue: t.overdue + r.overdue }), { due: 0, overdue: 0 });
    const slice = ledger.slice((page - 1) * limit, page * limit);
    const studs: any[] = slice.length
      ? await Student.find({ _id: { $in: slice.map(r => r._id) } }).select('firstName lastName admissionNumber currentClass currentSection').lean()
      : [];
    const byId = new Map(studs.map(x => [String(x._id), x]));
    const klasses: any[] = await Klass.find({ _id: { $in: [...new Set(studs.map(x => String(x.currentClass)).filter(Boolean))] } }).select('name').lean();
    const className = new Map(klasses.map(k => [String(k._id), k.name]));
    const rows = slice.map(r => {
      const st: any = byId.get(String(r._id)) || {};
      return {
        studentId: r._id, due: round2(r.due), overdue: round2(r.overdue), bills: r.bills, oldestDue: r.oldestDue,
        firstName: st.firstName, lastName: st.lastName, admissionNumber: st.admissionNumber,
        section: st.currentSection, className: st.currentClass ? className.get(String(st.currentClass)) : undefined,
      };
    });
    return { data: rows, total: ledger.length, totalDue: round2(totals.due), totalOverdue: round2(totals.overdue), page, limit, totalPages: Math.ceil(ledger.length / limit) };
  }
}
