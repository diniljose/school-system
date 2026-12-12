import { Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { FeeActivityService } from './fee-activity.service';

@ApiTags('Fee activity')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('fee-activity')
export class FeeActivityController {
  constructor(private readonly activity: FeeActivityService) {}

  @Get()
  @RequirePermissions('fee:view')
  @ApiOperation({ summary: 'Recent fee actions (newest first), optionally for one student' })
  list(
    @CurrentUser('schoolCode') schoolCode: string,
    @Query('studentId') studentId?: string,
    @Query('type') type?: string,
    @Query('limit') limit?: string,
    @Query('page') page?: string,
  ) {
    return this.activity.list(schoolCode, { studentId, type, limit: Number(limit) || 20, page: Number(page) || 1 });
  }

  @Get('reasons')
  @RequirePermissions('fee:view')
  @ApiOperation({ summary: 'Reasons used before, per kind, most used first' })
  reasons(@CurrentUser('schoolCode') schoolCode: string) {
    return this.activity.reasons(schoolCode);
  }

  @Post(':id/undo')
  @RequirePermissions('fee:update')
  @ApiOperation({ summary: 'Undo a payment, discount, fine, waive, special fee or plan change' })
  undo(@Param('id') id: string, @CurrentUser() user: any) {
    return this.activity.undo(user?.schoolCode, id, user);
  }
}
