import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  UseGuards,
  Req,
  Delete,
  Optional,
} from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiParam,
} from '@nestjs/swagger';
import { Request } from 'express';
import { AttendanceService } from './attendance.service';
import { MarkAttendanceDto } from './dto/mark-attendance.dto';
import { MarkIndividualAttendanceDto } from './dto/mark-individual-attendance.dto';
import { QueryAttendanceDto } from './dto/query-attendance.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ForbiddenException, BadRequestException } from '@nestjs/common';
import { SchoolStructureService } from '../school-structure/school-structure.service';
import { DeleteRegisterDto } from './dto/delete-register.dto';
import { ActivityLoggerService } from '../activity-logs/activity-logger.service';

@ApiTags('Attendance')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('attendance')
export class AttendanceController {
  constructor(private readonly attendanceService: AttendanceService, private readonly structure: SchoolStructureService, @Optional() private readonly activityLogger?: ActivityLoggerService) {}

  /** the principal removes a register saved by mistake; the reason goes to the activity log */
  @Delete('register')
  @RequirePermissions('attendance:delete')
  @ApiOperation({ summary: 'Delete one saved register (class, section, day) with a reason' })
  async deleteRegister(@Body() dto: DeleteRegisterDto, @Req() req: Request) {
    const u: any = (req as any).user || {};
    const r = await this.attendanceService.deleteRegister(dto, { schoolCode: u.schoolCode, isTenantUser: u.isTenantUser });
    try {
      this.activityLogger?.crud('delete', 'Attendance', r.id, { schoolId: u.schoolId || u.school, userId: u.id || u.sub, schoolCode: u.schoolCode, isTenantUser: u.isTenantUser },
        { resourceName: `Register ${r.label} · ${dto.date.slice(0, 10)} · reason: ${dto.reason.trim()}` } as any);
    } catch { /* logging never blocks */ }
    return { deleted: true, message: `Register for ${r.label} on ${dto.date.slice(0, 10)} removed.` };
  }

  /** Who may mark: anyone with attendance:create, or the class teacher of that very section (or class without sections). */
  private async assertMayMark(user: any, classId: string, section?: string) {
    const perms: string[] = user?.permissions || [];
    if (user?.role === 'platform_admin' || perms.includes('attendance:create')) return;
    if (!perms.includes('attendance:mark_own')) throw new ForbiddenException('Insufficient permissions');
    const mine = await this.structure.classTeacherPlaces(user?.schoolCode, user);
    const here = mine.filter(p => p.classId === String(classId));
    if (!here.length) throw new ForbiddenException('Only the class teacher of this class, or the principal, can mark its attendance.');
    const sec = section && section !== 'all' ? String(section) : '';
    if (here.some(p => p.section === sec)) return;
    if (!sec && here.some(p => p.section)) throw new BadRequestException('Pick your section to mark attendance.');
    throw new ForbiddenException(`Only the class teacher of ${here[0].className}${sec ? ' ' + sec : ''}, or the principal, can mark its attendance.`);
  }

  @Get('my-classes')
  @RequirePermissions('attendance:create', 'attendance:mark_own')
  @ApiOperation({ summary: 'Sections the signed-in person may mark attendance for (all, or the ones they are class teacher of)' })
  async myClasses(@CurrentUser() user: any) {
    const perms: string[] = user?.permissions || [];
    if (user?.role === 'platform_admin' || perms.includes('attendance:create')) return { all: true, places: [] };
    return { all: false, places: await this.structure.classTeacherPlaces(user?.schoolCode, user) };
  }

  @Get()
  @RequirePermissions('attendance:view')
  @ApiOperation({ summary: 'Get attendance records with filters' })
  @ApiQuery({ name: 'classId', required: false, type: String })
  @ApiQuery({ name: 'date', required: false, type: String })
  @ApiQuery({ name: 'section', required: false, type: String })
  @ApiQuery({ name: 'fromDate', required: false, type: String, description: 'Start date for range' })
  @ApiQuery({ name: 'toDate', required: false, type: String, description: 'End date for range' })
  @ApiQuery({ name: 'studentId', required: false, type: String })
  @ApiResponse({ status: 200, description: 'Attendance records retrieved' })
  async getAttendance(
    @Query('classId') classId?: string,
    @Query('date') date?: string,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
    @Query('section') section?: string,
    @Query('studentId') studentId?: string,
    @Req() req?: Request,
  ) {
    const tenantContext = {
      schoolCode: (req as any).user?.schoolCode,
      isTenantUser: (req as any).user?.isTenantUser,
    };

    if (studentId) {
      return this.attendanceService.getStudentAttendance(studentId, { startDate: date, endDate: date } as any, tenantContext);
    }
    // For class attendance, at least classId is needed
    if (classId) {
      // If fromDate and toDate provided, use optimized range query (single DB call)
      if (fromDate && toDate) {
        return this.attendanceService.getClassAttendanceRange(classId, section || null, fromDate, toDate, tenantContext);
      }
      // Single date query
      const attendanceDate = date ? date : new Date().toISOString().split('T')[0];
      return this.attendanceService.getClassAttendance(classId, section || null, attendanceDate, tenantContext);
    }
    return { success: true, data: [] };
  }

