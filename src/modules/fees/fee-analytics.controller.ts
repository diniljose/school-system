import { BadRequestException, Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { FeeAnalyticsService } from './fee-analytics.service';

/**
 * Kept on its own path (`/fee-analytics`) so it can never collide with
 * `/fees/:id` in FeesController.
 */
@ApiTags('Fees')
@ApiBearerAuth()
@Controller('fee-analytics')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class FeeAnalyticsController {
  constructor(private readonly analytics: FeeAnalyticsService) {}

  @Get()
  @RequirePermissions('fee:view')
  @ApiOperation({ summary: 'Fee analytics: summary, monthly trend, class/section, fee heads, payment modes, overdue aging' })
  @ApiQuery({ name: 'classId', required: false, description: 'When set, breakdown is by section' })
  @ApiQuery({ name: 'academicYearId', required: false })
  @ApiQuery({ name: 'months', required: false, description: 'Trend length, 3-24 (default 12)' })
  @ApiQuery({ name: 'tz', required: false, description: 'IANA time zone, e.g. Asia/Riyadh' })
  @ApiQuery({ name: 'schoolCode', required: false, description: 'Platform admins only' })
  get(
    @CurrentUser() user: any,
    @Query('classId') classId?: string,
    @Query('academicYearId') academicYearId?: string,
    @Query('months') months?: string,
    @Query('tz') tz?: string,
    @Query('schoolCode') schoolCode?: string,
  ) {
    const code = user?.role === 'platform_admin' ? schoolCode : user?.schoolCode;
    if (!code) throw new BadRequestException('A school context is required for fee analytics.');
    return this.analytics.getAnalytics(code, { classId, academicYearId, months: Number(months) || 12, tz });
  }

  private code(user: any, schoolCode?: string) {
    const code = user?.role === 'platform_admin' ? schoolCode : user?.schoolCode;
    if (!code) throw new BadRequestException('A school context is required for fee analytics.');
    return code;
  }

  @Get('daybook')
  @RequirePermissions('fee:view')
  @ApiOperation({ summary: 'Day book: receipts between two days with totals per day and payment method' })
  @ApiQuery({ name: 'from', required: false, description: 'YYYY-MM-DD (default: today)' })
  @ApiQuery({ name: 'to', required: false, description: 'YYYY-MM-DD (default: today)' })
  daybook(
    @CurrentUser() user: any,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('tz') tz?: string,
    @Query('classId') classId?: string,
    @Query('method') method?: string,
    @Query('limit') limit?: string,
    @Query('schoolCode') schoolCode?: string,
  ) {
    return this.analytics.getDayBook(this.code(user, schoolCode), { from, to, tz, classId, method, limit: Number(limit) || undefined });
  }

  @Get('details')
  @RequirePermissions('fee:view')
  @ApiOperation({ summary: 'Discounts/extras by reason, students who owe the most, paid/partly/not-paid counts' })
  details(
    @CurrentUser() user: any,
    @Query('academicYearId') academicYearId?: string,
    @Query('classId') classId?: string,
    @Query('top') top?: string,
    @Query('schoolCode') schoolCode?: string,
  ) {
    return this.analytics.getDetails(this.code(user, schoolCode), { academicYearId, classId, top: Number(top) || undefined });
  }
}
