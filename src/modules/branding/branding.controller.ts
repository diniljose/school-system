import { Body, Controller, Delete, Get, Param, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { BrandingService } from './branding.service';
import { UpdateBrandingDto } from './dto/update-branding.dto';
import { DEFAULT_BRANDING } from './branding.defaults';

@ApiTags('Branding')
@Controller('branding')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class BrandingController {
  constructor(private readonly branding: BrandingService) {}

  @Public()
  @Get('defaults')
  @ApiOperation({ summary: 'Default branding configuration' })
  defaults() {
    return DEFAULT_BRANDING;
  }

  @Public()
  @Get('public/:code')
  @ApiOperation({ summary: 'Public branding for a school (login page)' })
  getPublic(@Param('code') code: string) {
    return this.branding.getPublic(code);
  }

  @ApiBearerAuth()
  @Get()
  @ApiOperation({ summary: "Current school's branding & experience settings" })
  get(@CurrentUser() user: any) {
    return this.branding.getForUser(user || {});
  }

  @ApiBearerAuth()
  @Put()
  @RequirePermissions('settings:update')
  @ApiOperation({ summary: "Update current school's branding" })
  update(@CurrentUser() user: any, @Body() dto: UpdateBrandingDto) {
    return this.branding.update(user || {}, dto);
  }

  @ApiBearerAuth()
  @Delete()
  @RequirePermissions('settings:update')
  @ApiOperation({ summary: 'Reset branding to defaults' })
  reset(@CurrentUser() user: any) {
    return this.branding.reset(user || {});
  }
}
