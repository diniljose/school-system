import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags, OmitType, PartialType } from '@nestjs/swagger';
import { TransfersService, TransferActor } from './transfers.service';
import { CancelTransferDto, CompleteTransferDto, CreateTransferDto, QueryTransfersDto } from './dto/transfer.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';

class UpdateTransferDto extends PartialType(OmitType(CreateTransferDto, ['studentId'] as const)) {}

/**
 * Transfers: a student leaving for another school.
 * start (pending, still in class) → complete (leaves class, certificate number) or cancel.
 */
@ApiTags('Transfers')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('transfers')
export class TransfersController {
  constructor(private readonly transfers: TransfersService) {}

  private actor(u: any): TransferActor {
    return { code: u?.schoolCode, schoolId: u?.school, userId: u?.id || u?._id || u?.sub };
  }

  @Get()
  @RequirePermissions('transfer:view')
  @ApiOperation({ summary: 'List transfers with counts by status' })
  list(@Query() q: QueryTransfersDto, @CurrentUser() u: any) {
    return this.transfers.findAll(q, this.actor(u));
  }

  @Post()
  @RequirePermissions('transfer:create')
  @ApiOperation({ summary: 'Start a transfer (student stays in class until it is completed)' })
  create(@Body() dto: CreateTransferDto, @CurrentUser() u: any) {
    return this.transfers.create(dto, this.actor(u));
  }

  @Get(':id')
  @RequirePermissions('transfer:view')
  one(@Param('id') id: string, @CurrentUser() u: any) {
    return this.transfers.findOne(id, this.actor(u));
  }

  @Patch(':id')
  @RequirePermissions('transfer:update')
  @ApiOperation({ summary: 'Change a waiting transfer' })
  update(@Param('id') id: string, @Body() dto: UpdateTransferDto, @CurrentUser() u: any) {
    return this.transfers.update(id, dto, this.actor(u));
  }

  @Post(':id/complete')
  @RequirePermissions('transfer:update', 'transfer:approve')
  @ApiOperation({ summary: 'Complete: the student leaves and the certificate number is issued' })
  complete(@Param('id') id: string, @Body() dto: CompleteTransferDto, @CurrentUser() u: any) {
    return this.transfers.complete(id, dto, this.actor(u));
  }

  @Post(':id/cancel')
  @RequirePermissions('transfer:update')
  cancel(@Param('id') id: string, @Body() dto: CancelTransferDto, @CurrentUser() u: any) {
    return this.transfers.cancel(id, dto, this.actor(u));
  }

  @Get(':id/certificate')
  @RequirePermissions('transfer:view')
  @ApiOperation({ summary: 'Details printed on the transfer certificate' })
  certificate(@Param('id') id: string, @CurrentUser() u: any) {
    return this.transfers.certificate(id, this.actor(u));
  }
}
