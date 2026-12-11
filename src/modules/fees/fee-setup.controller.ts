import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { FeeSetupService } from './fee-setup.service';
import { BulkCreateFeeStructuresDto, BulkGenerateFeesDto, CopyFeeYearDto } from './dto/fee-setup.dto';

/** One-click fee setup. Own path so it never collides with /fees/:id. */
@ApiTags('Fees')
@ApiBearerAuth()
@Controller('fee-setup')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class FeeSetupController {
  constructor(private readonly setup: FeeSetupService) {}

  @Post('structures')
  @RequirePermissions('fee:create')
  @ApiOperation({ summary: 'Create the same fee plan for many or all classes (optional per-class amounts)' })
  bulkCreate(
    @Body() dto: BulkCreateFeeStructuresDto,
    @CurrentUser('schoolCode') schoolCode: string,
    @CurrentUser('sub') userId: string,
  ) {
    return this.setup.bulkCreate(dto, schoolCode, userId);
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
  copyYear(
    @Body() dto: CopyFeeYearDto,
    @CurrentUser('schoolCode') schoolCode: string,
    @CurrentUser('sub') userId: string,
  ) {
    return this.setup.copyYear(dto, schoolCode, userId);
  }
}