  @Get('status')
  @RequirePermissions('attendance:view')
  @ApiOperation({ summary: 'Is this register taken? By whom, when, and what was changed later' })
  async registerStatus(
    @Query('classId') classId: string,
    @Query('section') section: string,
    @Query('date') date: string,
    @Req() req: Request,
  ) {
    const u = (req as any).user;
    return this.attendanceService.registerStatus(classId, section || undefined, date, { schoolCode: u?.schoolCode, isTenantUser: u?.isTenantUser } as any);
  }

  @Get('daily-summary')
  @RequirePermissions('attendance:view')
  @ApiOperation({ summary: 'Get daily attendance summary for dashboard charts' })
  @ApiQuery({ name: 'fromDate', required: true, type: String, description: 'Start date (YYYY-MM-DD)' })
  @ApiQuery({ name: 'toDate', required: true, type: String, description: 'End date (YYYY-MM-DD)' })
  @ApiQuery({ name: 'classId', required: false, type: String, description: 'Filter by class ID' })
  @ApiQuery({ name: 'section', required: false, type: String, description: 'Filter by section' })
  @ApiResponse({ status: 200, description: 'Daily summary retrieved successfully' })
  async getDailySummary(
    @Query('fromDate') fromDate: string,
    @Query('toDate') toDate: string,
    @Query('classId') classId: string,
    @Query('section') section: string,
    @CurrentUser('school') schoolId: string,
    @Req() req: Request,
  ) {
    const tenantContext = {
      schoolCode: (req as any).user?.schoolCode,
      isTenantUser: (req as any).user?.isTenantUser,
    };
    return this.attendanceService.getDailySummary(schoolId, fromDate, toDate, classId, section, tenantContext);
  }

  @Post()
  @RequirePermissions('attendance:create', 'attendance:mark_own')
  @ApiOperation({ summary: 'Mark attendance for entire class (alias for mark-class)' })
  @ApiResponse({ status: 201, description: 'Attendance marked successfully' })
  async markAttendanceAlias(
    @Body() markAttendanceDto: MarkAttendanceDto,
    @CurrentUser('schoolId') schoolId: string,
    @CurrentUser('id') userId: string,
    @Req() req: Request,
  ) {
    await this.assertMayMark((req as any).user, ((markAttendanceDto as any).classId), ((markAttendanceDto as any).section));
    const tenantContext = {
      schoolCode: (req as any).user?.schoolCode,
      isTenantUser: (req as any).user?.isTenantUser,
    };
    return this.attendanceService.markClassAttendance(
      markAttendanceDto,
      schoolId,
      userId,
      tenantContext,
    );
  }

  @Post('mark-class')
  @RequirePermissions('attendance:create', 'attendance:mark_own')
  @ApiOperation({ summary: 'Mark attendance for entire class' })
  @ApiResponse({
    status: 201,
    description: 'Attendance marked successfully',
  })
  @ApiResponse({ status: 400, description: 'Bad request' })
  @ApiResponse({ status: 404, description: 'Class or section not found' })
  async markClassAttendance(
    @Body() markAttendanceDto: MarkAttendanceDto,
    @CurrentUser('schoolId') schoolId: string,
    @CurrentUser('id') userId: string,
    @Req() req: Request,
  ) {
    await this.assertMayMark((req as any).user, ((markAttendanceDto as any).classId), ((markAttendanceDto as any).section));
    const tenantContext = {
      schoolCode: (req as any).user?.schoolCode,
      isTenantUser: (req as any).user?.isTenantUser,
    };
    return this.attendanceService.markClassAttendance(
      markAttendanceDto,
      schoolId,
      userId,
      tenantContext,
    );
  }

