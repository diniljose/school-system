import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { FeeSetupService } from './fee-setup.service';
import { FeeActivityService } from './fee-activity.service';
import { BulkCreateFeeStructuresDto, BulkGenerateFeesDto, CopyFeeYearDto } from './dto/fee-setup.dto';

/** One-click fee setup. Own path so it never collides with /fees/:id. */
@ApiTags('Fees')
@ApiBearerAuth()
@Controller('fee-setup')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class FeeSetupController {
  constructor(private readonly setup: FeeSetupService, private readonly activity: FeeActivityService) {}

  @Post('structures')
  @RequirePermissions('fee:create')
  @ApiOperation({ summary: 'Create the same fee plan for many or all classes (optional per-class amounts)' })
  async bulkCreate(@Body() dto: BulkCreateFeeStructuresDto, @CurrentUser() user: any) {
    const r: any = await this.setup.bulkCreate(dto, user?.schoolCode, user?.sub);
    const changed = (r.created || 0) + (r.updated || 0);
    if (changed) {
      const names = (r.results || []).filter((x: any) => x.action === 'created' || x.action === 'updated').map((x: any) => x.className);
      await this.activity.record(user?.schoolCode, user, {
        type: 'plan_create', title: `${r.updated && !r.created ? 'Replaced' : 'Created'} fee plan for ${changed} class${changed === 1 ? '' : 'es'}`,
        detail: `${dto.billingCycle} · ${names.slice(0, 8).join(', ')}${names.length > 8 ? ' …' : ''}${r.feesGenerated ? ` · ${r.feesGenerated} bills added` : ''}`,
        studentLabel: names.length === 1 ? names[0] : `${names.length} classes`,
      });
    }
    return r;
  }

  @Post('generate')
  @RequirePermissions('fee:create')
  @ApiOperation({ summary: 'Generate fees for many plans in one click (this period, whole year or a chosen period)' })
  bulkGenerate(
    @Body() dto: BulkGenerateFeesDto,
    @CurrentUser('schoolCode') schoolCode: string,
    @CurrentUser('sub') userId: string,
  ) {
    return this.setup.bulkGenerate(dto, schoolCode, userId);
  }

  @Post('copy-year')
  @RequirePermissions('fee:create')
  @ApiOperation({ summary: "Copy all of one academic year's fee plans into another, with an optional % increase" })
  async copyYear(@Body() dto: CopyFeeYearDto, @CurrentUser() user: any) {
    const r: any = await this.setup.copyYear(dto, user?.schoolCode, user?.sub);
    if (r.created || r.updated) {
      await this.activity.record(user?.schoolCode, user, {
        type: 'copy_year', title: `Copied ${r.created + (r.updated || 0)} fee plans to ${r.to}`,
        detail: `from ${r.from}${dto.increasePercent ? ` · ${dto.increasePercent > 0 ? '+' : ''}${dto.increasePercent}%` : ''}`,
        studentLabel: 'All classes',
      });
    }
    return r;
  }
}
