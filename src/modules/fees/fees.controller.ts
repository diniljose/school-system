import { NotFoundException } from '@nestjs/common';
import { BillChangeDto } from './dto/fee-adjustment.dto';
import { FeeActivityService } from './fee-activity.service';
import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Query,
  Delete,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiParam,
} from '@nestjs/swagger';
import { FeesService } from './fees.service';
import { CreateFeeDto } from './dto/create-fee.dto';
import { UpdateFeeDto } from './dto/update-fee.dto';
import { RecordPaymentDto } from './dto/record-payment.dto';
import { ApplyDiscountDto } from './dto/apply-discount.dto';
import { ApplyFineDto } from './dto/apply-fine.dto';
import { GenerateFeesDto } from './dto/generate-fees.dto';
import { QueryFeeDto } from './dto/query-fee.dto';
import { CreateFeeStructureDto, UpdateFeeStructureDto } from './dto/fee-structure.dto';
import { GenerateFeesFromStructureDto, BulkMarkPaidDto, MarkFeeAsPaidDto, CreateIndividualFeeDto, QueryFeeStructureDto } from './dto/fee-operations.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { UserRole } from '../../common/enums/roles.enum';

@ApiTags('Fees')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('fees')
export class FeesController {
  constructor(private readonly feesService: FeesService, private readonly activity: FeeActivityService) {}

  private static sid(fee: any) { return fee?.student?._id || fee?.student; }
  private async logChange(user: any, fee: any, type: string, title: string) {
    const c = (fee?.changeLog || [])[fee?.changeLog?.length - 1];
    return this.activity.record(user?.schoolCode, user, {
      type, title, detail: `${fee?.periodLabel || ''}${c?.reason ? ' · ' + c.reason : ''}`,
      studentId: FeesController.sid(fee), feeIds: [fee?._id], amount: c?.amount,
      undo: c?.id ? { kind: 'bill_change', feeId: String(fee._id), changeId: c.id } : null,
    });
  }
  private async logPaid(user: any, fee: any, title = 'Payment received') {
    const p = (fee?.payments || [])[fee?.payments?.length - 1];
    return this.activity.record(user?.schoolCode, user, {
      type: 'payment', title, detail: `${p?.method || ''} · Receipt ${p?.receiptNumber || ''} · ${fee?.periodLabel || ''}`,
      studentId: FeesController.sid(fee), feeIds: [fee?._id], amount: p?.amount,
      undo: p?.receiptNumber ? { kind: 'payment', receipts: [{ feeId: String(fee._id), receiptNumber: p.receiptNumber }] } : null,
    });
  }


  @Post()
  @RequirePermissions('fee:create')
  @ApiOperation({ summary: 'Create a new fee' })
  @ApiResponse({ status: 201, description: 'Fee created successfully' })
  @ApiResponse({ status: 400, description: 'Bad request' })
  @ApiResponse({
    status: 409,
    description: 'Fee already exists for this month',
  })
  async create(
    @Body() createFeeDto: CreateFeeDto,
    @CurrentUser('school') schoolId: string,
  ) {
    return this.feesService.create(createFeeDto, schoolId);
  }

  @Post('generate')
  @RequirePermissions('fee:create')
  @ApiOperation({ summary: 'Generate monthly fees for a class' })
  @ApiResponse({
    status: 201,
    description: 'Fees generated successfully for all students in the class',
  })
  @ApiResponse({ status: 400, description: 'Bad request' })
  @ApiResponse({ status: 404, description: 'Class not found' })
  async generateFees(
    @Body() generateFeesDto: GenerateFeesDto,
    @CurrentUser('school') schoolId: string,
  ) {
    return this.feesService.generateMonthlyFees(generateFeesDto, schoolId);
  }

