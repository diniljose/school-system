import { Body, Controller, Get, Param, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { AppAccessService } from './app-access.service';
import { SetFamilyLoginDto } from './app-access.dto';

const code = (req: any) => req.user?.schoolCode;
const ids = (s?: string) => String(s || '').split(',').map(x => x.trim()).filter(Boolean).slice(0, 200);

@ApiTags('App access')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('app-access')
export class AppAccessController {
  constructor(private readonly svc: AppAccessService) {}

  @Get('students')
  @RequirePermissions('student:view')
  @ApiOperation({ summary: 'App login of several students: ?ids=a,b,c' })
  students(@Query('ids') q: string, @Req() req: any) { return this.svc.many(code(req), 'student', ids(q)); }

  @Get('parents')
  @RequirePermissions('parent:view')
  @ApiOperation({ summary: 'App login of several parents: ?ids=a,b,c' })
  parents(@Query('ids') q: string, @Req() req: any) { return this.svc.many(code(req), 'parent', ids(q)); }

  @Get('student/:id')
  @RequirePermissions('student:view')
  @ApiOperation({ summary: 'A student’s app login, and the email we would suggest' })
  student(@Param('id') id: string, @Req() req: any) { return this.svc.get(code(req), 'student', id); }

  @Get('parent/:id')
  @RequirePermissions('parent:view')
  @ApiOperation({ summary: 'A parent’s app login, and the email we would suggest' })
  parent(@Param('id') id: string, @Req() req: any) { return this.svc.get(code(req), 'parent', id); }

  @Put('student/:id')
  @RequirePermissions('student:update')
  @ApiOperation({ summary: 'Give a student app access, reset their password, or pause access' })
  setStudent(@Param('id') id: string, @Body() b: SetFamilyLoginDto, @Req() req: any) { return this.svc.set(code(req), 'student', id, b); }

  @Put('parent/:id')
  @RequirePermissions('parent:update')
  @ApiOperation({ summary: 'Give a parent app access, reset their password, or pause access' })
  setParent(@Param('id') id: string, @Body() b: SetFamilyLoginDto, @Req() req: any) { return this.svc.set(code(req), 'parent', id, b); }
}
