import { BadRequestException, Body, Controller, ForbiddenException, Get, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional, IsString, Matches } from 'class-validator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { BusAttendanceService, Trip, Who } from './bus-attendance.service';

class BusSettingsDto {
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsString() @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Enter the morning bus time as HH:MM, for example 07:30.' }) morning?: string;
  @IsOptional() @IsString() @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Enter the evening bus time as HH:MM, for example 15:30.' }) evening?: string;
}
class MarkDto {
  @IsIn(['morning', 'evening'], { message: 'Choose the morning or evening bus.' }) trip: Trip;
  /** null clears the mark */
  @IsOptional() @IsIn(['on', 'absent', 'parent', null], { message: 'Choose on the bus, absent or taken by family.' }) status: 'on' | 'absent' | 'parent' | null;
}
class TripDto { @IsIn(['morning', 'evening'], { message: 'Choose the morning or evening bus.' }) trip: Trip; }
class TakeDto {
  @IsIn(['morning', 'evening'], { message: 'Choose the morning or evening bus.' }) trip: Trip;
  @IsBoolean() takes: boolean;
}
class ReplyDto {
  @IsIn(['morning', 'evening'], { message: 'Choose the morning or evening bus.' }) trip: Trip;
  @IsIn(['ok', 'missing'], { message: 'Choose "I know" or "should be on the bus".' }) answer: 'ok' | 'missing';
}

const who = (u: any): Who => ({ userId: u.sub || u.id, role: u.role, schoolCode: u.schoolCode, school: u.school, permissions: u.permissions || [], profile: u.profile });
const trip = (t: any): Trip => { if (t !== 'morning' && t !== 'evening') throw new BadRequestException('Choose the morning or evening bus.'); return t; };

@ApiTags('Bus attendance')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('bus-attendance')
export class BusAttendanceController {
  constructor(private readonly svc: BusAttendanceService) {}

  @Get('settings')
  @ApiOperation({ summary: 'Is bus attendance switched on, and the morning / evening bus times (any signed-in user)' })
  async getSettings(@CurrentUser() u: any) {
    const { enabled, morning, evening } = await this.svc.settings(u.school);
    return { enabled, morning, evening };
  }

  @Put('settings')
  @RequirePermissions('settings:update')
  @ApiOperation({ summary: 'Switch bus attendance on or off and set the bus times' })
  saveSettings(@CurrentUser() u: any, @Body() dto: BusSettingsDto) { return this.svc.saveSettings(u.school, dto); }

  @Get('today')
  @RequirePermissions('bus-attendance:mark', 'bus-attendance:view')
  @ApiOperation({ summary: 'Every bus with how far today’s morning and evening marking has got' })
  today(@CurrentUser() u: any) { return this.svc.today(who(u)); }

  @Get('attention')
  @ApiOperation({ summary: 'Bus trips not marked an hour after their bus time (for the home screen). Empty for people who do not mark buses.' })
  attention(@CurrentUser() u: any) {
    const p: string[] = u.permissions || [];
    if (!p.includes('bus-attendance:mark') && !p.includes('bus-attendance:view') && !p.includes('*')) return { enabled: false, items: [] };
    return this.svc.attention(who(u));
  }

  @Get(':busId')
  @RequirePermissions('bus-attendance:mark', 'bus-attendance:view')
  @ApiOperation({ summary: 'The children on one bus for the morning or evening trip, with their marks' })
  sheet(@CurrentUser() u: any, @Param('busId') busId: string, @Query('trip') t: string, @Query('date') date?: string) {
    return this.svc.sheet(who(u), busId, trip(t), date);
  }

  @Put(':busId/students/:studentId')
  @RequirePermissions('bus-attendance:mark')
  @ApiOperation({ summary: 'Mark one child: on the bus, absent, taken by family, or clear (status null). Today only.' })
  mark(@CurrentUser() u: any, @Param('busId') busId: string, @Param('studentId') studentId: string, @Body() dto: MarkDto) {
    return this.svc.mark(who(u), busId, studentId, dto.trip, dto.status ?? null);
  }

  @Post(':busId/done')
  @RequirePermissions('bus-attendance:mark')
  @ApiOperation({ summary: 'Finish the trip: every child not marked is marked absent and their family is told' })
  done(@CurrentUser() u: any, @Param('busId') busId: string, @Body() dto: TripDto) { return this.svc.done(who(u), busId, dto.trip); }
}

/** The family's side: their children's bus today, "I'll take them myself", and answering an absent notice. */
@ApiTags('Bus attendance')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard)
@Controller('my-bus')
export class MyBusController {
  constructor(private readonly svc: BusAttendanceService) {}

  private family(u: any) {
    if (u?.role !== 'parent' && u?.role !== 'student') throw new ForbiddenException('This is for families.');
    return { ...u, userId: u.sub || u.id };
  }

  @Get()
  @ApiOperation({ summary: 'Each of my children who uses a bus, with today’s morning and evening marks' })
  mine(@CurrentUser() u: any) { return this.svc.mine(this.family(u)); }

  @Put(':studentId/take')
  @ApiOperation({ summary: 'I will take my child myself this trip (takes=true), or not any more (takes=false)' })
  take(@CurrentUser() u: any, @Param('studentId') id: string, @Body() dto: TakeDto) {
    const f = this.family(u);
    if (f.role !== 'parent') throw new ForbiddenException('Only a parent can say they will take the child.');
    return this.svc.familyTakes(f, id, dto.trip, dto.takes);
  }

  @Put(':studentId/reply')
  @ApiOperation({ summary: 'Answer an absent notice: ok = I know; missing = my child should be on the bus (alerts the school)' })
  reply(@CurrentUser() u: any, @Param('studentId') id: string, @Body() dto: ReplyDto) {
    return this.svc.reply(this.family(u), id, dto.trip, dto.answer);
  }
}
