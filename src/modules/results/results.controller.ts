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
  ApiQuery,
  ApiResponse,
  ApiParam,
  ApiBody,
} from '@nestjs/swagger';
import { ResultsService } from './results.service';
import { CreateResultDto } from './dto/create-result.dto';
import { UpdateResultDto } from './dto/update-result.dto';
import { BulkResultDto } from './dto/bulk-result.dto';
import { QueryResultDto } from './dto/query-result.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { assertOwnTeacherExam, can } from '../exams/exam-teacher-scope';

@ApiTags('Results')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('results')
export class ResultsController {
  constructor(private readonly resultsService: ResultsService, private readonly tenants: TenantDatabaseService) {}

  @Post()
  @RequirePermissions('result:create')
  @ApiOperation({ summary: 'Create a new result' })
  @ApiResponse({ status: 201, description: 'Result created successfully' })
  @ApiResponse({ status: 400, description: 'Bad request' })
  @ApiResponse({
    status: 409,
    description: 'Result for this student and exam already exists',
  })
  async create(
    @Body() createResultDto: CreateResultDto,
    @CurrentUser('school') schoolId: string,
    @CurrentUser('id') userId: string,
    @Req() req: Request,
  ) {
    const context = {
      schoolId: (req as any).user?.school,
      schoolCode: (req as any).user?.schoolCode,
      isTenantUser: (req as any).user?.isTenantUser,
    };
    return this.resultsService.create(createResultDto, schoolId, userId, context);
  }

  @Post('bulk')
  @RequirePermissions('result:create')
  @ApiOperation({ summary: 'Create multiple results at once' })
  @ApiResponse({ status: 201, description: 'Results created successfully' })
  @ApiResponse({ status: 400, description: 'Bad request' })
  async bulkCreate(
    @Body() bulkResultDto: BulkResultDto,
    @CurrentUser('school') schoolId: string,
    @CurrentUser('id') userId: string,
    @Req() req: Request,
  ) {
    return this.resultsService.bulkCreate(
      bulkResultDto.results,
      schoolId,
      userId,
      {
        schoolCode: (req as any).user?.schoolCode,
        isTenantUser: (req as any).user?.isTenantUser,
      },
    );
  }

  @Get()
  @RequirePermissions('result:view')
  @ApiOperation({ summary: 'Get all results with filters and pagination' })
  @ApiQuery({ name: 'examId', required: false, type: String })
  @ApiQuery({ name: 'classId', required: false, type: String })
  @ApiQuery({ name: 'studentId', required: false, type: String })
  @ApiQuery({ name: 'academicYearId', required: false, type: String })
  @ApiQuery({ name: 'isPublished', required: false, type: Boolean })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiResponse({ status: 200, description: 'Results retrieved successfully' })
  async findAll(
    @CurrentUser('school') schoolId: string,
    @Query() query: QueryResultDto,
    @Req() req: Request,
  ) {
    const context = {
      schoolId: (req as any).user?.school,
      schoolCode: (req as any).user?.schoolCode,
      isTenantUser: (req as any).user?.isTenantUser,
    };
    return this.resultsService.findAll(
      query.examId,
      query.classId,
      schoolId,
      {
        page: query.page || 1,
        limit: query.limit || 20,
        studentId: query.studentId,
        academicYearId: query.academicYearId,
        isPublished: query.isPublished,
        section: query.section,
        search: query.search,
      },
      context,
    );
  }

  // ————————————————————————————————————————————————————
  // Specific GET routes MUST come before @Get(':id')
  // ————————————————————————————————————————————————————

  @Get('student/:studentId')
  @RequirePermissions('result:view')
  @ApiOperation({ summary: 'Get all results for a student' })
  @ApiParam({ name: 'studentId', description: 'Student ID' })
  @ApiQuery({ name: 'academicYearId', required: false, type: String })
  @ApiResponse({ status: 200, description: 'Results retrieved successfully' })
  async findByStudent(
    @Param('studentId') studentId: string,
    @Query('academicYearId') academicYearId?: string,
    @CurrentUser() user?: any,
  ) {
    // students and parents see marks only after the school publishes them
    const family = user?.role === 'student' || user?.role === 'parent';
    return this.resultsService.findByStudent(studentId, academicYearId, family);
  }

