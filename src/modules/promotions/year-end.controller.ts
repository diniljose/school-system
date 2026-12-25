import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsMongoId, IsOptional, IsString, MaxLength } from 'class-validator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { YearEndService, YearEndActor } from './year-end.service';

const trim = ({ value }: { value: any }) => (typeof value === 'string' ? value.trim() : value);

class YearPairQuery {
  @IsOptional() @IsMongoId() fromYear?: string;
  @IsOptional() @IsMongoId() toYear?: string;
}
class SectionQuery {
  @IsMongoId({ message: 'Choose the year that is ending' }) fromYear: string;
  @IsOptional() @IsMongoId() toYear?: string;
  @IsMongoId({ message: 'Choose a class' }) classId: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(20) section?: string;
}
class DecideDto extends SectionQuery {
  @IsOptional() @IsMongoId({ message: 'Choose the class to promote into' }) toClassId?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(20) toSection?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(500) @IsMongoId({ each: true }) keepBack?: string[];
  @IsOptional() @IsBoolean() graduate?: boolean;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(300) remarks?: string;
}
class UndoDto extends SectionQuery {
  @IsOptional() @IsArray() @ArrayMaxSize(500) @IsMongoId({ each: true }) studentIds?: string[];
}

/** Year end: promote, keep back or graduate each class section into the next school year. */
@ApiTags('Year end')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('year-end')
export class YearEndController {
  constructor(private readonly yearEnd: YearEndService) {}
  private actor(u: any): YearEndActor { return { code: u?.schoolCode, userId: u?.id || u?._id || u?.sub }; }

  @Get('years')
  @RequirePermissions('academic-year:view', 'promotion:view')
  @ApiOperation({ summary: 'Years with their stage (past, current, next) and student counts' })
  years(@CurrentUser() u: any) { return this.yearEnd.years(this.actor(u)); }

  @Get('overview')
  @RequirePermissions('promotion:view', 'academic-year:view')
  @ApiOperation({ summary: 'Every class section of the ending year and how far its year end has got' })
  overview(@Query() q: YearPairQuery, @CurrentUser() u: any) { return this.yearEnd.overview(this.actor(u), q.fromYear, q.toYear); }

  @Get('section')
  @RequirePermissions('promotion:view')
  section(@Query() q: SectionQuery, @CurrentUser() u: any) { return this.yearEnd.section(this.actor(u), q); }

  @Post('section')
  @RequirePermissions('promotion:create', 'promotion:execute')
  @ApiOperation({ summary: 'Promote a section into next year (keep some back, or graduate the last class)' })
  decide(@Body() dto: DecideDto, @CurrentUser() u: any) { return this.yearEnd.decide(this.actor(u), dto); }

  @Post('section/undo')
  @RequirePermissions('promotion:create', 'promotion:execute')
  @ApiOperation({ summary: 'Undo a section’s year-end decisions while the new year has not started' })
  undo(@Body() dto: UndoDto, @CurrentUser() u: any) { return this.yearEnd.undo(this.actor(u), dto); }

  @Get('student/:id')
  @RequirePermissions('student:view')
  @ApiOperation({ summary: 'A student’s school journey, year by year' })
  journey(@Param('id') id: string, @CurrentUser() u: any) { return this.yearEnd.journey(this.actor(u), id); }
}
