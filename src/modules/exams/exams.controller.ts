import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  UseGuards,
  Req,
} from '@nestjs/common';
import { Request } from 'express';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiParam,
} from '@nestjs/swagger';
import { ExamsService } from './exams.service';
import { CreateExamDto } from './dto/create-exam.dto';
import { UpdateExamDto } from './dto/update-exam.dto';
import { QueryExamDto } from './dto/query-exam.dto';
import { ExamScheduleDto } from './dto/exam-schedule.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { BadRequestException } from '@nestjs/common';
import { ExamTeacherScopeService, can } from './exam-teacher-scope';

@ApiTags('Exams')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('exams')
export class ExamsController {
  constructor(private readonly examsService: ExamsService, private readonly teacherScope: ExamTeacherScopeService) {}

  @Post()
  @RequirePermissions('exam:create', 'exam:create_own')
  @ApiOperation({ summary: 'Create a new exam (teachers: a class test for the classes and subjects they teach)' })
  @ApiResponse({ status: 201, description: 'Exam created successfully' })
  @ApiResponse({ status: 400, description: 'Bad request' })
  async create(
    @Body() createExamDto: CreateExamDto,
    @CurrentUser('school') schoolId: string,
    @CurrentUser() user: any,
    @Req() req: Request,
  ) {
    const own = !can(user, 'exam:create');
    if (own) await this.teacherScope.checkTest(user, createExamDto);
    const meta = { createdBy: user?.id || user?.sub, createdByName: await this.teacherScope.creatorName(user), scope: own ? 'teacher' : 'school' };
    return this.examsService.create(createExamDto, schoolId, {
      schoolCode: (req as any).user?.schoolCode,
      isTenantUser: (req as any).user?.isTenantUser,
    }, meta);
  }

  @Get('my-teaching')
  @RequirePermissions('exam:create', 'exam:create_own')
  @ApiOperation({ summary: 'The class sections and subjects the signed-in teacher can set tests for' })
  myTeaching(@CurrentUser() user: any, @Query('academicYear') academicYear?: string) {
    return this.teacherScope.places(user, academicYear);
  }

  @Get()
  @RequirePermissions('exam:view')
  @ApiOperation({ summary: 'Get all exams with pagination and filters' })
  @ApiResponse({ status: 200, description: 'Exams retrieved successfully' })
  async findAll(
    @Query() queryDto: QueryExamDto,
    @CurrentUser('school') schoolId: string,
    @Req() req: Request,
  ) {
    return this.examsService.findAll(queryDto, schoolId, {
      schoolCode: (req as any).user?.schoolCode,
      isTenantUser: (req as any).user?.isTenantUser,
    });
  }

  @Get('upcoming')
  @RequirePermissions('exam:view')
  @ApiOperation({ summary: 'Get upcoming exams (next 30 days)' })
  @ApiResponse({
    status: 200,
    description: 'Upcoming exams retrieved successfully',
  })
  async getUpcomingExams(@CurrentUser('school') schoolId: string) {
    return this.examsService.getUpcomingExams(schoolId);
  }

  @Get('dashboard')
  @RequirePermissions('exam:view')
  @ApiOperation({ summary: 'Get exams dashboard summary' })
  @ApiResponse({ status: 200, description: 'Dashboard data retrieved successfully' })
  async getExamsDashboard(
    @Query('academicYear') academicYearId: string,
    @CurrentUser('school') schoolId: string,
  ) {
    return this.examsService.getExamsDashboard(schoolId, academicYearId);
  }

  @Get('class/:classId/section/:section')
  @RequirePermissions('exam:view')
  @ApiOperation({ summary: 'Get exams for a specific class and section' })
  @ApiResponse({ status: 200, description: 'Exams retrieved successfully' })
  @ApiParam({ name: 'classId', description: 'Class ID' })
  @ApiParam({ name: 'section', description: 'Section name' })
  async getExamsByClassSection(
    @Param('classId') classId: string,
    @Param('section') section: string,
    @Query('academicYear') academicYearId: string,
    @CurrentUser('school') schoolId: string,
  ) {
    return this.examsService.getExamsByClassSection(
      classId,
      section,
      schoolId,
      academicYearId,
    );
  }

  @Get('class/:classId/section/:section/exam/:examId/timetable')
  @RequirePermissions('exam:view')
  @ApiOperation({ summary: 'Get detailed exam timetable for a class/section' })
  @ApiResponse({ status: 200, description: 'Class exam timetable retrieved successfully' })
  @ApiParam({ name: 'classId', description: 'Class ID' })
  @ApiParam({ name: 'section', description: 'Section name' })
  @ApiParam({ name: 'examId', description: 'Exam ID' })
  async getClassExamTimetable(
    @Param('classId') classId: string,
    @Param('section') section: string,
    @Param('examId') examId: string,
    @CurrentUser('school') schoolId: string,
  ) {
    return this.examsService.getClassExamTimetable(
      classId,
      section,
      examId,
      schoolId,
    );
  }

