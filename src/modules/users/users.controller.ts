import { IsOptional, IsString, MinLength, MaxLength } from 'class-validator';
import { IsOptionalPhone } from '../../common/validators/phone';
import { friendlyValidationErrors } from '../../common/pipes/friendly-validation';
import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
  Req,
  ParseArrayPipe,
  ForbiddenException,
} from '@nestjs/common';
import { Request } from 'express';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiQuery,
} from '@nestjs/swagger';
import { UsersService } from './users.service';

/** Never send password hashes or reset tokens back to the browser. */
function withoutSecrets(u: any) {
  const o = u?.toObject ? u.toObject() : { ...u };
  delete o.password; delete o.passwordResetToken; delete o.passwordResetExpires;
  return o;
}
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { QueryUserDto } from './dto/query-user.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { UserRole } from '../../common/enums/roles.enum';

/** who may hand out which roles: nobody gives a role above their own */
const RANK: Record<string, number> = { platform_admin: 100, principal: 50, vice_principal: 40 };
const rank = (r?: string) => RANK[String(r || '')] ?? 10;

/**
 * A school user can never create or edit a platform owner, give a role above their own,
 * or hand out permissions they do not have themselves (and never '*').
 */
function checkAssignable(req: Request, opts: { role?: string; permissions?: string[]; targetRole?: string }) {
  const me: any = (req as any).user || {};
  const myRole = String(me.role || '');
  if (myRole === UserRole.PLATFORM_ADMIN) return;
  if (opts.targetRole === UserRole.PLATFORM_ADMIN) throw new ForbiddenException('Only the platform owner can change this account.');
  if (opts.role !== undefined && opts.role !== null) {
    if (opts.role === UserRole.PLATFORM_ADMIN) throw new ForbiddenException('Only the platform owner can create platform owner accounts.');
    if (rank(opts.role) > rank(myRole)) throw new ForbiddenException('You cannot give someone a role above your own.');
  }
  if (Array.isArray(opts.permissions) && opts.permissions.length) {
    const mine = new Set<string>((me.permissions || []).map(String));
    const extra = opts.permissions.filter(p => p === '*' || !(mine.has('*') || mine.has(p)));
    if (extra.length) throw new ForbiddenException(`You cannot give permissions you do not have: ${extra.slice(0, 5).join(', ')}`);
  }
}

export class UpdateMyProfileDto {
  @IsOptional() @IsString() @MinLength(1, { message: 'First name cannot be empty' }) @MaxLength(50) firstName?: string;
  @IsOptional() @IsString() @MaxLength(50) lastName?: string;
  @IsOptionalPhone() phone?: string;
}

