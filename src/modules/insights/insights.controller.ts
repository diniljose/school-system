import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { InsightsService } from './insights.service';

@ApiTags('Insights')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('insights')
export class InsightsController {
  constructor(private readonly svc: InsightsService) {}

  @Get('student/:id')
  @RequirePermissions('student:view', 'result:view')
  @ApiOperation({ summary: 'Student assessment: results, strengths, habits, career paths and next steps' })
  student(@Param('id') id: string, @CurrentUser('schoolCode') code: string, @CurrentUser('role') role?: string) {
    return this.svc.student(code, id, { publishedOnly: role === 'student' || role === 'parent' });
  }

  @Get('teacher/:id')
  @RequirePermissions('teacher:view')
  @ApiOperation({ summary: 'Teaching impact: results, growth of the same students, before and after, compared with other sections' })
  teacher(@Param('id') id: string, @CurrentUser('schoolCode') code: string) {
    return this.svc.teacher(code, id);
  }
}