  @Get('student/:studentId')
  @RequirePermissions('exam:view')
  @ApiOperation({ summary: 'Get exams for a student (upcoming, ongoing, completed)' })
  @ApiResponse({ status: 200, description: 'Student exams retrieved successfully' })
  @ApiParam({ name: 'studentId', description: 'Student ID' })
  async getStudentExams(
    @Param('studentId') studentId: string,
    @CurrentUser('school') schoolId: string,
    @Req() req: Request,
  ) {
    return this.examsService.getStudentExams(studentId, schoolId, {
      schoolCode: (req as any).user?.schoolCode,
      isTenantUser: (req as any).user?.isTenantUser,
    });
  }

  @Get('student/:studentId/exam/:examId/attendance')
  @RequirePermissions('exam:view')
  @ApiOperation({ summary: 'Get student attendance for exam dates' })
  @ApiResponse({ status: 200, description: 'Student exam attendance retrieved' })
  @ApiParam({ name: 'studentId', description: 'Student ID' })
  @ApiParam({ name: 'examId', description: 'Exam ID' })
  async getStudentExamAttendance(
    @Param('studentId') studentId: string,
    @Param('examId') examId: string,
    @CurrentUser('school') schoolId: string,
  ) {
    return this.examsService.getStudentExamAttendance(
      studentId,
      examId,
      schoolId,
    );
  }

  @Get(':id')
  @RequirePermissions('exam:view')
  @ApiOperation({ summary: 'Get exam by ID with full schedule' })
  @ApiResponse({ status: 200, description: 'Exam retrieved successfully' })
  @ApiResponse({ status: 404, description: 'Exam not found' })
  @ApiParam({ name: 'id', description: 'Exam ID' })
  async findOne(
    @Param('id') id: string,
    @CurrentUser('school') schoolId: string,
  ) {
    return this.examsService.findOne(id, schoolId);
  }

  @Patch(':id')
  @RequirePermissions('exam:update', 'exam:create_own')
  @ApiOperation({ summary: 'Update exam' })
  @ApiParam({ name: 'id', description: 'Exam ID' })
  async update(
    @Param('id') id: string,
    @Body() updateExamDto: UpdateExamDto,
    @CurrentUser('school') schoolId: string,
    @CurrentUser() user: any,
    @Req() req: Request,
  ) {
    if (!can(user, 'exam:update')) {
      const exam: any = await this.teacherScope.ownExam(user, id);
      const d: any = updateExamDto;
      if (d.classes && !d.schedule) throw new BadRequestException('Change the classes through the test papers.');
      // check the test as it will be after this change
      const merged: any = {
        examType: d.examType ?? exam.examType, academicYear: d.academicYear ?? exam.academicYear,
        startDate: d.startDate ?? exam.startDate, endDate: d.endDate ?? exam.endDate,
        schedule: d.schedule ?? (exam.schedule || []).map((x: any) => ({ ...x, class: String(x.class), subject: String(x.subject) })),
      };
      await this.teacherScope.checkTest(user, merged);
      if (d.schedule) { d.schedule = merged.schedule; d.classes = merged.classes; d.sections = merged.sections; }
    }
    return this.examsService.update(id, updateExamDto, schoolId, {
      schoolCode: (req as any).user?.schoolCode,
      isTenantUser: (req as any).user?.isTenantUser,
    });
  }

  @Delete(':id')
  @RequirePermissions('exam:delete', 'exam:create_own')
  @ApiOperation({ summary: 'Delete exam' })
  @ApiResponse({ status: 200, description: 'Exam deleted successfully' })
  @ApiResponse({ status: 404, description: 'Exam not found' })
  @ApiParam({ name: 'id', description: 'Exam ID' })
  async remove(
    @Param('id') id: string,
    @CurrentUser('school') schoolId: string,
    @CurrentUser() user: any,
  ) {
    if (!can(user, 'exam:delete')) {
      await this.teacherScope.ownExam(user, id);
      if (await this.teacherScope.hasMarks(user, id)) throw new BadRequestException('Marks have already been entered for this test, so it cannot be deleted. Ask the school office if it must go.');
    }
    return this.examsService.remove(id, schoolId);
  }

  @Post(':id/assign-class/:classId')
  @RequirePermissions('exam:update')
  @ApiOperation({ summary: 'Assign exam to a class' })
  @ApiResponse({ status: 200, description: 'Class assigned successfully' })
  @ApiResponse({ status: 404, description: 'Exam or class not found' })
  @ApiParam({ name: 'id', description: 'Exam ID' })
  @ApiParam({ name: 'classId', description: 'Class ID' })
  async assignToClass(
    @Param('id') id: string,
    @Param('classId') classId: string,
    @CurrentUser('school') schoolId: string,
  ) {
    return this.examsService.assignToClass(id, classId, schoolId);
  }

