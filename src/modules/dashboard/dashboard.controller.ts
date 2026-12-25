import { Controller, Get, UseGuards, Req, Query } from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiQuery,
} from '@nestjs/swagger';
import { DashboardService } from './dashboard.service';
import { DashboardTodayService } from './dashboard-today.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';

@ApiTags('Dashboard')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('dashboard')
export class DashboardController {
  constructor(
    private readonly dashboardService: DashboardService,
    private readonly todayService: DashboardTodayService,
  ) {}

  @Get('today')
  @RequirePermissions('dashboard:view')
  @ApiOperation({ summary: 'Home dashboard: what needs attention today, today so far, next 7 days, trends (filled by what the user may see)' })
  @ApiQuery({ name: 'upcomingDays', required: false, enum: [7, 14, 30] })
  @ApiQuery({ name: 'attendanceDays', required: false, enum: [7, 14, 30, 90] })
  @ApiQuery({ name: 'feeMonths', required: false, enum: [3, 6, 12] })
  @ApiQuery({ name: 'only', required: false, enum: ['upcoming', 'attendanceTrend', 'feeTrend'], description: 'Work out just this chart' })
  async getToday(
    @Req() req: any,
    @Query('upcomingDays') upcomingDays?: string,
    @Query('attendanceDays') attendanceDays?: string,
    @Query('feeMonths') feeMonths?: string,
    @Query('only') only?: any,
  ) {
    return this.todayService.getToday(req.user || {}, new Date(), { upcomingDays: Number(upcomingDays), attendanceDays: Number(attendanceDays), feeMonths: Number(feeMonths), only });
  }

  @Get('stats')
  @RequirePermissions('dashboard:view')
  @ApiOperation({ summary: 'Get dashboard statistics' })
  @ApiQuery({
    name: 'academicYearId',
    required: false,
    type: String,
    description: 'Filter stats by academic year',
  })
  @ApiResponse({
    status: 200,
    description: 'Dashboard statistics retrieved successfully',
  })
  async getDashboardStats(
    @CurrentUser('school') schoolId: string,
    @Query('academicYearId') academicYearId?: string,
    @Req() req?: any,
  ) {
    return this.dashboardService.getDashboardStats(
      schoolId,
      {
        schoolCode: req.user?.schoolCode,
        isTenantUser: req.user?.isTenantUser,
      },
      academicYearId,
    );
  }

  @Get('recent-activities')
  @RequirePermissions('dashboard:view')
  @ApiOperation({ summary: 'Get recent activities for dashboard' })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    description: 'Number of activities to return (default: 10)',
  })
  @ApiResponse({
    status: 200,
    description: 'Recent activities retrieved successfully',
  })
  async getRecentActivities(
    @CurrentUser('school') schoolId: string,
    @Query('limit') limit?: number,
    @Req() req?: any,
  ) {
    return this.dashboardService.getRecentActivities(
      schoolId,
      {
        schoolCode: req.user?.schoolCode,
        isTenantUser: req.user?.isTenantUser,
      },
      limit || 10,
    );
  }

  @Get('student')
  @ApiOperation({ summary: 'Get student dashboard data' })
  @ApiResponse({
    status: 200,
    description: 'Student dashboard data retrieved successfully',
  })
  async getStudentDashboard(
    @CurrentUser('school') schoolId: string,
    @CurrentUser('profile') profileId: string,
    @CurrentUser('profileModel') profileModel: string,
    @Req() req?: any,
  ) {
    return this.dashboardService.getStudentDashboard(
      schoolId,
      profileId,
      profileModel,
      {
        schoolCode: req.user?.schoolCode,
        isTenantUser: req.user?.isTenantUser,
      },
    );
  }

  @Get('teacher')
  @ApiOperation({ summary: 'Get teacher dashboard data' })
  @ApiResponse({
    status: 200,
    description: 'Teacher dashboard data retrieved successfully',
  })
  async getTeacherDashboard(
    @CurrentUser('school') schoolId: string,
    @CurrentUser('profile') profileId: string,
    @CurrentUser('profileModel') profileModel: string,
    @Req() req?: any,
  ) {
    return this.dashboardService.getTeacherDashboard(
      schoolId,
      profileId,
      profileModel,
      {
        schoolCode: req.user?.schoolCode,
        isTenantUser: req.user?.isTenantUser,
      },
    );
  }

  @Get('parent')
  @ApiOperation({ summary: 'Get parent dashboard data' })
  @ApiResponse({
    status: 200,
    description: 'Parent dashboard data retrieved successfully',
  })
  async getParentDashboard(
    @CurrentUser('school') schoolId: string,
    @CurrentUser('profile') profileId: string,
    @CurrentUser('profileModel') profileModel: string,
    @Req() req?: any,
  ) {
    return this.dashboardService.getParentDashboard(
      schoolId,
      profileId,
      profileModel,
      {
        schoolCode: req.user?.schoolCode,
        isTenantUser: req.user?.isTenantUser,
      },
    );
  }
}