  @Post('mark-individual')
  @RequirePermissions('attendance:create', 'attendance:mark_own')
  @ApiOperation({ summary: 'Mark attendance for individual student' })
  @ApiResponse({
    status: 201,
    description: 'Individual attendance marked successfully',
  })
  @ApiResponse({ status: 400, description: 'Bad request' })
  @ApiResponse({ status: 404, description: 'Student or class not found' })
  async markIndividualAttendance(
    @Body() markIndividualDto: MarkIndividualAttendanceDto,
    @CurrentUser('schoolId') schoolId: string,
    @CurrentUser('id') userId: string,
    @Req() req: Request,
  ) {
    await this.assertMayMark((req as any).user, ((markIndividualDto as any).classId), ((markIndividualDto as any).section));
    const tenantContext = {
      schoolCode: (req as any).user?.schoolCode,
      isTenantUser: (req as any).user?.isTenantUser,
    };
    return this.attendanceService.markIndividualAttendance(
      markIndividualDto,
      schoolId,
      userId,
      tenantContext,
    );
  }

  @Get('student/:studentId')
  @RequirePermissions('attendance:view')
  @ApiOperation({ summary: 'Get student attendance with filters' })
  @ApiParam({ name: 'studentId', description: 'Student ID' })
  @ApiQuery({
    name: 'startDate',
    required: false,
    description: 'Start date (YYYY-MM-DD)',
  })
  @ApiQuery({
    name: 'endDate',
    required: false,
    description: 'End date (YYYY-MM-DD)',
  })
  @ApiQuery({
    name: 'status',
    required: false,
    description: 'Filter by status',
  })
  @ApiQuery({
    name: 'subjectId',
    required: false,
    description: 'Subject ID for filtering',
  })
  @ApiQuery({
    name: 'period',
    required: false,
    type: Number,
    description: 'Period number for filtering',
  })
  @ApiQuery({
    name: 'page',
    required: false,
    type: Number,
    description: 'Page number',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    description: 'Items per page',
  })
  @ApiResponse({
    status: 200,
    description: 'Student attendance retrieved successfully',
  })
  async getStudentAttendance(
    @Param('studentId') studentId: string,
    @Query() query: QueryAttendanceDto,
    @Req() req: Request,
  ) {
    const tenantContext = {
      schoolCode: (req as any).user?.schoolCode,
      isTenantUser: (req as any).user?.isTenantUser,
    };
    return this.attendanceService.getStudentAttendance(studentId, query, tenantContext);
  }

