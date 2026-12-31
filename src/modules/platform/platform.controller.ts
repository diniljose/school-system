import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { UserRole } from '../../common/enums/roles.enum';
import { PlatformService } from './platform.service';
import { SchoolsService } from '../schools/schools.service';

/** Home page data and price calculator: open to everyone. */
@ApiTags('Platform (public)')
@Controller('public/platform')
export class PlatformPublicController {
  constructor(private readonly platform: PlatformService) {}

  @Get()
  @ApiOperation({ summary: 'Brand, products, modules, plans and FAQ for the home page' })
  catalog() { return this.platform.publicCatalog(); }

  @Post('quote')
  @ApiOperation({ summary: 'Price of a plan or a custom pick of modules' })
  quote(@Body() body: any) {
    return this.platform.quote({ planKey: typeof body?.planKey === 'string' ? body.planKey : null, modules: Array.isArray(body?.modules) ? body.modules : [], billingCycle: body?.billingCycle, students: body?.students });
  }
}

/** A signed-in school's own plan. */
@ApiTags('Platform (school)')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('platform/my-plan')
export class PlatformSchoolController {
  constructor(private readonly platform: PlatformService) {}

  @Get()
  @ApiOperation({ summary: 'My school plan, modules, trial and invoices' })
  myPlan(@CurrentUser() user: any) {
    if (!user?.schoolCode) throw new BadRequestException('Only school users have a plan.');
    return this.platform.myPlan(user.schoolCode);
  }
}

/** The software owner's control room. */
@ApiTags('Platform (admin)')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.PLATFORM_ADMIN)
@Controller('platform')
export class PlatformAdminController {
  constructor(private readonly platform: PlatformService, private readonly schoolsService: SchoolsService) {}

  @Post('schools/:id/approve')
  @ApiOperation({ summary: 'Approve a waiting school with its plan, modules, trial and currency' })
  approve(@Param('id') id: string, @Body() body: any, @CurrentUser() user: any) {
    return this.platform.approveWithPlan(id, user?.id || user?.sub, body || {}, (a, b, c) => this.schoolsService.approveSchool(a, b, c));
  }

  @Post('schools/:id/reject')
  reject(@Param('id') id: string, @Body('reason') reason: string, @CurrentUser() user: any) {
    if (!String(reason || '').trim()) throw new BadRequestException('Please give a reason so the school knows why.');
    return this.schoolsService.rejectSchool(id, user?.id || user?.sub, String(reason).trim().slice(0, 500));
  }

  @Post('schools/:id/suspend')
  suspend(@Param('id') id: string, @Body('reason') reason?: string) { return this.schoolsService.suspendSchool(id, reason); }

  @Post('schools/:id/reactivate')
  reactivate(@Param('id') id: string) { return this.schoolsService.reactivateSchool(id); }

  @Get('overview') overview() { return this.platform.overview(); }

  @Get('settings') settings() { return this.platform.getSettings(); }
  @Patch('settings') saveSettings(@Body() body: any) { return this.platform.updateSettings(body); }

  @Get('modules') modules() { return this.platform.listModules(); }
  @Patch('modules/:key') saveModule(@Param('key') key: string, @Body() body: any) { return this.platform.updateModule(key, body || {}); }

  @Get('plans') plans() { return this.platform.listPlans(); }
  @Post('plans') createPlan(@Body() body: any) { return this.platform.createPlan(body || {}); }
  @Patch('plans/:key') savePlan(@Param('key') key: string, @Body() body: any) { return this.platform.updatePlan(key, body || {}); }
  @Delete('plans/:key') deletePlan(@Param('key') key: string) { return this.platform.deletePlan(key); }

  @Get('schools')
  schools(@Query('search') search?: string, @Query('status') status?: string, @Query('planStatus') planStatus?: string, @Query('page') page?: string, @Query('limit') limit?: string) {
    return this.platform.schools({ search, status, planStatus, page: Number(page) || 1, limit: Number(limit) || 25 });
  }
  @Get('schools/:id') school(@Param('id') id: string) { return this.platform.school(id); }
  @Patch('schools/:id/plan') saveSchoolPlan(@Param('id') id: string, @Body() body: any) { return this.platform.updateSchoolPlan(id, body || {}); }
  @Post('schools/:id/bill') billNow(@Param('id') id: string) { return this.platform.billSchoolNow(id); }

  @Get('invoices')
  invoices(@Query('status') status?: string, @Query('school') school?: string, @Query('search') search?: string, @Query('page') page?: string, @Query('limit') limit?: string) {
    return this.platform.listInvoices({ status, school, search, page: Number(page) || 1, limit: Number(limit) || 25 });
  }
  @Post('invoices/:id/paid') paid(@Param('id') id: string, @Body() body: any) { return this.platform.markInvoice(id, 'paid', body || {}); }
  @Post('invoices/:id/void') voidInv(@Param('id') id: string, @Body() body: any) { return this.platform.markInvoice(id, 'void', body || {}); }
  @Post('invoices/:id/unpaid') unpaid(@Param('id') id: string) { return this.platform.markInvoice(id, 'due'); }

  @Post('billing/run')
  @ApiOperation({ summary: 'Run billing now (it also runs by itself every night)' })
  run() { return this.platform.runBilling(); }
}