@ApiTags('Users')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Post()
  @RequirePermissions('user:create')
  @ApiOperation({ summary: 'Create a new user' })
  @ApiResponse({ status: 201, description: 'User created successfully' })
  @ApiResponse({ status: 400, description: 'Bad request' })
  @ApiResponse({ status: 409, description: 'User already exists' })
  async create(@Body() createUserDto: CreateUserDto, @Req() req: Request) {
    checkAssignable(req, { role: createUserDto.role, permissions: createUserDto.permissions });
    const user = await this.usersService.create(createUserDto, {
      schoolCode: (req as any).user?.schoolCode,
      isTenantUser: (req as any).user?.isTenantUser,
    });
    return withoutSecrets(user);
  }

  @Post('bulk')
  @RequirePermissions('user:create')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Bulk create users' })
  @ApiResponse({ status: 200, description: 'Bulk creation completed' })
  @ApiResponse({ status: 400, description: 'Bad request' })
  async bulkCreate(@Body(new ParseArrayPipe({ items: CreateUserDto, whitelist: true, forbidNonWhitelisted: true, exceptionFactory: friendlyValidationErrors })) createUsersDto: CreateUserDto[], @Req() req: Request) {
    for (const u of createUsersDto) checkAssignable(req, { role: u.role, permissions: u.permissions });
    return this.usersService.bulkCreate(createUsersDto, {
      schoolCode: (req as any).user?.schoolCode,
      isTenantUser: (req as any).user?.isTenantUser,
    });
  }

  @Get()
  @RequirePermissions('user:view')
  @ApiOperation({ summary: 'Get all users with pagination and filters' })
  @ApiResponse({ status: 200, description: 'Users retrieved successfully' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'role', required: false, enum: UserRole })
  @ApiQuery({ name: 'school', required: false, type: String })
  @ApiQuery({ name: 'isActive', required: false, type: Boolean })
  @ApiQuery({ name: 'sortBy', required: false, type: String })
  @ApiQuery({ name: 'sortOrder', required: false, enum: ['asc', 'desc'] })
  async findAll(@Query() query: QueryUserDto, @Req() req: Request) {
    return this.usersService.findAll(query, {
      schoolCode: (req as any).user?.schoolCode,
      isTenantUser: (req as any).user?.isTenantUser,
    });
  }

  @Get(':id')
  @RequirePermissions('user:view')
  @ApiOperation({ summary: 'Get user by ID' })
  @ApiResponse({ status: 200, description: 'User retrieved successfully' })
  @ApiResponse({ status: 404, description: 'User not found' })
  async findOne(@Param('id') id: string, @Req() req: Request) {
    return this.usersService.findById(id, {
      schoolCode: (req as any).user?.schoolCode,
      isTenantUser: (req as any).user?.isTenantUser,
    });
  }

  /** anyone signed in may change their own name and phone (not their sign-in email, role or rights) */
  @Patch('profile')
  @ApiOperation({ summary: 'Update my own name and phone' })
  async updateMyProfile(@Body() dto: UpdateMyProfileDto, @Req() req: Request) {
    const me: any = (req as any).user || {};
    const id = String(me.userId || me.sub || me.id || me._id || '');
    if (!id) throw new ForbiddenException('Sign in again to change your profile.');
    return this.usersService.updateMyProfile(id, dto, { schoolCode: me.schoolCode, isTenantUser: me.isTenantUser });
  }

  @Patch(':id')
  @RequirePermissions('user:update')
  @ApiOperation({ summary: 'Update user by ID' })
  @ApiResponse({ status: 200, description: 'User updated successfully' })
  @ApiResponse({ status: 404, description: 'User not found' })
  async update(@Param('id') id: string, @Body() updateUserDto: UpdateUserDto, @Req() req: Request) {
    const target: any = await this.usersService.findById(id, { schoolCode: (req as any).user?.schoolCode, isTenantUser: (req as any).user?.isTenantUser }).catch(() => null);
    checkAssignable(req, { role: (updateUserDto as any).role, permissions: (updateUserDto as any).permissions, targetRole: target?.role });
    if (target && String(target._id) === String((req as any).user?.userId || (req as any).user?.sub || (req as any).user?._id) && (updateUserDto as any).role && (updateUserDto as any).role !== target.role) {
      throw new ForbiddenException('You cannot change your own role.');
    }
    return this.usersService.update(id, updateUserDto, {
      schoolCode: (req as any).user?.schoolCode,
      isTenantUser: (req as any).user?.isTenantUser,
    });
  }

  @Patch(':id/role')
  @RequirePermissions('user:update')
  @ApiOperation({ summary: 'Update user role' })
  @ApiResponse({ status: 200, description: 'User role updated successfully' })
  @ApiResponse({ status: 404, description: 'User not found' })
  async updateRole(@Param('id') id: string, @Body('role') role: UserRole, @Req() req: Request) {
    if (!Object.values(UserRole).includes(role)) throw new ForbiddenException('Choose a valid role.');
    const target: any = await this.usersService.findById(id, { schoolCode: (req as any).user?.schoolCode, isTenantUser: (req as any).user?.isTenantUser }).catch(() => null);
    checkAssignable(req, { role, targetRole: target?.role });
    return this.usersService.updateRole(id, role, {
      schoolCode: (req as any).user?.schoolCode,
      isTenantUser: (req as any).user?.isTenantUser,
    });
  }

  @Patch(':id/permissions')
  @RequirePermissions('user:update')
  @ApiOperation({ summary: 'Update user permissions' })
  @ApiResponse({
    status: 200,
    description: 'User permissions updated successfully',
  })
  @ApiResponse({ status: 404, description: 'User not found' })
  async updatePermissions(
    @Param('id') id: string,
    @Body('permissions') permissions: string[],
    @Req() req: Request,
  ) {
    if (!Array.isArray(permissions) || permissions.some(p => typeof p !== 'string')) throw new ForbiddenException('Permissions must be a list of names.');
    const target: any = await this.usersService.findById(id, { schoolCode: (req as any).user?.schoolCode, isTenantUser: (req as any).user?.isTenantUser }).catch(() => null);
    checkAssignable(req, { permissions, targetRole: target?.role });
    return this.usersService.updatePermissions(id, permissions, {
      schoolCode: (req as any).user?.schoolCode,
      isTenantUser: (req as any).user?.isTenantUser,
    });
  }

  @Delete(':id')
  @RequirePermissions('user:delete')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Soft delete user by ID' })
  @ApiResponse({ status: 204, description: 'User deleted successfully' })
  @ApiResponse({ status: 404, description: 'User not found' })
  async remove(@Param('id') id: string, @Req() req: Request) {
    const me: any = (req as any).user || {};
    if (String(id) === String(me.sub || me.id)) throw new ForbiddenException('You cannot delete your own account.');
    const target: any = await this.usersService.findById(id, { schoolCode: me.schoolCode, isTenantUser: me.isTenantUser }).catch(() => null);
    checkAssignable(req, { targetRole: target?.role, role: target?.role });
    return this.usersService.remove(id, {
      schoolCode: (req as any).user?.schoolCode,
      isTenantUser: (req as any).user?.isTenantUser,
    });
  }
}

