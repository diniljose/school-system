import { Body, Controller, Get, Param, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsMongoId, IsOptional, IsString, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { SchoolStructureService } from './school-structure.service';

export class YearQueryDto {
  @IsOptional() @IsMongoId() academicYearId?: string;
}

export class TeachersOverviewQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
  @IsOptional() @IsString() @MaxLength(80) search?: string;
  @IsOptional() @IsString() @MaxLength(80) department?: string;
  @IsOptional() @IsMongoId() subjectId?: string;
  @IsOptional() @IsMongoId() classId?: string;
  @IsOptional() @IsIn(['class_teacher', 'subject_only', 'unassigned', '']) role?: string;
  @IsOptional() @IsIn(['active', 'inactive', 'all']) status?: string;
  @IsOptional() @IsIn(['name', 'reach', 'classes', 'newest', 'department']) sortBy?: string;
  @IsOptional() @IsIn(['asc', 'desc']) sortOrder?: string;
  @IsOptional() @IsMongoId() academicYearId?: string;
}

export class SetTeacherDto {
  /** null clears the role */
  @Transform(({ obj }) => (obj.teacherId === '' ? null : obj.teacherId))
  @ValidateIf((o) => o.teacherId !== null && o.teacherId !== undefined)
  @IsMongoId()
  teacherId: string | null;

  @IsOptional() @IsMongoId() academicYearId?: string;
}

const ctx = (req: any) => ({ code: req.user?.schoolCode as string, userId: String(req.user?.sub || req.user?._id || req.user?.id || '') });

@ApiTags('School structure')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('structure')
export class SchoolStructureController {
  constructor(private readonly svc: SchoolStructureService) {}

  @Get('classes')
  // any staff who work with students, fees or attendance need the class names (students and parents are stopped by the family check)
  @RequirePermissions('class:view', 'student:view', 'fee:view', 'attendance:view')
  @ApiOperation({ summary: 'Every class and section with students, seats, class teacher and subject teachers' })
  classes(@Query() q: YearQueryDto, @Req() req: any) {
    return this.svc.classesOverview(ctx(req).code, q.academicYearId);
  }

  @Put('classes/:classId/sections/:section/class-teacher')
  @RequirePermissions('class:update')
  @ApiOperation({ summary: 'Set (or clear) the class teacher of a section. Use "_" for a class without sections.' })
  setClassTeacher(@Param('classId') classId: string, @Param('section') section: string, @Body() body: SetTeacherDto, @Req() req: any) {
    const c = ctx(req);
    return this.svc.setClassTeacher(c.code, c.userId, classId, section, body.teacherId ?? null, body.academicYearId);
  }

  @Put('classes/:classId/sections/:section/subjects/:subjectId')
  @RequirePermissions('class:update')
  @ApiOperation({ summary: 'Set (or clear) who teaches a subject in a section' })
  setSubjectTeacher(@Param('classId') classId: string, @Param('section') section: string, @Param('subjectId') subjectId: string, @Body() body: SetTeacherDto, @Req() req: any) {
    return this.svc.setSubjectTeacher(ctx(req).code, classId, section, subjectId, body.teacherId ?? null, body.academicYearId);
  }

  @Get('teachers')
  @RequirePermissions('teacher:view')
  @ApiOperation({ summary: 'Teachers with what they are responsible for and how many students that reaches' })
  teachers(@Query() q: TeachersOverviewQueryDto, @Req() req: any) {
    return this.svc.teachersOverview(ctx(req).code, q);
  }

  @Get('students/:id/access')
  @RequirePermissions('student:view')
  @ApiOperation({ summary: 'Who can see this student, and why' })
  studentAccess(@Param('id') id: string, @Query() q: YearQueryDto, @Req() req: any) {
    return this.svc.studentAccess(ctx(req).code, id, q.academicYearId);
  }
}