  @Delete(':id/classes/:classId')
  @RequirePermissions('exam:update')
  @ApiOperation({ summary: 'Remove class from exam' })
  @ApiResponse({ status: 200, description: 'Class removed successfully' })
  @ApiResponse({ status: 404, description: 'Exam or class not found' })
  @ApiParam({ name: 'id', description: 'Exam ID' })
  @ApiParam({ name: 'classId', description: 'Class ID' })
  async removeFromClass(
    @Param('id') id: string,
    @Param('classId') classId: string,
    @CurrentUser('school') schoolId: string,
  ) {
    return this.examsService.removeFromClass(id, classId, schoolId);
  }

  @Post(':id/schedule')
  @RequirePermissions('exam:update', 'exam:create_own')
  @ApiOperation({ summary: 'Add schedule item to exam' })
  @ApiResponse({ status: 201, description: 'Schedule added successfully' })
  @ApiResponse({ status: 404, description: 'Exam not found' })
  @ApiParam({ name: 'id', description: 'Exam ID' })
  async addSchedule(
    @Param('id') id: string,
    @Body() scheduleDto: ExamScheduleDto,
    @CurrentUser('school') schoolId: string,
    @CurrentUser() user: any,
    @Req() req: Request,
  ) {
    if (!can(user, 'exam:update')) {
      const exam: any = await this.teacherScope.ownExam(user, id);
      const schedule = [...(exam.schedule || []).map((x: any) => ({ ...x, class: String(x.class), subject: String(x.subject) })), { ...scheduleDto }];
      await this.teacherScope.checkTest(user, { ...exam, schedule });
    }
    return this.examsService.addSchedule(id, scheduleDto, schoolId, {
      schoolCode: (req as any).user?.schoolCode,
      isTenantUser: (req as any).user?.isTenantUser,
    });
  }

  @Patch(':id/schedule/:scheduleId')
  @RequirePermissions('exam:update', 'exam:create_own')
  @ApiOperation({ summary: 'Update schedule item' })
  @ApiResponse({ status: 200, description: 'Schedule updated successfully' })
  @ApiResponse({ status: 404, description: 'Exam or schedule item not found' })
  @ApiParam({ name: 'id', description: 'Exam ID' })
  @ApiParam({ name: 'scheduleId', description: 'Schedule Item ID' })
  async updateSchedule(
    @Param('id') id: string,
    @Param('scheduleId') scheduleId: string,
    @Body() scheduleDto: ExamScheduleDto,
    @CurrentUser('school') schoolId: string,
    @CurrentUser() user: any,
  ) {
    if (!can(user, 'exam:update')) {
      const exam: any = await this.teacherScope.ownExam(user, id);
      const schedule = (exam.schedule || []).map((x: any) => String(x._id) === scheduleId
        ? { ...x, ...scheduleDto, class: String((scheduleDto as any).class || x.class), subject: String((scheduleDto as any).subject || x.subject) }
        : { ...x, class: String(x.class), subject: String(x.subject) });
      await this.teacherScope.checkTest(user, { ...exam, schedule });
    }
    return this.examsService.updateSchedule(
      id,
      scheduleId,
      scheduleDto,
      schoolId,
    );
  }

  @Delete(':id/schedule/:scheduleId')
  @RequirePermissions('exam:update', 'exam:create_own')
  @ApiOperation({ summary: 'Remove schedule item from exam' })
  @ApiResponse({ status: 200, description: 'Schedule removed successfully' })
  @ApiResponse({ status: 404, description: 'Exam or schedule item not found' })
  @ApiParam({ name: 'id', description: 'Exam ID' })
  @ApiParam({ name: 'scheduleId', description: 'Schedule Item ID' })
  async removeSchedule(
    @Param('id') id: string,
    @Param('scheduleId') scheduleId: string,
    @CurrentUser('school') schoolId: string,
    @CurrentUser() user: any,
  ) {
    if (!can(user, 'exam:update')) await this.teacherScope.ownExam(user, id);
    return this.examsService.removeSchedule(id, scheduleId, schoolId);
  }

  @Get(':id/timetable')
  @RequirePermissions('exam:view')
  @ApiOperation({ summary: 'Get exam timetable' })
  @ApiResponse({ status: 200, description: 'Timetable retrieved successfully' })
  @ApiResponse({ status: 404, description: 'Exam not found' })
  @ApiParam({ name: 'id', description: 'Exam ID' })
  async getExamTimetable(
    @Param('id') id: string,
    @CurrentUser('school') schoolId: string,
  ) {
    return this.examsService.getExamTimetable(id, schoolId);
  }
}