  @Get('report-card/:studentId')
  @RequirePermissions('result:view')
  @ApiOperation({ summary: 'Get student report card for an academic year' })
  @ApiParam({ name: 'studentId', description: 'Student ID' })
  @ApiQuery({ name: 'academicYearId', required: true, type: String })
  @ApiQuery({ name: 'examId', required: false, type: String })
  @ApiResponse({
    status: 200,
    description: 'Report card retrieved successfully',
  })
  @ApiResponse({ status: 404, description: 'Student not found' })
  async getStudentReportCard(
    @Param('studentId') studentId: string,
    @Query('academicYearId') academicYearId: string,
    @Query('examId') examId: string,
    @Req() req: Request,
  ) {
    const context = {
      schoolId: (req as any).user?.school,
      schoolCode: (req as any).user?.schoolCode,
      isTenantUser: (req as any).user?.isTenantUser,
    };
    return this.resultsService.getStudentReportCard(studentId, academicYearId, examId, context);
  }

  @Get('trend/:studentId')
  @RequirePermissions('result:view')
  @ApiOperation({
    summary: 'Get performance trend for a student across all exams',
  })
  @ApiParam({ name: 'studentId', description: 'Student ID' })
  @ApiResponse({
    status: 200,
    description: 'Performance trend retrieved successfully',
  })
  async getPerformanceTrend(@Param('studentId') studentId: string) {
    return this.resultsService.getPerformanceTrend(studentId);
  }

  @Get('class/:examId/:classId')
  @RequirePermissions('result:view')
  @ApiOperation({
    summary: 'Get all results for a class in an exam with statistics',
  })
  @ApiParam({ name: 'examId', description: 'Exam ID' })
  @ApiParam({ name: 'classId', description: 'Class ID' })
  @ApiResponse({
    status: 200,
    description: 'Class results retrieved successfully',
  })
  async getClassResults(
    @Param('examId') examId: string,
    @Param('classId') classId: string,
  ) {
    return this.resultsService.getClassResults(examId, classId);
  }

