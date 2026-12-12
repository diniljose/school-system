import { UseGuards, Body, Controller, Get, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { FeeCollectionService } from './fee-collection.service';
import { FeeActivityService } from './fee-activity.service';
import { CollectPaymentDto, StudentsWithDuesQueryDto } from './dto/fee-collection.dto';

@ApiTags('Fee collection')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('fee-collection')
export class FeeCollectionController {
  constructor(private readonly service: FeeCollectionService, private readonly activity: FeeActivityService) {}

  @Post('pay')
  @RequirePermissions('fee:update')
  @ApiOperation({ summary: 'Receive a payment from a student (pays oldest bills first, one receipt)' })
  async pay(@Body() dto: CollectPaymentDto, @CurrentUser() user: any) {
    const r: any = await this.service.collect(user?.schoolCode, dto, user?.sub);
    const act = await this.activity.record(user?.schoolCode, user, {
      type: 'payment', title: 'Payment received',
      detail: `${dto.method} · Receipt ${r.receiptNumber} · ${r.allocations.map((a: any) => a.periodLabel).filter(Boolean).join(', ')}`,
      studentId: dto.studentId, feeIds: r.allocations.map((a: any) => a.feeId), amount: r.amount,
      undo: { kind: 'payment', receipts: r.allocations.map((a: any) => ({ feeId: a.feeId, receiptNumber: r.receiptNumber })) },
    });
    return { ...r, activityId: act?._id };
  }

  @Get('students')
  @RequirePermissions('fee:view')
  @ApiOperation({ summary: 'Students who still owe fees, most overdue first' })
  students(@Query() q: StudentsWithDuesQueryDto, @CurrentUser('schoolCode') schoolCode: string) {
    return this.service.studentsWithDues(schoolCode, q);
  }
}
