import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { ParentsService } from './parents.service';
import { CreateParentDto } from './dto/create-parent.dto';
import { UpdateParentDto } from './dto/update-parent.dto';
import { QueryParentDto } from './dto/query-parent.dto';
import { LinkChildDto } from './dto/link-child.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';

@ApiTags('Parents')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('parents')
export class ParentsController {
  constructor(private readonly parentsService: ParentsService) {}

  @Post()
  @RequirePermissions('parent:create')
  @ApiOperation({ summary: 'Add a parent, optionally linked to students (studentIds)' })
  create(@Body() dto: CreateParentDto, @CurrentUser('school') schoolId: string, @CurrentUser('schoolCode') code: string) {
    return this.parentsService.create(dto, schoolId, code);
  }

  @Get()
  @RequirePermissions('parent:view')
  @ApiOperation({ summary: 'Parents with their children (class and section). Search also matches a child’s name.' })
  findAll(@Query() q: QueryParentDto, @CurrentUser('school') schoolId: string, @CurrentUser('schoolCode') code: string) {
    return this.parentsService.findAll(schoolId, q, code);
  }

  @Get('from-guardians')
  @RequirePermissions('parent:view')
  @ApiOperation({ summary: 'How many students have guardian details but no linked parent yet' })
  guardiansWaiting(@CurrentUser('school') schoolId: string, @CurrentUser('schoolCode') code: string) {
    return this.parentsService.fromGuardians(schoolId, code, true);
  }

  @Post('from-guardians')
  @RequirePermissions('parent:create')
  @ApiOperation({ summary: 'Create or link parents from the guardian details saved on students' })
  fromGuardians(@CurrentUser('school') schoolId: string, @CurrentUser('schoolCode') code: string) {
    return this.parentsService.fromGuardians(schoolId, code, false);
  }

  @Get('by-student/:studentId')
  @RequirePermissions('parent:view')
  @ApiOperation({ summary: 'Parents of one student, plus guardian details not saved as a parent yet' })
  @ApiParam({ name: 'studentId', type: String })
  findByStudent(@Param('studentId') studentId: string, @CurrentUser('school') schoolId: string, @CurrentUser('schoolCode') code: string) {
    return this.parentsService.findByStudent(studentId, schoolId, code);
  }

  @Get(':id')
  @RequirePermissions('parent:view')
  findOne(@Param('id') id: string, @CurrentUser('school') schoolId: string, @CurrentUser('schoolCode') code: string) {
    return this.parentsService.findOne(id, schoolId, code);
  }

  @Patch(':id')
  @RequirePermissions('parent:update')
  update(@Param('id') id: string, @Body() dto: UpdateParentDto, @CurrentUser('school') schoolId: string, @CurrentUser('schoolCode') code: string) {
    return this.parentsService.update(id, dto, schoolId, code);
  }

  @Delete(':id')
  @RequirePermissions('parent:delete')
  async remove(@Param('id') id: string, @CurrentUser('school') schoolId: string, @CurrentUser('schoolCode') code: string) {
    await this.parentsService.remove(id, schoolId, code);
    return { message: 'Parent removed' };
  }

  @Post(':id/link-child')
  @RequirePermissions('parent:update')
  @ApiOperation({ summary: 'Link a student to this parent' })
  linkChild(@Param('id') id: string, @Body() dto: LinkChildDto, @CurrentUser('school') schoolId: string, @CurrentUser('schoolCode') code: string) {
    return this.parentsService.linkChild(id, dto, schoolId, code);
  }

  @Delete(':id/children/:childId')
  @RequirePermissions('parent:update')
  @ApiOperation({ summary: 'Unlink a student from this parent' })
  unlinkChild(@Param('id') id: string, @Param('childId') childId: string, @CurrentUser('school') schoolId: string, @CurrentUser('schoolCode') code: string) {
    return this.parentsService.unlinkChild(id, childId, schoolId, code);
  }

  @Post(':id/set-primary')
  @RequirePermissions('parent:update')
  @ApiOperation({ summary: 'Make this parent the first contact for their children' })
  setPrimary(@Param('id') id: string, @CurrentUser('school') schoolId: string, @CurrentUser('schoolCode') code: string) {
    return this.parentsService.setAsPrimaryContact(id, schoolId, code);
  }
}
