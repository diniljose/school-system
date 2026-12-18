import { Body, Controller, Get, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsEmail, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { StaffService, Caller } from './staff.service';

const PASSWORD = /^(?=.*[A-Za-z])(?=.*\d).{8,64}$/;

export class StaffQueryDto {
  @IsOptional() @IsString() @MaxLength(80) search?: string;
  @IsOptional() @IsIn(['management', 'teaching', 'office', 'support', '']) category?: string;
  @IsOptional() @IsIn(['active', 'inactive', 'all']) status?: string;
  @IsOptional() @IsIn(['yes', 'no', '']) login?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
}

export class LoginDto {
  @IsEmail() email: string;
  @Matches(PASSWORD, { message: 'Password needs at least 8 characters with a letter and a number' }) password: string;
  @IsString() @MaxLength(60) roleCode: string;
}

export class CreateStaffDto {
  @IsString() @MinLength(1) @MaxLength(60) firstName: string;
  @IsOptional() @IsString() @MaxLength(60) lastName?: string;
  @IsOptional() @IsString() @MaxLength(30) phone?: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @IsIn(['male', 'female', 'other']) gender?: string;
  @IsIn(['management', 'office', 'support']) category: string;
  @IsOptional() @IsString() @MaxLength(80) designation?: string;
  @IsOptional() @IsString() @MaxLength(80) department?: string;
  @IsOptional() @IsDateString() joiningDate?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
  @IsOptional() @ValidateNested() @Type(() => LoginDto) login?: LoginDto;
}

export class UpdateStaffDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(60) firstName?: string;
  @IsOptional() @IsString() @MaxLength(60) lastName?: string;
  @IsOptional() @IsString() @MaxLength(30) phone?: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @IsIn(['male', 'female', 'other']) gender?: string;
  @IsOptional() @IsIn(['management', 'office', 'support']) category?: string;
  @IsOptional() @IsString() @MaxLength(80) designation?: string;
  @IsOptional() @IsString() @MaxLength(80) department?: string;
  @IsOptional() @IsString() joiningDate?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class SetLoginDto {
  @IsOptional() @IsString() @MaxLength(60) roleCode?: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @Matches(PASSWORD, { message: 'Password needs at least 8 characters with a letter and a number' }) password?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

const caller = (req: any): Caller => ({ code: req.user?.schoolCode, userId: String(req.user?.id || req.user?.sub || ''), permissions: req.user?.permissions || [] });

@ApiTags('Staff')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('staff')
export class StaffController {
  constructor(private readonly svc: StaffService) {}

  @Get()
  @RequirePermissions('user:view')
  @ApiOperation({ summary: 'Everyone who works at the school: management, teachers, office and support staff' })
  list(@Query() q: StaffQueryDto, @Req() req: any) { return this.svc.list(caller(req).code, q); }

  @Get('roles')
  @RequirePermissions('user:view')
  @ApiOperation({ summary: 'Roles a staff member can be given, with what each one allows' })
  roles(@Req() req: any) { return this.svc.roles(caller(req).code); }

  @Post()
  @RequirePermissions('user:create')
  @ApiOperation({ summary: 'Add a management, office or support staff member (optionally with app access)' })
  create(@Body() b: CreateStaffDto, @Req() req: any) { return this.svc.create(caller(req), b); }

  @Patch(':id')
  @RequirePermissions('user:update')
  @ApiOperation({ summary: 'Change a staff member’s details, or mark them as no longer working here' })
  update(@Param('id') id: string, @Body() b: UpdateStaffDto, @Req() req: any) { return this.svc.update(caller(req), id, b); }

  @Put(':kind/:id/login')
  @RequirePermissions('user:update')
  @ApiOperation({ summary: 'Give app access, change the role, reset the password, or pause access. kind = staff | account' })
  setLogin(@Param('kind') kind: string, @Param('id') id: string, @Body() b: SetLoginDto, @Req() req: any) { return this.svc.setLogin(caller(req), kind, id, b); }
}
