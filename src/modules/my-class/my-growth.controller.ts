import { Body, Controller, Delete, Get, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { MyGrowthService } from './my-growth.service';
import { ACHIEVEMENT_CATEGORIES, ACHIEVEMENT_LEVELS } from '../../database/schemas/student-growth.schema';

class GoalDto {
  @IsOptional() @IsString() studentId?: string;
  @IsString() subjectId: string;
  @IsOptional() @IsNumber() @Min(1) @Max(100) target?: number | null;
}
class TickDto {
  @IsOptional() @IsString() studentId?: string;
  @IsString() key: string;
  @IsBoolean() done: boolean;
}
class AchievementDto {
  @IsString() student: string;
  @IsString() @MaxLength(120) title: string;
  @IsOptional() @IsIn(ACHIEVEMENT_CATEGORIES as unknown as string[]) category?: string;
  @IsOptional() @IsIn(ACHIEVEMENT_LEVELS as unknown as string[]) level?: string;
  @IsOptional() @IsString() @MaxLength(60) position?: string;
  @IsOptional() @IsString() date?: string;
  @IsOptional() @IsString() @MaxLength(600) description?: string;
  @IsOptional() @IsString() @MaxLength(500) certificateUrl?: string;
}

/** For the family (one shared sign-in, or the student's own): progress, goals, revision plan, achievements. */
@ApiTags('My growth')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('my-growth')
export class MyGrowthController {
  constructor(private readonly svc: MyGrowthService) {}

  @Get('progress')
  @ApiOperation({ summary: 'How the child is doing (published marks only), career fit, and goals per subject' })
  progress(@CurrentUser() user: any, @Query('studentId') studentId?: string) { return this.svc.progress(user, studentId); }

  @Put('goals')
  @ApiOperation({ summary: 'Set (or clear, with no target) a goal for one subject this year' })
  goal(@CurrentUser() user: any, @Body() b: GoalDto) { return this.svc.setGoal(user, b.studentId, b.subjectId, b.target ?? null); }

  @Get('revision')
  @ApiOperation({ summary: 'A calm revision plan for the next exam' })
  revision(@CurrentUser() user: any, @Query('studentId') studentId?: string) { return this.svc.revision(user, studentId); }

  @Put('revision/:examId')
  @ApiOperation({ summary: 'Tick a revision session done (or not)' })
  tick(@CurrentUser() user: any, @Param('examId') examId: string, @Body() b: TickDto) { return this.svc.tick(user, b.studentId, examId, b.key, b.done); }

  @Get('achievements')
  @ApiOperation({ summary: 'The child’s achievements' })
  achievements(@CurrentUser() user: any, @Query('studentId') studentId?: string) { return this.svc.familyAchievements(user, studentId); }
}

/** Staff: see a student's achievements, add one, remove one. */
@ApiTags('Achievements')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('achievements')
export class AchievementsController {
  constructor(private readonly svc: MyGrowthService) {}

  @Get('student/:id')
  @RequirePermissions('achievement:view')
  @ApiOperation({ summary: 'A student’s achievements (added by staff and found in school records)' })
  list(@Param('id') id: string, @CurrentUser('schoolCode') code: string) { return this.svc.achievements(code, id); }

  @Post()
  @RequirePermissions('achievement:create')
  @ApiOperation({ summary: 'Add an achievement for a student' })
  add(@CurrentUser() user: any, @Body() b: AchievementDto) { return this.svc.addAchievement(user, b); }

  @Delete(':id')
  @RequirePermissions('achievement:delete')
  @ApiOperation({ summary: 'Remove an achievement that staff added' })
  remove(@CurrentUser() user: any, @Param('id') id: string) { return this.svc.removeAchievement(user, id); }
}
