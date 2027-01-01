import { schoolDay, endOfSchoolDay, dayKey, todayIn } from '../../common/utils/school-day';
import { currentSchoolCode } from '../../database/tenant-context';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Student, StudentDocument } from '../../database/schemas/student.schema';
import { Teacher, TeacherDocument } from '../../database/schemas/teacher.schema';
import { Class, ClassDocument } from '../../database/schemas/class.schema';
import { Subject, SubjectDocument } from '../../database/schemas/subject.schema';
import { Attendance, AttendanceDocument } from '../../database/schemas/attendance.schema';
import { Fee, FeeDocument } from '../../database/schemas/fee.schema';
import { Enrollment, EnrollmentDocument, EnrollmentStatus } from '../../database/schemas/enrollment.schema';
import { SchoolEvent, EventDocument, EventStatus } from '../../database/schemas/event.schema';
import { Exam, ExamDocument } from '../../database/schemas/exam.schema';
import { User, UserDocument } from '../../database/schemas/user.schema';
import { Parent, ParentDocument } from '../../database/schemas/parent.schema';
import { Result, ResultDocument } from '../../database/schemas/result.schema';
import { AuditLog, AuditLogDocument, AuditAction } from '../../database/schemas/audit-log.schema';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { FeeStatus } from '../../common/enums/student-status.enum';

interface TenantContext {
  schoolCode?: string;
  isTenantUser?: boolean;
}

@Injectable()
export class DashboardService {
  private readonly logger = new Logger(DashboardService.name);
  
  constructor(
    @InjectModel(Student.name) private studentModel: Model<StudentDocument>,
    @InjectModel(Teacher.name) private teacherModel: Model<TeacherDocument>,
    @InjectModel(Class.name) private classModel: Model<ClassDocument>,
    @InjectModel(Subject.name) private subjectModel: Model<SubjectDocument>,
    @InjectModel(Attendance.name) private attendanceModel: Model<AttendanceDocument>,
    @InjectModel(Fee.name) private feeModel: Model<FeeDocument>,
    @InjectModel(Enrollment.name) private enrollmentModel: Model<EnrollmentDocument>,
    @InjectModel(SchoolEvent.name) private eventModel: Model<EventDocument>,
    @InjectModel(Exam.name) private examModel: Model<ExamDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(Parent.name) private parentModel: Model<ParentDocument>,
    @InjectModel(Result.name) private resultModel: Model<ResultDocument>,
    @InjectModel(AuditLog.name) private auditLogModel: Model<AuditLogDocument>,
    private tenantDatabaseService: TenantDatabaseService,
  ) {}

  /** the signed-in school's time zone (School lives in the main database) */
  private async schoolTimezone(context?: TenantContext): Promise<string | undefined> {
    try {
      const code = (context as any)?.schoolCode || currentSchoolCode();
      const School: any = (this.userModel as any).db?.models?.['School'];
      if (!code || !School) return undefined;
      const s: any = await School.findOne({ code: new RegExp(`^${String(code).replace(/[^\w-]/g, '')}$`, 'i') }).select('settings.timezone').lean();
      return s?.settings?.timezone;
    } catch { return undefined; }
  }