  @Get('class/:classId/roster')
  @RequirePermissions('attendance:view')
  @ApiOperation({ summary: 'Get the paginated student roster for attendance' })
  @ApiParam({ name: 'classId', description: 'Class ID' })
  @ApiQuery({ name: 'section', required: false, description: 'Section name' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  async getClassRoster(
    @Param('classId') classId: string,
    @Query('section') section: string,
    @Query('page') page: string,
    @Query('limit') limit: string,
    @CurrentUser('schoolId') schoolId: string,
    @Req() req: Request,
  ) {
    const tenantContext = {
      schoolCode: (req as any).user?.schoolCode,
      isTenantUser: (req as any).user?.isTenantUser,
    };
    return this.attendanceService.getClassRoster(
      classId,
      section || undefined,
      Number(page) || 1,
      Number(limit) || 200,
      schoolId,
      tenantContext,
    );
  }

  @Get('class/:classId')
  @RequirePermissions('attendance:view')
  @ApiOperation({ summary: 'Get class attendance for a specific date' })
  @ApiParam({ name: 'classId', description: 'Class ID' })
  @ApiQuery({ name: 'section', required: true, description: 'Section name' })
  @ApiQuery({
    name: 'date',
    required: true,
    description: 'Date (YYYY-MM-DD)',
  })
  @ApiResponse({
    status: 200,
    description: 'Class attendance retrieved successfully',
  })
  @ApiResponse({
    status: 404,
    description: 'No attendance records found',
  })
  async getClassAttendance(
    @Param('classId') classId: string,
    @Query('section') section: string,
    @Query('date') date: string,
  ) {
    return this.attendanceService.getClassAttendance(classId, section, date);
  }

  @Get('student/:studentId/statistics')
  @RequirePermissions('attendance:view')
  @ApiOperation({
    summary: 'Get attendance statistics for a student with percentage',
  })
  @ApiParam({ name: 'studentId', description: 'Student ID' })
  @ApiQuery({
    name: 'startDate',
    required: false,
    description: 'Start date (YYYY-MM-DD)',
  })
  @ApiQuery({
    name: 'endDate',
    required: false,
    description: 'End date (YYYY-MM-DD)',
  })
  @ApiResponse({
    status: 200,
    description: 'Attendance statistics retrieved successfully',
  })
  async getAttendanceStatistics(
    @Param('studentId') studentId: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Req() req?: Request,
  ) {
    const tenantContext = {
      schoolCode: (req as any)?.user?.schoolCode,
      isTenantUser: (req as any)?.user?.isTenantUser,
    };
    return this.attendanceService.getAttendanceStatistics(
      studentId,
      startDate,
      endDate,
      tenantContext,
    );
  }

  @Get('class/:classId/absentees')
  @RequirePermissions('attendance:view')
  @ApiOperation({ summary: 'Get list of absentees for a class on a date' })
  @ApiParam({ name: 'classId', description: 'Class ID' })
  @ApiQuery({ name: 'section', required: true, description: 'Section name' })
  @ApiQuery({
    name: 'date',
    required: true,
    description: 'Date (YYYY-MM-DD)',
  })
  @ApiResponse({
    status: 200,
    description: 'Absentees list retrieved successfully',
  })
  @ApiResponse({
    status: 404,
    description: 'No attendance record found',
  })
  async getAbsentees(
    @Param('classId') classId: string,
    @Query('section') section: string,
    @Query('date') date: string,
    @Req() req?: Request,
  ) {
    const tenantContext = {
      schoolCode: (req as any)?.user?.schoolCode,
      isTenantUser: (req as any)?.user?.isTenantUser,
    };
    return this.attendanceService.getAbsentees(classId, section, date, tenantContext);
  }

  @Get('class/:classId/defaulters')
  @RequirePermissions('attendance:view')
  @ApiOperation({
    summary: 'Get list of students below attendance threshold (defaulters)',
  })
  @ApiParam({ name: 'classId', description: 'Class ID' })
  @ApiQuery({ name: 'section', required: true, description: 'Section name' })
  @ApiQuery({
    name: 'date',
    required: true,
    description: 'Date up to which to calculate (YYYY-MM-DD)',
  })
  @ApiQuery({
    name: 'threshold',
    required: false,
    type: Number,
    description: 'Minimum attendance percentage (default: 75)',
  })
  @ApiResponse({
    status: 200,
    description: 'Defaulters list retrieved successfully',
  })
  async getDefaulters(
    @Param('classId') classId: string,
    @Query('section') section: string,
    @Query('date') date: string,
    @Query('threshold') threshold?: number,
    @Req() req?: Request,
  ) {
    const tenantContext = {
      schoolCode: (req as any)?.user?.schoolCode,
      isTenantUser: (req as any)?.user?.isTenantUser,
    };
    return this.attendanceService.getDefaulters(
      classId,
      section,
      date,
      threshold || 75,
      tenantContext,
    );
  }

  @Get('student/:studentId/monthly-report')
  @RequirePermissions('attendance:view')
  @ApiOperation({ summary: 'Get monthly attendance report for a student' })
  @ApiParam({ name: 'studentId', description: 'Student ID' })
  @ApiQuery({
    name: 'month',
    required: true,
    type: Number,
    description: 'Month (1-12)',
  })
  @ApiQuery({
    name: 'year',
    required: true,
    type: Number,
    description: 'Year (e.g., 2024)',
  })
  @ApiQuery({
    name: 'subjectId',
    required: false,
    description: 'Subject ID for subject-wise report',
  })
  @ApiResponse({
    status: 200,
    description: 'Monthly report retrieved successfully',
  })
  async getMonthlyReport(
    @Param('studentId') studentId: string,
    @Query('month') month: number,
    @Query('year') year: number,
    @Query('subjectId') subjectId?: string,
    @Req() req?: Request,
  ) {
    const tenantContext = {
      schoolCode: (req as any)?.user?.schoolCode,
      isTenantUser: (req as any)?.user?.isTenantUser,
    };
    return this.attendanceService.getMonthlyReport(
      studentId,
      Number(month),
      Number(year),
      subjectId,
      tenantContext,
    );
  }

  @Get('student/:studentId/yearly-report')
  @RequirePermissions('attendance:view')
  @ApiOperation({ summary: 'Get yearly attendance report for a student' })
  @ApiParam({ name: 'studentId', description: 'Student ID' })
  @ApiQuery({
    name: 'year',
    required: true,
    type: Number,
    description: 'Year (e.g., 2024)',
  })
  @ApiQuery({
    name: 'subjectId',
    required: false,
    description: 'Subject ID for subject-wise report',
  })
  @ApiResponse({
    status: 200,
    description: 'Yearly report retrieved successfully',
  })
  async getYearlyReport(
    @Param('studentId') studentId: string,
    @Query('year') year: number,
    @Query('subjectId') subjectId?: string,
    @Req() req?: Request,
  ) {
    const tenantContext = {
      schoolCode: (req as any)?.user?.schoolCode,
      isTenantUser: (req as any)?.user?.isTenantUser,
    };
    return this.attendanceService.getYearlyReport(
      studentId,
      Number(year),
      subjectId,
      tenantContext,
    );
  }
}

