import { Body, Controller, Delete, Get, Param, Post, Put, Query, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { memoryStorage } from 'multer';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { currentSchoolCode } from '../../database/tenant-context';
import { MAX_PDF_BYTES } from '../tests/media-storage.service';
import { oid, uid } from '../tests/tests-access';
import { NotesService } from './notes.service';

const code = (user: any) => currentSchoolCode() || user?.schoolCode;
async function nameOf(tenants: TenantDatabaseService, user: any) {
  const User = await tenants.getTenantModel<any>(code(user), 'User');
  const u: any = oid(uid(user)) ? await User.findById(uid(user)).select('firstName lastName').lean().catch(() => null) : null;
  return u ? `${u.firstName || ''} ${u.lastName || ''}`.trim() : (user?.email || '');
}

/** Class notes (staff): share lesson notes with a class. */
@ApiTags('Class notes')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('notes')
export class NotesController {
  constructor(private readonly notes: NotesService, private readonly tenants: TenantDatabaseService) {}

  @Get() @RequirePermissions('note:create', 'note:manage')
  list(@CurrentUser() user: any, @Query() q: any) { return this.notes.list(code(user), user, q); }

  @Post('files') @RequirePermissions('note:create', 'note:manage')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: MAX_PDF_BYTES, files: 1 } }))
  upload(@CurrentUser() user: any, @UploadedFile() file: any) { return this.notes.upload(code(user), user, file); }

  @Post() @RequirePermissions('note:create', 'note:manage')
  async create(@CurrentUser() user: any, @Body() body: any) { return this.notes.create(code(user), user, body, await nameOf(this.tenants, user)); }

  @Get(':id') @RequirePermissions('note:create', 'note:manage')
  get(@CurrentUser() user: any, @Param('id') id: string) { return this.notes.get(code(user), user, id); }

  @Put(':id') @RequirePermissions('note:create', 'note:manage')
  update(@CurrentUser() user: any, @Param('id') id: string, @Body() body: any) { return this.notes.update(code(user), user, id, body); }

  @Delete(':id') @RequirePermissions('note:create', 'note:manage')
  remove(@CurrentUser() user: any, @Param('id') id: string) { return this.notes.remove(code(user), user, id); }

  @Post(':id/questions') @RequirePermissions('test:create', 'test:manage')
  @ApiOperation({ summary: 'Draft questions from a class note (read on this server)' })
  questions(@CurrentUser() user: any, @Param('id') id: string, @Body() body: any) { return this.notes.questions(code(user), user, id, body); }

  @Get(':id/files/:mediaId') @RequirePermissions('note:create', 'note:manage')
  file(@CurrentUser() user: any, @Param('id') id: string, @Param('mediaId') mediaId: string) { return this.notes.fileLink(code(user), user, id, mediaId, false); }
}

/** Class notes for students and parents. */
@ApiTags('Class notes')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('my-notes')
export class MyNotesController {
  constructor(private readonly notes: NotesService) {}

  @Get() @RequirePermissions('note:view')
  list(@CurrentUser() user: any, @Query() q: any) { return this.notes.familyList(code(user), user, q); }

  @Get(':id/files/:mediaId') @RequirePermissions('note:view')
  file(@CurrentUser() user: any, @Param('id') id: string, @Param('mediaId') mediaId: string, @Query('studentId') studentId?: string) {
    return this.notes.fileLink(code(user), user, id, mediaId, true, studentId);
  }
}