  @Get('my-fees')
  @ApiOperation({ summary: 'Get current user fees (for students)' })
  @ApiQuery({ name: 'status', required: false, enum: ['pending', 'partial', 'paid', 'overdue', 'waived'] })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiResponse({ status: 200, description: 'Fees retrieved successfully' })
  async getMyFees(
    @CurrentUser('profile') profileId: string,
    @CurrentUser('profileModel') profileModel: string,
    @CurrentUser('schoolCode') schoolCode: string,
    @Query('status') status?: string,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
  ) {
    return this.feesService.getMyFees(profileId, profileModel, schoolCode, { status, page, limit });
  }

  @Get()
  @RequirePermissions('fee:view')
  @ApiOperation({ summary: 'Get all fees with filters and pagination' })
  @ApiQuery({ name: 'studentId', required: false, type: String })
  @ApiQuery({ name: 'academicYearId', required: false, type: String })
  @ApiQuery({ name: 'classId', required: false, type: String })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['pending', 'partial', 'paid', 'overdue', 'waived'],
  })
  @ApiQuery({ name: 'month', required: false, type: Number })
  @ApiQuery({ name: 'year', required: false, type: Number })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({
    name: 'schoolCode',
    required: false,
    description: 'Required for platform admins to select a school tenant',
  })
  @ApiResponse({ status: 200, description: 'Fees retrieved successfully' })
  async findAll(
    @CurrentUser('role') role: UserRole,
    @CurrentUser('schoolCode') userSchoolCode: string | null,
    @Query() query: QueryFeeDto,
  ) {
    const schoolCode =
      role === UserRole.PLATFORM_ADMIN ? query.schoolCode : userSchoolCode;

    if (!schoolCode) {
      throw new BadRequestException(
        'A school context is required to retrieve fees. Platform admins must provide schoolCode.',
      );
    }

    return this.feesService.findAll(schoolCode, query);
  }

  @Get('pending')
  @RequirePermissions('fee:view')
  @ApiOperation({ summary: 'Get all pending fees' })
  @ApiQuery({ name: 'classId', required: false, type: String })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiResponse({
    status: 200,
    description: 'Pending fees retrieved successfully',
  })
  async getPendingFees(
    @CurrentUser('school') schoolId: string,
    @Query() query: QueryFeeDto,
  ) {
    return this.feesService.getPendingFees(schoolId, query);
  }

  @Get('overdue')
  @RequirePermissions('fee:view')
  @ApiOperation({ summary: 'Get all overdue fees' })
  @ApiResponse({
    status: 200,
    description: 'Overdue fees retrieved successfully',
  })
  async getOverdueFees(@CurrentUser('school') schoolId: string) {
    return this.feesService.getOverdueFees(schoolId);
  }

  @Get('defaulters')
  @RequirePermissions('fee:view')
  @ApiOperation({ summary: 'Get list of defaulters with pending payments' })
  @ApiQuery({ name: 'classId', required: false, type: String })
  @ApiResponse({
    status: 200,
    description: 'Defaulters list retrieved successfully',
  })
  async getDefaulters(
    @CurrentUser('school') schoolId: string,
    @Query('classId') classId?: string,
  ) {
    return this.feesService.getDefaulters(schoolId, classId);
  }

  @Get('statistics')
  @RequirePermissions('fee:view')
  @ApiOperation({ summary: 'Get fee statistics for school' })
  @ApiQuery({ name: 'month', required: false, type: Number })
  @ApiQuery({ name: 'year', required: false, type: Number })
  @ApiResponse({
    status: 200,
    description: 'Statistics retrieved successfully',
  })
  async getStatistics(
    @CurrentUser('school') schoolId: string,
    @Query('month') month?: number,
    @Query('year') year?: number,
  ) {
    return this.feesService.getFeeStatistics(schoolId, month, year);
  }

  @Get('collection-report')
  @RequirePermissions('fee:view')
  @ApiOperation({ summary: 'Get collection report for a date range' })
  @ApiQuery({ name: 'startDate', required: true, type: String })
  @ApiQuery({ name: 'endDate', required: true, type: String })
  @ApiResponse({
    status: 200,
    description: 'Collection report retrieved successfully',
  })
  @ApiResponse({ status: 400, description: 'Invalid date range' })
  async getCollectionReport(
    @CurrentUser('school') schoolId: string,
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
  ) {
    return this.feesService.getCollectionReport(
      schoolId,
      new Date(startDate),
      new Date(endDate),
    );
  }

  @Get('student/:studentId')
  @RequirePermissions('fee:view')
  @ApiOperation({ summary: 'Get all fees for a student in an academic year' })
  @ApiParam({ name: 'studentId', description: 'Student ID' })
  @ApiQuery({ name: 'academicYearId', required: true, type: String })
  @ApiResponse({
    status: 200,
    description: 'Student fees retrieved successfully',
  })
  @ApiResponse({ status: 404, description: 'Student not found' })
  async findByStudent(
    @Param('studentId') studentId: string,
    @Query('academicYearId') academicYearId: string,
  ) {
    return this.feesService.findByStudent(studentId, academicYearId);
  }

  @Get('student/:studentId/statement')
  @RequirePermissions('fee:view')
  @ApiOperation({ summary: 'Get complete fee statement for a student' })
  @ApiParam({ name: 'studentId', description: 'Student ID' })
  @ApiQuery({ name: 'academicYearId', required: true, type: String })
  @ApiResponse({
    status: 200,
    description: 'Fee statement retrieved successfully',
  })
  @ApiResponse({ status: 404, description: 'Student not found' })
  async getStudentStatement(
    @Param('studentId') studentId: string,
    @Query('academicYearId') academicYearId: string,
  ) {
    return this.feesService.getStudentFeeStatement(studentId, academicYearId);
  }

  @Get('student/:studentId/payment-history')
  @RequirePermissions('fee:view')
  @ApiOperation({ summary: 'Get payment history for a student' })
  @ApiParam({ name: 'studentId', description: 'Student ID' })
  @ApiResponse({
    status: 200,
    description: 'Payment history retrieved successfully',
  })
  async getPaymentHistory(@Param('studentId') studentId: string) {
    return this.feesService.getPaymentHistory(studentId);
  }

  // =====================================================
  // FEE STRUCTURE ENDPOINTS
  // These must come BEFORE :id routes to avoid route conflicts
  // =====================================================

  @Post('structures')
  @RequirePermissions('fee:create')
  @ApiOperation({ summary: 'Create a new fee structure for a class/section' })
  @ApiResponse({ status: 201, description: 'Fee structure created' })
  async createFeeStructure(
    @Body() dto: CreateFeeStructureDto,
    @CurrentUser('schoolCode') schoolCode: string,
    @CurrentUser('sub') userId: string,
  ) {
    return this.feesService.createFeeStructure(dto, schoolCode, userId);
  }

  @Get('structures')
  @RequirePermissions('fee:view')
  @ApiOperation({ summary: 'Get all fee structures' })
  @ApiQuery({ name: 'academicYear', required: false })
  @ApiQuery({ name: 'classId', required: false })
  @ApiQuery({ name: 'section', required: false })
  async getFeeStructures(
    @CurrentUser('schoolCode') schoolCode: string,
    @Query() query: QueryFeeStructureDto,
  ) {
    return this.feesService.getFeeStructures(schoolCode, query);
  }

  @Get('structures/:id/preview')
  @RequirePermissions('fee:view')
  @ApiOperation({ summary: 'Preview student-specific amounts for a fee structure' })
  async previewFeeStructure(
    @Param('id') id: string,
    @CurrentUser('schoolCode') schoolCode: string,
  ) {
    return this.feesService.previewFeeStructure(id, schoolCode);
  }

  @Get('structures/:id')
  @RequirePermissions('fee:view')
  @ApiOperation({ summary: 'Get fee structure by ID' })
  async getFeeStructureById(
    @Param('id') id: string,
    @CurrentUser('schoolCode') schoolCode: string,
  ) {
    return this.feesService.getFeeStructureById(id, schoolCode);
  }

  @Patch('structures/:id')
  @RequirePermissions('fee:update')
  @ApiOperation({ summary: 'Update fee structure' })
  async updateFeeStructure(
    @Param('id') id: string,
    @Body() dto: UpdateFeeStructureDto,
    @CurrentUser() user: any,
  ) {
    const schoolCode = user?.schoolCode;
    const before: any = await this.feesService.getFeeStructureById(id, schoolCode);
    const r: any = await this.feesService.updateFeeStructure(id, dto, schoolCode);
    const onlyActive = Object.keys(dto || {}).every(k => k === 'isActive');
    const keep = ['name', 'billingCycle', 'splitOption', 'dueDays', 'lateFeePenalty', 'lateFeeType', 'lateFeeRepeat', 'lateFeeMax', 'gracePeriodDays', 'components', 'description', 'isActive'];
    const snap: any = {};
    for (const k of (onlyActive ? ['isActive'] : keep)) {
      const v = before?.[k];
      if (v !== undefined) snap[k] = k === 'components' ? JSON.parse(JSON.stringify(v)).map(({ _id, ...c }: any) => c) : v;
    }
    const cls = before?.class?.name || '';
    const changed = (r.billsUpdated || 0) + (r.billsRemoved || 0);
    const act = await this.activity.record(schoolCode, user, {
      type: onlyActive ? 'plan_active' : 'plan_update',
      title: onlyActive ? `${dto.isActive ? 'Resumed' : 'Paused'} fee plan: ${r.name}` : `Changed fee plan: ${r.name}`,
      detail: changed ? `${changed} unpaid bill(s) updated` : undefined,
      studentLabel: cls || 'Fee plan',
      undo: { kind: 'plan_update', id, before: snap },
    });
    return { ...r, activityId: act?._id };
  }

  @Delete('structures/:id')
  @RequirePermissions('fee:delete')
  @ApiOperation({ summary: 'Delete fee structure' })
  async deleteFeeStructure(
    @Param('id') id: string,
    @CurrentUser('schoolCode') schoolCode: string,
  ) {
    return this.feesService.deleteFeeStructure(id, schoolCode);
  }

  @Post('generate-from-structure')
  @RequirePermissions('fee:create')
  @ApiOperation({ summary: 'Generate fees for all students from a fee structure' })
  async generateFeesFromStructure(
    @Body() dto: GenerateFeesFromStructureDto,
    @CurrentUser('schoolCode') schoolCode: string,
    @CurrentUser('sub') userId: string,
  ) {
    return this.feesService.generateFeesFromStructure(dto, schoolCode, userId);
  }

  @Post('individual')
  @RequirePermissions('fee:create')
  @ApiOperation({ summary: 'Create individual fee for a specific student' })
  async createIndividualFee(
    @Body() dto: CreateIndividualFeeDto,
    @CurrentUser('schoolCode') schoolCode: string,
    @CurrentUser('sub') userId: string,
  ) {
    return this.feesService.createIndividualFee(dto, schoolCode, userId);
  }

  @Post('bulk-mark-paid')
  @RequirePermissions('fee:update')
  @ApiOperation({ summary: 'Bulk mark multiple fees as paid' })
  async bulkMarkPaid(@Body() dto: BulkMarkPaidDto, @CurrentUser() user: any) {
    const r: any = await this.feesService.bulkMarkPaid(dto, user?.schoolCode, user?.sub);
    if (r.receipts?.length) {
      const one = r.receipts.length === 1;
      let studentId: any;
      if (one) { try { studentId = FeesController.sid(await this.feesService.findById(r.receipts[0].feeId, user?.school, user?.schoolCode)); } catch { /* label only */ } }
      const act = await this.activity.record(user?.schoolCode, user, {
        type: 'payment', title: one ? 'Marked as paid' : `Marked ${r.receipts.length} bills as paid`,
        detail: `${dto.paymentMethod || 'cash'}`, studentId, studentLabel: one ? undefined : `${r.receipts.length} bills`,
        feeIds: r.receipts.map((x: any) => x.feeId), amount: r.receipts.reduce((t: number, x: any) => t + (x.amount || 0), 0),
        undo: { kind: 'payment', receipts: r.receipts.map((x: any) => ({ feeId: x.feeId, receiptNumber: x.receiptNumber })) },
      });
      return { ...r, activityId: act?._id };
    }
    return r;
  }

  @Get('class-fees')
  @RequirePermissions('fee:view')
  @ApiOperation({ summary: 'Get fees for a class/section with summary' })
  @ApiQuery({ name: 'academicYear', required: false })
  @ApiQuery({ name: 'classId', required: false })
  @ApiQuery({ name: 'section', required: false })
  @ApiQuery({ name: 'periodType', required: false })
  @ApiQuery({ name: 'periodNumber', required: false })
  @ApiQuery({ name: 'year', required: false })
  @ApiQuery({ name: 'status', required: false })
  async getClassFees(
    @CurrentUser('schoolCode') schoolCode: string,
    @Query() query: any,
  ) {
    return this.feesService.getClassFees(schoolCode, query);
  }

  // =====================================================
  // PARAMETERIZED :id ROUTES (must come after specific routes)
  // =====================================================

  @Get(':id')
  @RequirePermissions('fee:view')
  @ApiOperation({ summary: 'Get a fee by ID' })
  @ApiParam({ name: 'id', description: 'Fee ID' })
  @ApiResponse({ status: 200, description: 'Fee retrieved successfully' })
  @ApiResponse({ status: 404, description: 'Fee not found' })
  async findOne(
    @Param('id') id: string,
    @CurrentUser() user: any,
  ) {
    return this.feesService.findById(id, user?.school, user?.schoolCode);
  }

  @Get(':id/receipt')
  @RequirePermissions('fee:view')
  @ApiOperation({ summary: 'Generate receipt for a fee payment' })
  @ApiParam({ name: 'id', description: 'Fee ID' })
  @ApiQuery({ name: 'receiptNumber', required: true, type: String })
  @ApiResponse({ status: 200, description: 'Receipt generated successfully' })
  @ApiResponse({ status: 404, description: 'Fee or payment not found' })
  async generateReceipt(
    @Param('id') id: string,
    @Query('receiptNumber') receiptNumber: string,
    @CurrentUser() user: any,
  ) {
    const fee: any = await this.feesService.findById(id, user?.school, user?.schoolCode);
    const payment = fee.payments.find((p: any) => p.receiptNumber === receiptNumber);

    if (!payment) {
      throw new NotFoundException('Payment not found');
    }

    return {
      fee,
      payment,
      receiptNumber,
    };
  }

  @Patch(':id')
  @RequirePermissions('fee:update')
  @ApiOperation({ summary: 'Update a fee' })
  @ApiParam({ name: 'id', description: 'Fee ID' })
  @ApiResponse({ status: 200, description: 'Fee updated successfully' })
  @ApiResponse({ status: 404, description: 'Fee not found' })
  @ApiResponse({
    status: 400,
    description: 'Cannot update fee with existing payments',
  })
  async update(
    @Param('id') id: string,
    @Body() updateFeeDto: UpdateFeeDto,
    @CurrentUser('school') schoolId: string,
  ) {
    return this.feesService.update(id, updateFeeDto, schoolId);
  }

  @Post(':id/payment')
  @RequirePermissions('fee:update')
  @ApiOperation({ summary: 'Record a payment for a fee' })
  @ApiParam({ name: 'id', description: 'Fee ID' })
  @ApiResponse({
    status: 200,
    description: 'Payment recorded successfully with receipt number',
  })
  @ApiResponse({ status: 404, description: 'Fee not found' })
  @ApiResponse({ status: 400, description: 'Payment amount exceeds balance' })
  async recordPayment(
    @Param('id') id: string,
    @Body() paymentDto: RecordPaymentDto,
    @CurrentUser() user: any,
  ) {
    const r: any = await this.feesService.recordPayment(id, paymentDto, user?.sub, user?.schoolCode);
    const act = await this.logPaid(user, r.fee);
    return { ...r, activityId: act?._id };
  }

  @Post(':id/discount')
  @RequirePermissions('fee:update')
  @ApiOperation({ summary: 'Apply discount to a fee' })
  @ApiParam({ name: 'id', description: 'Fee ID' })
  @ApiResponse({ status: 200, description: 'Discount applied successfully' })
  @ApiResponse({ status: 404, description: 'Fee not found' })
  @ApiResponse({
    status: 400,
    description: 'Cannot apply discount to fully paid fee',
  })
  async applyDiscount(
    @Param('id') id: string,
    @Body() discountDto: BillChangeDto,
    @CurrentUser() user: any,
  ) {
    const fee: any = await this.feesService.applyDiscount(id, discountDto, user?.schoolCode, user?.sub);
    const act = await this.logChange(user, fee, 'discount', 'Discount on bill');
    return { ...(fee?.toObject ? fee.toObject() : fee), activityId: act?._id };
  }

  @Post(':id/fine')
  @RequirePermissions('fee:update')
  @ApiOperation({ summary: 'Apply fine to a fee' })
  @ApiParam({ name: 'id', description: 'Fee ID' })
  @ApiResponse({ status: 200, description: 'Fine applied successfully' })
  @ApiResponse({ status: 404, description: 'Fee not found' })
  @ApiResponse({
    status: 400,
    description: 'Cannot apply fine to fully paid fee',
  })
  async applyFine(
    @Param('id') id: string,
    @Body() fineDto: BillChangeDto,
    @CurrentUser() user: any,
  ) {
    const fee: any = await this.feesService.applyFine(id, fineDto, user?.schoolCode, user?.sub);
    const act = await this.logChange(user, fee, 'fine', 'Fine added');
    return { ...(fee?.toObject ? fee.toObject() : fee), activityId: act?._id };
  }

  @Post(':id/waive')
  @RequirePermissions('fee:update')
  @ApiOperation({ summary: 'Waive a fee' })
  @ApiParam({ name: 'id', description: 'Fee ID' })
  @ApiResponse({ status: 200, description: 'Fee waived successfully' })
  @ApiResponse({ status: 404, description: 'Fee not found' })
  @ApiResponse({ status: 400, description: 'Cannot waive fully paid fee' })
  async waiveFee(
    @Param('id') id: string,
    @Body('reason') reason: string,
    @CurrentUser() user: any,
  ) {
    const fee: any = await this.feesService.waiveFee(id, reason, user?.schoolCode, user?.sub);
    const act = await this.logChange(user, fee, 'waive', 'Bill waived');
    return { ...(fee?.toObject ? fee.toObject() : fee), activityId: act?._id };
  }

  @Post(':id/mark-paid')
  @RequirePermissions('fee:update')
  @ApiOperation({ summary: 'Mark a fee as paid (partial or full)' })
  async markFeeAsPaid(
    @Param('id') id: string,
    @Body() dto: MarkFeeAsPaidDto,
    @CurrentUser() user: any,
  ) {
    const fee: any = await this.feesService.markFeeAsPaid(id, dto, user?.schoolCode, user?.sub);
    const act = await this.logPaid(user, fee, 'Marked as paid');
    return { ...(fee?.toObject ? fee.toObject() : fee), activityId: act?._id };
  }
}

