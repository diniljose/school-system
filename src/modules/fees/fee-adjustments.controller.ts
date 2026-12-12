import { UseGuards, Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { FeeAdjustmentsService } from './fee-adjustments.service';
import { FeeActivityService } from './fee-activity.service';
import { CreateFeeAdjustmentDto, QueryFeeAdjustmentDto, UpdateFeeAdjustmentDto } from './dto/fee-adjustment.dto';

@ApiTags('Fee adjustments')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('fee-adjustments')
export class FeeAdjustmentsController {
  constructor(private readonly service: FeeAdjustmentsService, private readonly activity: FeeActivityService) {}

  private static describe(a: any): string {
    if (a.kind === 'waiver') return 'pays nothing';
    const v = a.valueType === 'percent' ? `${a.value}%` : `${a.value}`;
    return `${a.kind === 'extra' ? '+' : '−'}${v}${a.valueType === 'percent' ? '' : ' (amount)'} · ${a.feeHeads?.length ? a.feeHeads.join(', ') : 'all fees'}`;
  }
  private static kindName(k: string) { return k === 'waiver' ? 'waiver' : k === 'extra' ? 'extra charge' : 'discount'; }

  @Get()
  @RequirePermissions('fee:view')
  @ApiOperation({ summary: 'List student discounts, waivers and extra charges' })
  list(@Query() q: QueryFeeAdjustmentDto, @CurrentUser('schoolCode') schoolCode: string) {
    return this.service.list(schoolCode, q);
  }

  @Post()
  @RequirePermissions('fee:update')
  @ApiOperation({ summary: 'Add a discount / waiver / extra charge for one or many students' })
  async create(@Body() dto: CreateFeeAdjustmentDto, @CurrentUser() user: any) {
    const r: any = await this.service.create(user?.schoolCode, dto, user?.sub);
    const one = r.created === 1;
    const act = await this.activity.record(user?.schoolCode, user, {
      type: 'adj_create', title: `Added ${FeeAdjustmentsController.kindName(dto.kind)}: ${dto.label}`,
      detail: FeeAdjustmentsController.describe(dto),
      studentId: one ? r.studentIds?.[0] : undefined, studentLabel: one ? undefined : `${r.created} students`,
      undo: { kind: 'adj_create', ids: r.ids },
    });
    return { ...r, activityId: act?._id };
  }

  @Patch(':id')
  @RequirePermissions('fee:update')
  async update(@Param('id') id: string, @Body() dto: UpdateFeeAdjustmentDto, @CurrentUser() user: any) {
    const before: any = await this.service.get(user?.schoolCode, id);
    const r: any = await this.service.update(user?.schoolCode, id, dto);
    const keep = ['kind', 'valueType', 'value', 'feeHeads', 'label', 'repeat', 'startDate', 'endDate', 'isActive', 'note'];
    const act = before && await this.activity.record(user?.schoolCode, user, {
      type: 'adj_update', title: `Changed ${FeeAdjustmentsController.kindName(r.adjustment?.kind)}: ${r.adjustment?.label}`,
      detail: `${FeeAdjustmentsController.describe(before)} → ${FeeAdjustmentsController.describe(r.adjustment || {})}`,
      studentId: before.student,
      undo: { kind: 'adj_update', id, before: Object.fromEntries(keep.map(k => [k, before[k] ?? null])) },
    });
    return { ...r, activityId: act?._id };
  }

  @Delete(':id')
  @RequirePermissions('fee:update')
  @ApiOperation({ summary: 'Stop a rule (unpaid bills are recalculated; paid bills stay as they are)' })
  async stop(@Param('id') id: string, @CurrentUser() user: any) {
    const r: any = await this.service.stop(user?.schoolCode, id);
    const act = await this.activity.record(user?.schoolCode, user, {
      type: 'adj_stop', title: `Stopped ${FeeAdjustmentsController.kindName(r.adjustment?.kind)}: ${r.adjustment?.label}`,
      studentId: r.adjustment?.student, undo: { kind: 'adj_stop', id },
    });
    return { ...r, activityId: act?._id };
  }
}