  @Get('top-performers/:examId/:classId')
  @RequirePermissions('result:view')
  @ApiOperation({ summary: 'Get top performers in an exam for a class' })
  @ApiParam({ name: 'examId', description: 'Exam ID' })
  @ApiParam({ name: 'classId', description: 'Class ID' })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    description: 'Number of top performers (default: 10)',
  })
  @ApiResponse({
    status: 200,
    description: 'Top performers retrieved successfully',
  })
  async getTopPerformers(
    @Param('examId') examId: string,
    @Param('classId') classId: string,
    @Query('limit') limit?: number,
  ) {
    return this.resultsService.getTopPerformers(examId, classId, limit || 10);
  }

  @Get('analysis/:examId/:classId/:subjectId')
  @RequirePermissions('result:view')
  @ApiOperation({ summary: 'Get subject-wise analysis for an exam and class' })
  @ApiParam({ name: 'examId', description: 'Exam ID' })
  @ApiParam({ name: 'classId', description: 'Class ID' })
  @ApiParam({ name: 'subjectId', description: 'Subject ID' })
  @ApiResponse({
    status: 200,
    description: 'Subject analysis retrieved successfully',
  })
  async getSubjectWiseAnalysis(
    @Param('examId') examId: string,
    @Param('classId') classId: string,
    @Param('subjectId') subjectId: string,
  ) {
    return this.resultsService.getSubjectWiseAnalysis(
      examId,
      classId,
      subjectId,
    );
  }

  // ————————————————————————————————————————————————————
  // Generic :id route MUST come AFTER all specific routes
  // ————————————————————————————————————————————————————

  @Get(':id')
  @RequirePermissions('result:view')
  @ApiOperation({ summary: 'Get a result by ID' })
  @ApiParam({ name: 'id', description: 'Result ID' })
  @ApiResponse({ status: 200, description: 'Result retrieved successfully' })
  @ApiResponse({ status: 404, description: 'Result not found' })
  async findById(
    @Param('id') id: string,
    @CurrentUser('school') schoolId: string,
  ) {
    return this.resultsService.findById(id, schoolId);
  }

  @Patch(':id')
  @RequirePermissions('result:update')
  @ApiOperation({ summary: 'Update a result' })
  @ApiParam({ name: 'id', description: 'Result ID' })
  @ApiResponse({ status: 200, description: 'Result updated successfully' })
  @ApiResponse({ status: 404, description: 'Result not found' })
  async update(
    @Param('id') id: string,
    @Body() updateResultDto: UpdateResultDto,
    @CurrentUser('school') schoolId: string,
  ) {
    return this.resultsService.update(id, updateResultDto, schoolId);
  }

  @Delete(':id')
  @RequirePermissions('result:delete')
  @ApiOperation({ summary: 'Delete a result' })
  @ApiParam({ name: 'id', description: 'Result ID' })
  @ApiResponse({ status: 200, description: 'Result deleted successfully' })
  @ApiResponse({ status: 404, description: 'Result not found' })
  async delete(
    @Param('id') id: string,
    @CurrentUser('school') schoolId: string,
  ) {
    return this.resultsService.delete(id, schoolId);
  }

  @Post('calculate-grades/:id')
  @RequirePermissions('result:update')
  @ApiOperation({ summary: 'Calculate grades for a result' })
  @ApiParam({ name: 'id', description: 'Result ID' })
  @ApiResponse({ status: 200, description: 'Grades calculated successfully' })
  @ApiResponse({ status: 404, description: 'Result not found' })
  async calculateGrades(@Param('id') id: string) {
    return this.resultsService.calculateGrades(id);
  }

  @Post('calculate-ranks/:examId/:classId')
  @RequirePermissions('result:update')
  @ApiOperation({ summary: 'Calculate ranks for an exam and class' })
  @ApiParam({ name: 'examId', description: 'Exam ID' })
  @ApiParam({ name: 'classId', description: 'Class ID' })
  @ApiResponse({ status: 200, description: 'Ranks calculated successfully' })
  async calculateRanks(
    @Param('examId') examId: string,
    @Param('classId') classId: string,
  ) {
    return this.resultsService.calculateRanks(examId, classId);
  }

  @Post('publish/:examId/:classId')
  @RequirePermissions('result:publish', 'exam:create_own')
  @ApiOperation({ summary: 'Publish results for an exam and class' })
  @ApiParam({ name: 'examId', description: 'Exam ID' })
  @ApiParam({ name: 'classId', description: 'Class ID' })
  @ApiResponse({ status: 200, description: 'Results published successfully' })
  @ApiResponse({ status: 404, description: 'Exam not found' })
  async publishResults(
    @Param('examId') examId: string,
    @Param('classId') classId: string,
    @CurrentUser() user: any,
  ) {
    // a teacher may publish the marks of a class test they set themselves
    if (!can(user, 'result:publish')) await assertOwnTeacherExam(this.tenants, user, examId);
    return this.resultsService.publishResults(examId, classId);
  }

  @Post('unpublish/:examId/:classId')
  @RequirePermissions('result:publish', 'exam:create_own')
  @ApiOperation({ summary: 'Unpublish results for an exam and class' })
  @ApiParam({ name: 'examId', description: 'Exam ID' })
  @ApiParam({ name: 'classId', description: 'Class ID' })
  @ApiResponse({ status: 200, description: 'Results unpublished successfully' })
  async unpublishResults(
    @Param('examId') examId: string,
    @Param('classId') classId: string,
    @CurrentUser() user: any,
  ) {
    // a teacher may publish the marks of a class test they set themselves
    if (!can(user, 'result:publish')) await assertOwnTeacherExam(this.tenants, user, examId);
    return this.resultsService.unpublishResults(examId, classId);
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  // NEW: Result Entry & Analytics Endpoints
  // ═══════════════════════════════════════════════════════════════════════════════

  @Get('entry/exams')
  @RequirePermissions('result:create')
  @ApiOperation({ summary: 'Get exams available for result entry' })
  @ApiQuery({ name: 'academicYearId', required: false, type: String })
  @ApiResponse({ status: 200, description: 'Exams retrieved successfully' })
  async getExamsForResultEntry(
    @CurrentUser('school') schoolId: string,
    @Query('academicYearId') academicYearId?: string,
    @Req() req?: Request,
  ) {
    const context = {
      schoolId: (req as any)?.user?.school,
      schoolCode: (req as any)?.user?.schoolCode,
      isTenantUser: (req as any)?.user?.isTenantUser,
    };
    return this.resultsService.getExamsForResultEntry(
      schoolId,
      academicYearId,
      context,
    );
  }

  @Get('entry/:examId/:classId/:section')
  @RequirePermissions('result:create')
  @ApiOperation({ summary: 'Get students for result entry with existing marks' })
  @ApiParam({ name: 'examId', description: 'Exam ID' })
  @ApiParam({ name: 'classId', description: 'Class ID' })
  @ApiParam({ name: 'section', description: 'Section (or "all")' })
  @ApiResponse({ status: 200, description: 'Students retrieved successfully' })
  async getStudentsForResultEntry(
    @Param('examId') examId: string,
    @Param('classId') classId: string,
    @Param('section') section: string,
    @CurrentUser('school') schoolId: string,
    @Req() req?: Request,
  ) {
    const context = {
      schoolCode: (req as any)?.user?.schoolCode,
      isTenantUser: (req as any)?.user?.isTenantUser,
    };
    return this.resultsService.getStudentsForResultEntry(
      examId,
      classId,
      section,
      schoolId,
      context,
    );
  }

  @Post('entry/bulk')
  @RequirePermissions('result:create')
  @ApiOperation({ summary: 'Bulk enter marks for students in an exam' })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        examId: { type: 'string', description: 'Exam ID' },
        classId: { type: 'string', description: 'Class ID' },
        section: { type: 'string', description: 'Section' },
        academicYearId: { type: 'string', description: 'Academic Year ID' },
        marks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              studentId: { type: 'string' },
              subjects: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    subjectId: { type: 'string' },
                    obtainedMarks: { type: 'number' },
                    componentMarks: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          name: { type: 'string' },
                          obtainedMarks: { type: 'number' },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  })
  @ApiResponse({ status: 201, description: 'Marks entered successfully' })
  async bulkEnterMarks(
    @Body()
    body: {
      examId: string;
      classId: string;
      section: string;
      academicYearId: string;
      marks: {
        studentId: string;
        subjects: {
          subjectId: string;
          obtainedMarks: number;
          componentMarks?: { name: string; obtainedMarks: number }[];
        }[];
      }[];
    },
    @CurrentUser('school') schoolId: string,
    @CurrentUser('id') userId: string,
    @Req() req?: Request,
  ) {
    const context = {
      schoolCode: (req as any)?.user?.schoolCode,
      isTenantUser: (req as any)?.user?.isTenantUser,
    };
    return this.resultsService.bulkEnterMarks(
      body.examId,
      body.classId,
      body.section,
      body.academicYearId,
      body.marks,
      schoolId,
      userId,
      context,
    );
  }

  @Get('analytics/student/:studentId')
  @RequirePermissions('result:view')
  @ApiOperation({ summary: 'Get comprehensive analytics for a student' })
  @ApiParam({ name: 'studentId', description: 'Student ID' })
  @ApiQuery({ name: 'academicYearId', required: false, type: String })
  @ApiResponse({ status: 200, description: 'Analytics retrieved successfully' })
  async getStudentComprehensiveAnalytics(
    @Param('studentId') studentId: string,
    @Query('academicYearId') academicYearId?: string,
    @Req() req?: Request,
  ) {
    const context = {
      schoolCode: (req as any)?.user?.schoolCode,
      isTenantUser: (req as any)?.user?.isTenantUser,
    };
    return this.resultsService.getStudentComprehensiveAnalytics(
      studentId,
      academicYearId,
      context,
    );
  }

  @Get('analytics/class/:examId/:classId')
  @RequirePermissions('result:view')
  @ApiOperation({ summary: 'Get class analytics for an exam' })
  @ApiParam({ name: 'examId', description: 'Exam ID' })
  @ApiParam({ name: 'classId', description: 'Class ID' })
  @ApiQuery({ name: 'section', required: false, type: String })
  @ApiResponse({ status: 200, description: 'Analytics retrieved successfully' })
  async getClassAnalytics(
    @Param('examId') examId: string,
    @Param('classId') classId: string,
    @Query('section') section?: string,
    @Req() req?: Request,
  ) {
    const context = {
      schoolCode: (req as any)?.user?.schoolCode,
      isTenantUser: (req as any)?.user?.isTenantUser,
    };
    return this.resultsService.getClassAnalytics(examId, classId, section, context);
  }
}

