import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { UserRole } from '../../common/enums/roles.enum';
import { TuitionService } from './tuition.service';
import { TuitionAuthGuard, TuitionOptionalAuthGuard } from './tuition-auth.guard';
import {
  TuitionCourseDto, TuitionEnrollDto, TuitionLoginDto, TuitionProfileDto, TuitionRegisterDto, TuitionReplyDto, TuitionReviewDto, TuitionSearchDto,
} from './tuition.dto';

@ApiTags('Tuition (public)')
@Controller('tuition/public')
export class TuitionPublicController {
  constructor(private readonly t: TuitionService) {}
  @Get('highlights') highlights() { return this.t.highlights(); }
  @Get('courses') courses(@Query() q: TuitionSearchDto) { return this.t.search(q); }
  @Get('courses/:id') @UseGuards(TuitionOptionalAuthGuard) course(@Param('id') id: string, @Req() req: any) { return this.t.course(id, req.tuitionUser); }
  @Get('tutors') tutors(@Query('q') q?: string, @Query('subject') subject?: string, @Query('sort') sort?: string, @Query('page') page?: string) { return this.t.tutors({ q, subject, sort, page: Number(page) || 1 }); }
  @Get('tutors/:id') tutor(@Param('id') id: string) { return this.t.tutor(id); }
}

@ApiTags('Tuition (account)')
@Controller('tuition')
export class TuitionAccountController {
  constructor(private readonly t: TuitionService) {}

  @Post('auth/register') @ApiOperation({ summary: 'Join as a tutor, student or parent' })
  register(@Body() dto: TuitionRegisterDto) { return this.t.register(dto); }

  @Post('auth/login') login(@Body() dto: TuitionLoginDto) { return this.t.login(dto.email, dto.password); }

  @Get('me') @UseGuards(TuitionAuthGuard) me(@Req() r: any) { return this.t.getMe(r.tuitionUser); }
  @Patch('me') @UseGuards(TuitionAuthGuard) saveMe(@Req() r: any, @Body() dto: TuitionProfileDto) { return this.t.updateMe(r.tuitionUser, dto); }

  // tutor
  @Get('tutor/courses') @UseGuards(TuitionAuthGuard) myCourses(@Req() r: any) { return this.t.myCourses(r.tuitionUser); }
  @Post('tutor/courses') @UseGuards(TuitionAuthGuard) createCourse(@Req() r: any, @Body() dto: TuitionCourseDto) { return this.t.createCourse(r.tuitionUser, dto); }
  @Patch('tutor/courses/:id') @UseGuards(TuitionAuthGuard) updateCourse(@Req() r: any, @Param('id') id: string, @Body() dto: TuitionCourseDto) { return this.t.updateCourse(r.tuitionUser, id, dto); }
  @Delete('tutor/courses/:id') @UseGuards(TuitionAuthGuard) deleteCourse(@Req() r: any, @Param('id') id: string) { return this.t.deleteCourse(r.tuitionUser, id); }
  @Get('tutor/enrollments') @UseGuards(TuitionAuthGuard) tutorEnrollments(@Req() r: any, @Query('status') status?: string) { return this.t.tutorEnrollments(r.tuitionUser, status); }
  @Post('tutor/enrollments/:id/:action') @UseGuards(TuitionAuthGuard)
  decide(@Req() r: any, @Param('id') id: string, @Param('action') action: string, @Body('note') note?: string) {
    if (!['accept', 'decline', 'complete', 'remove'].includes(action)) throw new BadRequestException('Unknown action');
    return this.t.decide(r.tuitionUser, id, action as any, note);
  }
  @Get('tutor/reviews') @UseGuards(TuitionAuthGuard) tutorReviews(@Req() r: any) { return this.t.tutorReviews(r.tuitionUser); }
  @Post('tutor/reviews/:id/reply') @UseGuards(TuitionAuthGuard) reply(@Req() r: any, @Param('id') id: string, @Body() dto: TuitionReplyDto) { return this.t.reply(r.tuitionUser, id, dto.reply); }

  // learner
  @Post('courses/:id/enroll') @UseGuards(TuitionAuthGuard) enroll(@Req() r: any, @Param('id') id: string, @Body() dto: TuitionEnrollDto) { return this.t.enroll(r.tuitionUser, id, dto); }
  @Post('courses/:id/review') @UseGuards(TuitionAuthGuard) review(@Req() r: any, @Param('id') id: string, @Body() dto: TuitionReviewDto) { return this.t.review(r.tuitionUser, id, dto); }
  @Get('learner/enrollments') @UseGuards(TuitionAuthGuard) learnerEnrollments(@Req() r: any) { return this.t.learnerEnrollments(r.tuitionUser); }
  @Post('learner/enrollments/:id/cancel') @UseGuards(TuitionAuthGuard) cancel(@Req() r: any, @Param('id') id: string) { return this.t.cancelEnrollment(r.tuitionUser, id); }
}

/** The software owner looks after the marketplace. */
@ApiTags('Tuition (admin)')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.PLATFORM_ADMIN)
@Controller('tuition/admin')
export class TuitionAdminController {
  constructor(private readonly t: TuitionService) {}
  @Get('stats') stats() { return this.t.adminStats(); }
  @Get('tutors') tutors(@Query('status') status?: string, @Query('q') q?: string, @Query('page') page?: string) { return this.t.adminTutors({ status, q, page: Number(page) || 1 }); }
  @Post('tutors/:id/:action')
  tutorAction(@Param('id') id: string, @Param('action') action: string, @Body('reason') reason?: string) {
    if (!['approve', 'reject', 'suspend', 'reinstate'].includes(action)) throw new BadRequestException('Unknown action');
    return this.t.adminTutorAction(id, action as any, reason);
  }
  @Get('courses') courses(@Query('q') q?: string, @Query('hidden') hidden?: string, @Query('page') page?: string) { return this.t.adminCourses({ q, hidden, page: Number(page) || 1 }); }
  @Post('courses/:id/hide') hideCourse(@Param('id') id: string, @Body('reason') reason?: string) { return this.t.adminHideCourse(id, true, reason); }
  @Post('courses/:id/unhide') unhideCourse(@Param('id') id: string) { return this.t.adminHideCourse(id, false); }
  @Get('reviews') reviews(@Query('hidden') hidden?: string, @Query('maxRating') maxRating?: string, @Query('page') page?: string) { return this.t.adminReviews({ hidden, maxRating: Number(maxRating) || undefined, page: Number(page) || 1 }); }
  @Post('reviews/:id/hide') hideReview(@Param('id') id: string, @Body('reason') reason?: string) { return this.t.adminHideReview(id, true, reason); }
  @Post('reviews/:id/unhide') unhideReview(@Param('id') id: string) { return this.t.adminHideReview(id, false); }
}