  private async getAuditLogModel(context?: TenantContext): Promise<Model<AuditLogDocument>> {
    if (context?.isTenantUser && context?.schoolCode) {
      return this.tenantDatabaseService.getTenantModel<AuditLogDocument>(
        context.schoolCode,
        'AuditLog',
      );
    }
    return this.auditLogModel;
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

  private async getTeacherModel(context?: TenantContext): Promise<Model<TeacherDocument>> {
    if (context?.isTenantUser && context?.schoolCode) {
      return this.tenantDatabaseService.getTenantModel<TeacherDocument>(
        context.schoolCode,
        'Teacher',
      );
    }
    return this.teacherModel;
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

  private async getSubjectModel(context?: TenantContext): Promise<Model<SubjectDocument>> {
    if (context?.isTenantUser && context?.schoolCode) {
      return this.tenantDatabaseService.getTenantModel<SubjectDocument>(
        context.schoolCode,
        'Subject',
      );
    }
    return this.subjectModel;
  }

  private async getAttendanceModel(context?: TenantContext): Promise<Model<AttendanceDocument>> {
    if (context?.isTenantUser && context?.schoolCode) {
      return this.tenantDatabaseService.getTenantModel<AttendanceDocument>(
        context.schoolCode,
        'Attendance',
      );
    }
    return this.attendanceModel;
  }

  private async getFeeModel(context?: TenantContext): Promise<Model<FeeDocument>> {
    if (context?.isTenantUser && context?.schoolCode) {
      return this.tenantDatabaseService.getTenantModel<FeeDocument>(
        context.schoolCode,
        'Fee',
      );
    }
    return this.feeModel;
  }

  private async getEnrollmentModel(context?: TenantContext): Promise<Model<EnrollmentDocument>> {
    if (context?.isTenantUser && context?.schoolCode) {
      return this.tenantDatabaseService.getTenantModel<EnrollmentDocument>(
        context.schoolCode,
        'Enrollment',
      );
    }
    return this.enrollmentModel;
  }

  private async getEventModel(context?: TenantContext): Promise<Model<EventDocument>> {
    if (context?.isTenantUser && context?.schoolCode) {
      return this.tenantDatabaseService.getTenantModel<EventDocument>(
        context.schoolCode,
        'SchoolEvent',
      );
    }
    return this.eventModel;
  }

  private async getExamModel(context?: TenantContext): Promise<Model<ExamDocument>> {
    if (context?.isTenantUser && context?.schoolCode) {
      return this.tenantDatabaseService.getTenantModel<ExamDocument>(
        context.schoolCode,
        'Exam',
      );
    }
    return this.examModel;
  }

  private async getResultModel(context?: TenantContext): Promise<Model<ResultDocument>> {
    if (context?.isTenantUser && context?.schoolCode) {
      return this.tenantDatabaseService.getTenantModel<ResultDocument>(
        context.schoolCode,
        'Result',
      );
    }
    return this.resultModel;
  }

  private async getParentModel(context?: TenantContext): Promise<Model<ParentDocument>> {
    if (context?.isTenantUser && context?.schoolCode) {
      return this.tenantDatabaseService.getTenantModel<ParentDocument>(
        context.schoolCode,
        'Parent',
      );
    }
    return this.parentModel;
  }

  async getDashboardStats(
    schoolId: string,
    context?: TenantContext,
    academicYearId?: string,
  ) {
    const studentModel = await this.getStudentModel(context);
    const teacherModel = await this.getTeacherModel(context);
    const classModel = await this.getClassModel(context);
    const subjectModel = await this.getSubjectModel(context);
    const attendanceModel = await this.getAttendanceModel(context);
    const feeModel = await this.getFeeModel(context);

    const baseFilter: any = {};
    if (!context?.isTenantUser) {
      baseFilter.school = new Types.ObjectId(schoolId);
    }

    // Get counts
    const [
      totalStudents,
      activeStudents,
      totalTeachers,
      activeTeachers,
      totalClasses,
      activeClasses,
      totalSubjects,
    ] = await Promise.all([
      studentModel.countDocuments(baseFilter),
      studentModel.countDocuments({ ...baseFilter, status: 'active' }),
      teacherModel.countDocuments(baseFilter),
      // a removed teacher with history is switched off (isActive false) but keeps status 'active'
      teacherModel.countDocuments({ ...baseFilter, status: 'active', isActive: { $ne: false } }),
      classModel.countDocuments(baseFilter),
      classModel.countDocuments({ ...baseFilter, isActive: true }),
      subjectModel.countDocuments(baseFilter),
    ]);

    // Get today's attendance stats (the school's day, stored as its date at 00:00 UTC)
    const today = todayIn(await this.schoolTimezone(context));
    const todayEnd = endOfSchoolDay(today);

    const todayAttendance = await attendanceModel.aggregate([
      {
        $match: {
          ...baseFilter,
          date: { $gte: today, $lte: todayEnd },
        },
      },
      {
        $group: {
          _id: null,
          present: {
            $sum: {
              $cond: [{ $eq: ['$status', 'present'] }, 1, 0],
            },
          },
          absent: {
            $sum: {
              $cond: [{ $eq: ['$status', 'absent'] }, 1, 0],
            },
          },
          late: {
            $sum: {
              $cond: [{ $eq: ['$status', 'late'] }, 1, 0],
            },
          },
        },
      },
    ]);

    const attendanceStats = todayAttendance[0] || {
      present: 0,
      absent: 0,
      late: 0,
    };

    // Calculate attendance percentage
    const totalAttendanceRecords =
      attendanceStats.present + attendanceStats.absent + attendanceStats.late;
    const attendancePercentage =
      totalAttendanceRecords > 0
        ? ((attendanceStats.present / totalAttendanceRecords) * 100).toFixed(2)
        : 0;

    // Get fee collection stats (this month)
    const monthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
    const monthEnd = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 1) - 1);

    // Fee money fields are netAmount / paidAmount / balanceAmount (there is no `amount`).
    // Revenue = money actually received (payments[] by date), so partial payments count.
    const NET = { $ifNull: ['$netAmount', { $ifNull: ['$totalAmount', 0] }] };
    const BAL = {
      $cond: [{ $eq: ['$status', 'waived'] }, 0,
        { $max: [0, { $ifNull: ['$balanceAmount', { $subtract: [NET, { $ifNull: ['$paidAmount', 0] }] }] }] }],
    };
    const PAY_EVENTS = {
      $cond: [
        { $gt: [{ $size: { $ifNull: ['$payments', []] } }, 0] },
        '$payments',
        { $cond: [{ $gt: [{ $ifNull: ['$paidAmount', 0] }, 0] },
          [{ amount: '$paidAmount', date: { $ifNull: ['$markedPaidAt', '$updatedAt'] } }], []] },
      ],
    };
    const lastMonthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1));

    const [feeAgg] = await feeModel.aggregate([
      { $match: baseFilter },
      // only the money fields: this reads every bill, so small rows keep it quick on big schools
      { $project: { netAmount: 1, totalAmount: 1, paidAmount: 1, balanceAmount: 1, status: 1, dueDate: 1, student: 1, markedPaidAt: 1, updatedAt: 1, 'payments.amount': 1, 'payments.date': 1 } },
      {
        $facet: {
          overall: [
            { $group: { _id: null, billed: { $sum: NET }, collected: { $sum: { $ifNull: ['$paidAmount', 0] } }, outstanding: { $sum: BAL } } },
          ],
          dueThisMonth: [
            { $match: { dueDate: { $gte: monthStart, $lte: monthEnd } } },
            { $group: { _id: null, billed: { $sum: NET }, outstanding: { $sum: BAL } } },
          ],
          overdue: [
            { $match: { dueDate: { $lt: today }, status: { $nin: ['paid', 'waived'] } } },
            { $group: { _id: null, amount: { $sum: BAL }, students: { $addToSet: '$student' } } },
          ],
          received: [
            { $project: { ev: PAY_EVENTS } },
            { $unwind: '$ev' },
            { $match: { 'ev.date': { $gte: lastMonthStart, $lte: monthEnd } } },
            { $group: { _id: { $cond: [{ $gte: ['$ev.date', monthStart] }, 'this', 'last'] }, amount: { $sum: { $ifNull: ['$ev.amount', 0] } } } },
          ],
        },
      },
    ]);
    const overall = feeAgg?.overall?.[0] || { billed: 0, collected: 0, outstanding: 0 };
    const dueThisMonth = feeAgg?.dueThisMonth?.[0] || { billed: 0, outstanding: 0 };
    const overdue = feeAgg?.overdue?.[0] || { amount: 0, students: [] };
    const receivedThis = feeAgg?.received?.find((r: any) => r._id === 'this')?.amount || 0;
    const receivedLast = feeAgg?.received?.find((r: any) => r._id === 'last')?.amount || 0;
    const feeCollectionStats = {
      totalFees: overall.billed,
      paidFees: overall.collected,
      pendingFees: overall.outstanding,
    };

    // Get enrollment stats
    const enrollmentModel = await this.getEnrollmentModel(context);
    const enrollmentFilter: any = { ...baseFilter, status: EnrollmentStatus.ACTIVE };
    const totalEnrollments = await enrollmentModel.countDocuments(enrollmentFilter);

    const enrollmentClassWise = await enrollmentModel.aggregate([
      { $match: enrollmentFilter },
      {
        $group: {
          _id: { class: '$class', section: '$section' },
          count: { $sum: 1 },
        },
      },
      {
        $lookup: {
          from: 'classes',
          localField: '_id.class',
          foreignField: '_id',
          as: 'classInfo',
        },
      },
      { $unwind: { path: '$classInfo', preserveNullAndEmptyArrays: true } },
      {
        $project: {
          _id: 0,
          className: '$classInfo.name',
          section: '$_id.section',
          count: 1,
        },
      },
      { $sort: { className: 1, section: 1 } },
    ]);

    // Get upcoming events
    const eventModel = await this.getEventModel(context);
    const now = new Date();
    const upcomingEventsFilter: any = {
      ...baseFilter,
      isActive: true,
      startDate: { $gte: now },
      status: { $in: [EventStatus.UPCOMING, EventStatus.ONGOING] },
    };

    const upcomingEvents = await eventModel
      .find(upcomingEventsFilter)
      .populate('targetClasses', 'name')
      .sort({ startDate: 1 })
      .limit(5);

    // Get today's events
    const todayEventsFilter: any = {
      ...baseFilter,
      isActive: true,
      $or: [
        { startDate: { $gte: today, $lt: todayEnd } },
        { startDate: { $lte: today }, endDate: { $gte: today } },
      ],
    };
    const todayEvents = await eventModel
      .find(todayEventsFilter)
      .sort({ startDate: 1 });

    return {
      success: true,
      data: {
        overview: {
          totalStudents,
          activeStudents,
          totalTeachers,
          activeTeachers,
          totalClasses,
          activeClasses,
          totalSubjects,
          totalEnrollments,
        },
        attendance: {
          today: {
            present: attendanceStats.present,
            absent: attendanceStats.absent,
            late: attendanceStats.late,
            total: totalAttendanceRecords,
            percentage: attendancePercentage,
          },
        },
        fees: {
          // Kept for older clients: now the real overall figures
          thisMonth: {
            total: feeCollectionStats.totalFees,
            collected: feeCollectionStats.paidFees,
            pending: feeCollectionStats.pendingFees,
            collectionPercentage:
              feeCollectionStats.totalFees > 0
                ? ((feeCollectionStats.paidFees / feeCollectionStats.totalFees) * 100).toFixed(2)
                : 0,
          },
          overall: {
            billed: overall.billed,
            collected: overall.collected,
            outstanding: overall.outstanding,
            overdue: overdue.amount,
            overdueStudents: (overdue.students || []).length,
          },
          month: {
            received: receivedThis,
            receivedLastMonth: receivedLast,
            change: receivedLast > 0 ? Number((((receivedThis - receivedLast) / receivedLast) * 100).toFixed(1)) : null,
            dueBilled: dueThisMonth.billed,
            dueOutstanding: dueThisMonth.outstanding,
          },
        },
        enrollments: {
          totalActive: totalEnrollments,
          classWise: enrollmentClassWise,
        },
        events: {
          upcoming: upcomingEvents,
          today: todayEvents,
          todayCount: todayEvents.length,
          upcomingCount: upcomingEvents.length,
        },
      },
    };
  }

  /**
   * Get recent activities for dashboard
   * Now uses real AuditLog collection for actual activity tracking
   */
  async getRecentActivities(
    schoolId: string,
    context?: TenantContext,
    limit: number = 10,
  ) {
    this.logger.debug(`getRecentActivities called: schoolId=${schoolId}, isTenantUser=${context?.isTenantUser}, schoolCode=${context?.schoolCode}`);
    
    const auditLogModel = await this.getAuditLogModel(context);
    
    // Debug: Check collection name
    this.logger.debug(`AuditLog model collection: ${auditLogModel.collection.name}`);

    const filter: any = {};
    if (!context?.isTenantUser && schoolId) {
      filter.school = new Types.ObjectId(schoolId);
    }

    this.logger.debug(`Query filter: ${JSON.stringify(filter)}`);

    // Get recent audit logs
    const logs = await auditLogModel
      .find(filter)
      .sort({ createdAt: -1 })
      .limit(limit)
      .populate('user', 'firstName lastName email role profileImage')
      .lean();

    this.logger.debug(`Found ${logs.length} audit logs`);
    if (logs.length > 0) {
      this.logger.debug(`First log: ${JSON.stringify(logs[0])}`);
    }

    // Transform to dashboard-friendly format
    const activities = logs.map((log: any) => ({
      id: log._id,
      type: this.getActivityType(log.action, log.resource),
      title: this.getActivityTitle(log.action, log.resource),
      description: log.description || this.generateActivityDescription(log),
      timestamp: log.createdAt,
      icon: this.getActivityIcon(log.action, log.resource),
      user: log.user ? {
        id: log.user._id,
        name: `${log.user.firstName || ''} ${log.user.lastName || ''}`.trim() || log.user.email,
        avatar: log.user.profileImage,
        role: log.user.role,
      } : null,
      resource: log.resource,
      action: log.action,
      resourceId: log.resourceId,
    }));

    return {
      success: true,
      data: activities,
    };
  }

  /**
   * Helper: Get activity type for UI categorization
   */
  private getActivityType(action: AuditAction, resource: string): string {
    if ([AuditAction.LOGIN, AuditAction.LOGOUT].includes(action)) return 'auth';
    if ([AuditAction.FEE_PAYMENT].includes(action)) return 'payment';
    if ([AuditAction.ATTENDANCE_MARK].includes(action)) return 'attendance';
    if ([AuditAction.RESULT_PUBLISH].includes(action)) return 'academic';
    return `${action}_${resource.toLowerCase()}`;
  }

  /**
   * Helper: Get activity title
   */
  private getActivityTitle(action: AuditAction, resource: string): string {
    const actionTitles: Record<AuditAction, string> = {
      [AuditAction.CREATE]: `New ${resource} Created`,
      [AuditAction.UPDATE]: `${resource} Updated`,
      [AuditAction.DELETE]: `${resource} Deleted`,
      [AuditAction.LOGIN]: 'User Logged In',
      [AuditAction.LOGOUT]: 'User Logged Out',
      [AuditAction.PASSWORD_CHANGE]: 'Password Changed',
      [AuditAction.PASSWORD_RESET]: 'Password Reset',
      [AuditAction.ROLE_CHANGE]: 'Role Changed',
      [AuditAction.PERMISSION_CHANGE]: 'Permissions Updated',
      [AuditAction.FEE_PAYMENT]: 'Fee Payment Received',
      [AuditAction.ATTENDANCE_MARK]: 'Attendance Marked',
      [AuditAction.RESULT_PUBLISH]: 'Results Published',
      [AuditAction.PROMOTION]: 'Student Promotion',
      [AuditAction.TRANSFER]: 'Student Transfer',
      [AuditAction.NOTIFICATION_SEND]: 'Notification Sent',
      [AuditAction.SETTINGS_CHANGE]: 'Settings Changed',
      [AuditAction.EXPORT]: 'Data Exported',
      [AuditAction.BULK_OPERATION]: 'Bulk Operation Performed',
    };
    
    return actionTitles[action] || `${action} on ${resource}`;
  }

  /**
   * Helper: Get icon for activity
   */
  private getActivityIcon(action: AuditAction, resource: string): string {
    const actionIcons: Record<AuditAction, string> = {
      [AuditAction.CREATE]: 'add_circle',
      [AuditAction.UPDATE]: 'edit',
      [AuditAction.DELETE]: 'delete',
      [AuditAction.LOGIN]: 'login',
      [AuditAction.LOGOUT]: 'logout',
      [AuditAction.PASSWORD_CHANGE]: 'lock',
      [AuditAction.PASSWORD_RESET]: 'lock_reset',
      [AuditAction.ROLE_CHANGE]: 'admin_panel_settings',
      [AuditAction.PERMISSION_CHANGE]: 'security',
      [AuditAction.FEE_PAYMENT]: 'payments',
      [AuditAction.ATTENDANCE_MARK]: 'fact_check',
      [AuditAction.RESULT_PUBLISH]: 'grade',
      [AuditAction.PROMOTION]: 'moving',
      [AuditAction.TRANSFER]: 'swap_horiz',
      [AuditAction.NOTIFICATION_SEND]: 'notifications',
      [AuditAction.SETTINGS_CHANGE]: 'settings',
      [AuditAction.EXPORT]: 'download',
      [AuditAction.BULK_OPERATION]: 'dynamic_feed',
    };

    const resourceIcons: Record<string, string> = {
      'Student': 'school',
      'Teacher': 'person',
      'Parent': 'family_restroom',
      'Fee': 'payments',
      'Attendance': 'fact_check',
      'Class': 'class',
      'Subject': 'menu_book',
      'Exam': 'quiz',
      'Result': 'grade',
      'Event': 'event',
      'Notification': 'notifications',
    };

    return actionIcons[action] || resourceIcons[resource] || 'history';
  }

  /**
   * Helper: Generate description from log data
   */
  private generateActivityDescription(log: any): string {
    const userName = log.user 
      ? `${log.user.firstName || ''} ${log.user.lastName || ''}`.trim() || log.user.email
      : 'Someone';

    const actionVerbs: Record<AuditAction, string> = {
      [AuditAction.CREATE]: 'created',
      [AuditAction.UPDATE]: 'updated',
      [AuditAction.DELETE]: 'deleted',
      [AuditAction.LOGIN]: 'logged in',
      [AuditAction.LOGOUT]: 'logged out',
      [AuditAction.PASSWORD_CHANGE]: 'changed password',
      [AuditAction.PASSWORD_RESET]: 'reset password',
      [AuditAction.ROLE_CHANGE]: 'changed role',
      [AuditAction.PERMISSION_CHANGE]: 'updated permissions',
      [AuditAction.FEE_PAYMENT]: 'received payment',
      [AuditAction.ATTENDANCE_MARK]: 'marked attendance',
      [AuditAction.RESULT_PUBLISH]: 'published results',
      [AuditAction.PROMOTION]: 'promoted student',
      [AuditAction.TRANSFER]: 'transferred student',
      [AuditAction.NOTIFICATION_SEND]: 'sent notification',
      [AuditAction.SETTINGS_CHANGE]: 'changed settings',
      [AuditAction.EXPORT]: 'exported data',
      [AuditAction.BULK_OPERATION]: 'performed bulk operation',
    };

    const verb = actionVerbs[log.action as AuditAction] || log.action;
    return `${userName} ${verb} ${log.resource.toLowerCase()}`;
  }

  /**
   * % of school days marked present or late since a date. Attendance is saved per class and day,
   * with one line per student, so a student's own line is picked out of each register.
   * The daily register counts; a subject period is used only on a day without one.
   */
  private async attendanceRate(attendanceModel: any, studentId: string, since: Date): Promise<number | null> {
    if (!Types.ObjectId.isValid(studentId)) return null;
    const sid = new Types.ObjectId(studentId);
    const rows: any[] = await attendanceModel.find({ 'records.student': sid, date: { $gte: since } }).select('date subject records').lean();
    const byDay = new Map<string, { status: string; subject: boolean }>();
    for (const r of rows) {
      const mine = (r.records || []).find((x: any) => String(x.student) === studentId);
      if (!mine?.status) continue;
      const k = dayKey(schoolDay(r.date) || new Date(r.date));
      const cur = byDay.get(k);
      if (!cur || (cur.subject && !r.subject)) byDay.set(k, { status: mine.status, subject: !!r.subject });
    }
    if (!byDay.size) return null;
    const ok = [...byDay.values()].filter(v => v.status === 'present' || v.status === 'late').length;
    return Math.round((ok / byDay.size) * 100);
  }

  /**
   * Get student dashboard data
   * Returns attendance rate, current grade, upcoming exams count, fee status, and pending fee amount
   */
  async getStudentDashboard(
    schoolId: string,
    profileId: string,
    profileModel: string,
    context?: TenantContext,
  ) {
    // Only process if user is a student
    if (profileModel !== 'Student' || !profileId) {
      return {
        success: true,
        data: {
          attendanceRate: null,
          currentGrade: null,
          upcomingExams: 0,
          feeStatus: 'N/A',
          pendingFeeAmount: 0,
        },
      };
    }

    const studentModel = await this.getStudentModel(context);
    const attendanceModel = await this.getAttendanceModel(context);
    const feeModel = await this.getFeeModel(context);
    const examModel = await this.getExamModel(context);
    const resultModel = await this.getResultModel(context);
    const enrollmentModel = await this.getEnrollmentModel(context);

    const studentId = new Types.ObjectId(profileId);

    // Get student details with current class
    const student = await studentModel.findById(studentId).populate('currentClass');
    if (!student) {
      return { success: false, message: 'Student not found' };
    }

    // Get current enrollment
    const enrollment = await enrollmentModel.findOne({
      student: studentId,
      status: EnrollmentStatus.ACTIVE,
      isActive: true,
    }).populate('class');

    const classId = enrollment?.class?._id || student.currentClass;
    const section = enrollment?.section || (student as any).currentSection;

    // Calculate attendance rate (last 30 days)
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    
    const attendanceRate: number | null = await this.attendanceRate(attendanceModel, String(studentId), thirtyDaysAgo);

    // Get current grade from latest result
    let currentGrade: string | null = null;
    const latestResult = await resultModel
      .findOne({ student: studentId, isPublished: true })
      .sort({ createdAt: -1 })
      .select('grade percentage');
    
    if (latestResult) {
      const pct = (latestResult as any).percentage;
      currentGrade = (latestResult as any).grade || (pct != null ? `${Math.round(pct)}%` : null);
    }

    // Count upcoming exams for student's class
    const now = new Date();
    const upcomingExamsFilter: any = {
      startDate: { $gte: now },
      status: { $in: ['scheduled', 'upcoming'] },
      isActive: true,
    };
    
    if (classId) {
      upcomingExamsFilter.$or = [
        { classes: classId },
        { 'schedule.class': classId },
      ];
    }

    const upcomingExams = await examModel.countDocuments(upcomingExamsFilter);

    // Get fee status and pending amount
    const fees = await feeModel.find({
      student: studentId,
      status: { $in: [FeeStatus.PENDING, FeeStatus.PARTIAL, FeeStatus.OVERDUE] },
    });

    let feeStatus = 'Paid';
    let pendingFeeAmount = 0;

    if (fees.length > 0) {
      const hasOverdue = fees.some((f: any) => f.status === FeeStatus.OVERDUE);
      pendingFeeAmount = fees.reduce((sum: number, f: any) => sum + (f.dueAmount || f.balanceAmount || 0), 0);
      
      if (hasOverdue) {
        feeStatus = 'Overdue';
      } else {
        feeStatus = 'Pending';
      }
    }

    return {
      success: true,
      data: {
        attendanceRate,
        currentGrade,
        upcomingExams,
        feeStatus,
        pendingFeeAmount,
        studentId: profileId,
        className: (enrollment?.class as any)?.name || null,
        section,
      },
    };
  }

  /**
   * Get teacher dashboard data
   */
  async getTeacherDashboard(
    schoolId: string,
    profileId: string,
    profileModel: string,
    context?: TenantContext,
  ) {
    if (profileModel !== 'Teacher' || !profileId) {
      return {
        success: true,
        data: {
          classCount: 0,
          totalStudents: 0,
          subjectCount: 0,
          todayAttendance: null,
          presentToday: 0,
          pendingEvaluations: 0,
          pendingApprovals: 0,
        },
      };
    }

    const teacherModel = await this.getTeacherModel(context);
    const classModel = await this.getClassModel(context);
    const studentModel = await this.getStudentModel(context);
    const attendanceModel = await this.getAttendanceModel(context);

    const teacherId = new Types.ObjectId(profileId);

    // Get teacher with assigned classes
    const teacher = await teacherModel.findById(teacherId);
    if (!teacher) {
      return { success: false, message: 'Teacher not found' };
    }

    // Count classes where teacher is assigned
    const assignedClasses = await classModel.find({
      $or: [
        { classTeacher: teacherId },
        { 'sections.classTeacher': teacherId },
        { teachers: teacherId },
      ],
    });

    const classCount = assignedClasses.length;
    const classIds = assignedClasses.map(c => c._id);

    // Count students in teacher's classes
    let totalStudents = 0;
    if (classIds.length > 0) {
      totalStudents = await studentModel.countDocuments({
        currentClass: { $in: classIds },
        status: 'active',
      });
    }

    // Get subject count (assuming teacher has subjects field)
    const subjectCount = (teacher as any).subjects?.length || 0;

    // Get today's attendance for teacher's classes
    const today = todayIn(await this.schoolTimezone(context));
    const todayEnd = endOfSchoolDay(today);

    let todayAttendance: number | null = null;
    let presentToday = 0;

    if (classIds.length > 0) {
      const todayAttendanceRecords = await attendanceModel.find({
        class: { $in: classIds },
        date: { $gte: today, $lte: todayEnd },
      });

      if (todayAttendanceRecords.length > 0) {
        presentToday = todayAttendanceRecords.filter(
          (a: any) => a.status === 'present' || a.status === 'late'
        ).length;
        todayAttendance = Math.round((presentToday / todayAttendanceRecords.length) * 100);
      }
    }

    // Count pending student approvals (for class teachers)
    const pendingApprovals = await studentModel.countDocuments({
      currentClass: { $in: classIds },
      status: 'pending',
    });

    return {
      success: true,
      data: {
        classCount,
        totalStudents,
        subjectCount,
        todayAttendance,
        presentToday,
        pendingEvaluations: 0, // Would need result module integration
        pendingApprovals,
        schedule: [], // Would need timetable integration
      },
    };
  }

  /**
   * Get parent dashboard data
   */
  async getParentDashboard(
    schoolId: string,
    profileId: string,
    profileModel: string,
    context?: TenantContext,
  ) {
    if (profileModel !== 'Parent' || !profileId) {
      return {
        success: true,
        data: {
          children: [],
          totalDue: 0,
          totalPaid: 0,
          pending: 0,
        },
      };
    }

    const parentModel = await this.getParentModel(context);
    const studentModel = await this.getStudentModel(context);
    const feeModel = await this.getFeeModel(context);
    const attendanceModel = await this.getAttendanceModel(context);
    const resultModel = await this.getResultModel(context);

    const parentId = new Types.ObjectId(profileId);

    // Get parent with children
    const parent = await parentModel.findById(parentId).populate('children');
    if (!parent) {
      return { success: false, message: 'Parent not found' };
    }

    const childrenIds = (parent as any).children?.map((c: any) => c._id || c) || [];

    // Get children details with their stats
    const children = await Promise.all(
      childrenIds.map(async (childId: Types.ObjectId) => {
        const student = await studentModel
          .findById(childId)
          .populate('currentClass')
          .select('firstName lastName currentClass currentSection');

        if (!student) return null;

        // Get attendance rate
        const thirtyDaysAgo = new Date();
        thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
        
        const rate = await this.attendanceRate(attendanceModel, String(childId), thirtyDaysAgo);
        const attendance = rate ?? 0;

        // Get latest grade
        const latestResult = await resultModel
          .findOne({ student: childId, isPublished: true })
          .sort({ createdAt: -1 })
          .select('grade percentage rank');

        return {
          id: (student as any)._id.toString(),
          _id: (student as any)._id.toString(), // the website links use _id
          name: `${student.firstName} ${student.lastName}`.trim(),
          firstName: student.firstName,
          lastName: student.lastName || '',
          class: (student.currentClass as any)?.name || 'N/A',
          section: (student as any).currentSection || '',
          attendance,
          // false = no register has been taken for this child in the last 30 days (so 0% would be misleading)
          attendanceTaken: rate !== null,
          grade: (latestResult as any)?.grade || '-',
          rank: (latestResult as any)?.rank || '-',
        };
      })
    );

    // Fee totals, counted the same way as the school dashboard and the Fees screen:
    // a waived bill owes nothing; the balance never goes below zero.
    let totalDue = 0; // everything billed
    let totalPaid = 0;
    let pending = 0; // still owed
    const owedByChild = new Map<string, { owed: number; bills: number }>();

    if (childrenIds.length > 0) {
      const allFees = await feeModel
        .find({ student: { $in: childrenIds }, isDeleted: { $ne: true } })
        .select('student netAmount totalAmount paidAmount balanceAmount status')
        .lean();

      allFees.forEach((fee: any) => {
        const net = fee.netAmount ?? fee.totalAmount ?? 0;
        const paid = fee.paidAmount || 0;
        const owed = fee.status === 'waived' ? 0 : Math.max(0, fee.balanceAmount ?? net - paid);
        totalDue += net;
        totalPaid += paid;
        pending += owed;
        const k = String(fee.student);
        const cur = owedByChild.get(k) || { owed: 0, bills: 0 };
        owedByChild.set(k, { owed: cur.owed + owed, bills: cur.bills + 1 });
      });
    }

    const list = children.filter(Boolean).map((c: any) => {
      const f = owedByChild.get(c.id) || { owed: 0, bills: 0 };
      // the website's parent home reads pendingFees / feeStatus for each child
      return { ...c, pendingFees: f.owed, feeStatus: f.bills === 0 ? 'No fees' : f.owed > 0 ? 'Pending' : 'Paid' };
    });

    return {
      success: true,
      data: {
        children: list,
        totalDue,
        totalPaid,
        pending,
      },
    };
  }
}