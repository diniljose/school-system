import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { MyClassService } from './my-class.service';

@ApiTags('My class')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('my-class')
export class MyClassController {
  constructor(private readonly svc: MyClassService) {}

  @Get()
  @ApiOperation({ summary: 'For a student (or a parent, for one child): their class teacher, subjects with teachers, timetable and exams' })
  @ApiQuery({ name: 'studentId', required: false, description: 'Parents: which child (defaults to the first)' })
  get(@CurrentUser() user: any, @Query('studentId') studentId?: string) {
    return this.svc.get(user, studentId);
  }
}
