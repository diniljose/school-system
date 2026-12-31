import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, UseGuards, BadRequestException } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import { NotificationsService } from './notifications.service';
import { CreateNotificationDto } from './dto/create-notification.dto';
import { SendNotificationDto } from './dto/send-notification.dto';
import { QueryNotificationDto } from './dto/query-notification.dto';
import { PreviewAudienceDto } from './dto/audience.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';

@ApiTags('Notifications')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  // ── sending ──
  @Post()
  @RequirePermissions('notification:create')
  @ApiOperation({ summary: 'Create a message. Sent straight away unless scheduledFor is set (or sendNow=false for a draft).' })
  create(@Body() dto: CreateNotificationDto, @CurrentUser() user: any) {
    return this.notifications.create(dto, user);
  }

  @Post('audience/preview')
  @RequirePermissions('notification:create')
  @ApiOperation({ summary: 'How many people a choice of groups / classes / people would reach' })
  preview(@Body() dto: PreviewAudienceDto, @CurrentUser() user: any) {
    if (!dto?.audience || typeof dto.audience !== 'object') throw new BadRequestException('Choose who should receive it.');
    return this.notifications.preview(user, dto.audience);
  }

  @Get('scope')
  @RequirePermissions('notification:create')
  @ApiOperation({ summary: 'What the current user may send to (teachers: only their classes)' })
  scope(@CurrentUser() user: any) {
    return this.notifications.scope(user);
  }

  @Get('people')
  @RequirePermissions('notification:create')
  @ApiOperation({ summary: 'Find students, parents, teachers or staff to send to' })
  @ApiQuery({ name: 'search', required: false })
  @ApiQuery({ name: 'kind', required: false, enum: ['all', 'students', 'parents', 'teachers', 'staff'] })
  @ApiQuery({ name: 'classId', required: false })
  @ApiQuery({ name: 'limit', required: false })
  people(
    @CurrentUser() user: any,
    @Query('search') search?: string,
    @Query('kind') kind?: string,
    @Query('classId') classId?: string,
    @Query('limit') limit?: string,
  ) {
    return this.notifications.people(user, { search, kind, classId, limit: Number(limit) || undefined });
  }

  @Get()
  @RequirePermissions('notification:create')
  @ApiOperation({ summary: 'Messages the school sent (teachers see only their own)' })
  findAll(@CurrentUser() user: any, @Query() filters: QueryNotificationDto) {
    return this.notifications.findAll(user, filters);
  }

  // ── my inbox (any signed-in user) ──
  @Get('my')
  @ApiOperation({ summary: 'My inbox' })
  inbox(@CurrentUser() user: any, @Query() filters: QueryNotificationDto) {
    return this.notifications.inbox(user, filters);
  }

  @Get('my/unread-count')
  @ApiOperation({ summary: 'My unread count' })
  unread(@CurrentUser() user: any) {
    return this.notifications.unreadCount(user);
  }

  @Patch('my/mark-all-read')
  @ApiOperation({ summary: 'Mark all my messages as read' })
  markAll(@CurrentUser() user: any) {
    return this.notifications.markAllAsRead(user);
  }

  // ── one message ──
  @Get(':id')
  @ApiParam({ name: 'id' })
  @ApiOperation({ summary: 'One message (for its recipients and for the office)' })
  findById(@Param('id') id: string, @CurrentUser() user: any) {
    return this.notifications.findById(id, user);
  }

  @Patch(':id/read')
  @ApiOperation({ summary: 'Mark as read' })
  markAsRead(@Param('id') id: string, @CurrentUser() user: any) {
    return this.notifications.markAsRead(id, user);
  }

  @Get(':id/recipients')
  @RequirePermissions('notification:create')
  @ApiOperation({ summary: 'Who got it and who has read it' })
  @ApiQuery({ name: 'status', required: false, enum: ['all', 'read', 'unread'] })
  recipients(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Query('status') status?: 'all' | 'read' | 'unread',
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.notifications.recipients(id, user, status || 'all', Number(page) || 1, Number(limit) || 50);
  }

  @Post(':id/remind')
  @RequirePermissions('notification:create')
  @ApiOperation({ summary: 'Send it again to everyone who has not read it yet' })
  remind(@Param('id') id: string, @CurrentUser() user: any) {
    return this.notifications.remind(id, user);
  }

  @Post(':id/send')
  @RequirePermissions('notification:create')
  @ApiOperation({ summary: 'Send a draft or scheduled message now' })
  send(@Param('id') id: string, @Body() dto: SendNotificationDto, @CurrentUser() user: any) {
    return this.notifications.send(id, user, dto);
  }

  @Put(':id/schedule')
  @RequirePermissions('notification:create')
  schedule(@Param('id') id: string, @Body('scheduledFor') scheduledFor: string, @CurrentUser() user: any) {
    return this.notifications.schedule(id, scheduledFor, user);
  }

  @Put(':id/cancel')
  @RequirePermissions('notification:create')
  cancel(@Param('id') id: string, @CurrentUser() user: any) {
    return this.notifications.cancel(id, user);
  }

  @Get(':id/delivery-stats')
  @RequirePermissions('notification:create')
  stats(@Param('id') id: string, @CurrentUser() user: any) {
    return this.notifications.getDeliveryStats(id, user);
  }

  @Delete(':id')
  @RequirePermissions('notification:create')
  delete(@Param('id') id: string, @CurrentUser() user: any) {
    return this.notifications.delete(id, user);
  }
}
