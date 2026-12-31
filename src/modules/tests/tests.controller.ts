import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, NotFoundException, Param, Post, Put, Query, Res, UploadedFile, UploadedFiles, UseGuards, UseInterceptors } from '@nestjs/common';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { memoryStorage } from 'multer';
import { Response } from 'express';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { currentSchoolCode } from '../../database/tenant-context';
import { QuestionBankService } from './question-bank.service';
import { TestPapersService } from './test-papers.service';
import { TestAttemptsService } from './test-attempts.service';
import { MAX_IMAGE_BYTES, MAX_PDF_BYTES, MediaStorageService } from './media-storage.service';
import { TextExtractService } from './text-extract.service';
import { questionsFromNotes } from './notes-to-questions';
import { isLeader, mediaIdsOf, oid, uid } from './tests-access';

const code = (user: any) => currentSchoolCode() || user?.schoolCode;

async function nameOf(tenants: TenantDatabaseService, user: any) {
  const User = await tenants.getTenantModel<any>(code(user), 'User');
  const u: any = oid(uid(user)) ? await User.findById(uid(user)).select('firstName lastName').lean().catch(() => null) : null;
  return u ? `${u.firstName || ''} ${u.lastName || ''}`.trim() : (user?.email || '');
}

/** Question papers, the question bank, marking and pictures (staff). */
@ApiTags('Tests')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('tests')
export class TestsController {
  constructor(
    private readonly bank: QuestionBankService,
    private readonly papers: TestPapersService,
    private readonly attempts: TestAttemptsService,
    private readonly media: MediaStorageService,
    private readonly tenants: TenantDatabaseService,
    private readonly extract: TextExtractService,
  ) {}

  // ── defaults and choices
  @Get('defaults') @RequirePermissions('test:create', 'test:manage')
  defaults(@CurrentUser() user: any) { return this.papers.defaults(code(user)); }

  @Put('defaults') @RequirePermissions('test:manage')
  setDefaults(@CurrentUser() user: any, @Body() body: any) { return this.papers.setDefaults(code(user), user, body); }

  @Get('exam-papers') @RequirePermissions('test:create', 'test:manage')
  @ApiOperation({ summary: 'Exam papers (class + subject) this person can make a question paper for' })
  examPapers(@CurrentUser() user: any) { return this.papers.examOptions(code(user), user); }

  @Get('places') @RequirePermissions('test:create', 'test:manage')
  @ApiOperation({ summary: 'Classes, sections and subjects this person can make papers for (leaders: all)' })
  async places(@CurrentUser() user: any) {
    if (isLeader(user)) return { all: true, places: [] };
    const r = await this.papers.places(code(user), user);
    return { all: false, places: r.places };
  }

  // ── papers
  @Get('papers') @RequirePermissions('test:create', 'test:manage')
  list(@CurrentUser() user: any, @Query() q: any) { return this.papers.list(code(user), user, q); }

  @Post('papers') @RequirePermissions('test:create', 'test:manage')
  async create(@CurrentUser() user: any, @Body() body: any) { return this.papers.create(code(user), user, body, await nameOf(this.tenants, user)); }

  @Get('papers/:id') @RequirePermissions('test:create', 'test:manage')
  get(@CurrentUser() user: any, @Param('id') id: string) { return this.papers.get(code(user), user, id); }

  @Put('papers/:id') @RequirePermissions('test:create', 'test:manage')
  save(@CurrentUser() user: any, @Param('id') id: string, @Body() body: any) { return this.papers.save(code(user), user, id, body); }

  @Post('papers/:id/ready') @RequirePermissions('test:create', 'test:manage')
  ready(@CurrentUser() user: any, @Param('id') id: string, @Body() body: any) { return this.papers.setReady(code(user), user, id, body?.ready !== false); }

  @Post('papers/:id/close') @RequirePermissions('test:create', 'test:manage')
  close(@CurrentUser() user: any, @Param('id') id: string) { return this.papers.close(code(user), user, id); }

  @Delete('papers/:id') @RequirePermissions('test:create', 'test:manage')
  remove(@CurrentUser() user: any, @Param('id') id: string) { return this.papers.remove(code(user), user, id); }

  @Post('papers/:id/copy') @RequirePermissions('test:create', 'test:manage')
  async copy(@CurrentUser() user: any, @Param('id') id: string, @Body() body: any) { return this.papers.copy(code(user), user, id, body, await nameOf(this.tenants, user)); }

  @Post('papers/:id/print') @RequirePermissions('test:create', 'test:manage')
  async print(@CurrentUser() user: any, @Param('id') id: string, @Body() body: any) { return this.papers.logPrint(code(user), user, id, body, await nameOf(this.tenants, user)); }

  // ── marking
  @Get('papers/:id/attempts') @RequirePermissions('test:create', 'test:manage')
  attemptsFor(@CurrentUser() user: any, @Param('id') id: string) { return this.attempts.attemptsFor(code(user), user, id); }

  @Get('attempts/:id') @RequirePermissions('test:create', 'test:manage')
  attempt(@CurrentUser() user: any, @Param('id') id: string) { return this.attempts.attemptForMarking(code(user), user, id); }

  @Put('attempts/:id/marks') @RequirePermissions('test:create', 'test:manage')
  mark(@CurrentUser() user: any, @Param('id') id: string, @Body() body: any) { return this.attempts.mark(code(user), user, id, body); }

  @Post('papers/:id/release') @RequirePermissions('test:create', 'test:manage')
  release(@CurrentUser() user: any, @Param('id') id: string, @Body() body: any) { return this.attempts.release(code(user), user, id, body?.on !== false); }

  @Post('papers/:id/send-to-results') @RequirePermissions('test:create', 'test:manage')
  sendToResults(@CurrentUser() user: any, @CurrentUser('school') schoolId: string, @Param('id') id: string) { return this.attempts.sendToResults(code(user), user, id, schoolId); }

  // ── question bank
  @Get('bank') @RequirePermissions('test:create', 'test:manage')
  bankList(@CurrentUser() user: any, @Query() q: any) { return this.bank.list(code(user), user, q); }

  @Get('bank/topics') @RequirePermissions('test:create', 'test:manage')
  bankTopics(@CurrentUser() user: any, @Query() q: any) { return this.bank.topics(code(user), user, q); }

  @Get('bank/suggest') @RequirePermissions('test:create', 'test:manage')
  bankSuggest(@CurrentUser() user: any, @Query() q: any) { return this.bank.suggest(code(user), user, q); }

  @Post('bank') @RequirePermissions('test:create', 'test:manage')
  async bankCreate(@CurrentUser() user: any, @Body() body: any) { return this.bank.create(code(user), user, { ...body, __byName: await nameOf(this.tenants, user) }); }

  @Put('bank/:id') @RequirePermissions('test:create', 'test:manage')
  bankUpdate(@CurrentUser() user: any, @Param('id') id: string, @Body() body: any) { return this.bank.update(code(user), user, id, body); }

  @Delete('bank/:id') @RequirePermissions('test:create', 'test:manage')
  bankRemove(@CurrentUser() user: any, @Param('id') id: string) { return this.bank.archive(code(user), user, id); }

  @Post('suggest/notes') @RequirePermissions('test:create', 'test:manage')
  @ApiOperation({ summary: 'Draft questions from lesson notes (runs on this server, no outside service)' })
  fromNotes(@Body() body: any) { return this.bank.fromNotes(body); }

  /**
   * Draft questions from a lesson PDF or photos of pages (up to 5 pages), read on this server with no internet.
   * The files are not kept; only the words and the drafts come back.
   */
  @Post('suggest/warm') @RequirePermissions('test:create', 'test:manage')
  warmReader() { this.extract.warm(); return { ok: true }; }

  @Post('suggest/file') @RequirePermissions('test:create', 'test:manage')
  @UseInterceptors(FilesInterceptor('files', 5, { storage: memoryStorage(), limits: { fileSize: MAX_PDF_BYTES, files: 5 } }))
  async fromFile(@UploadedFiles() files: any[], @Body() body: any) {
    if (!files?.length) throw new BadRequestException('Choose a PDF or photos of the pages.');
    for (const f of files) this.media.check(f.buffer, f.mimetype, true);
    const r = await this.extract.fromFiles(files.map(f => ({ buffer: f.buffer, mime: f.mimetype })), 5);
    if (r.text.replace(/\s/g, '').length < 40) {
      return { text: r.text, pages: r.pages, readPages: r.readPages, method: r.method, details: r.details, items: [], note: r.note && /No words/.test(r.note) ? r.note : 'Very few words could be read. Use a clear, straight photo of printed text in good light, or a typed PDF.' };
    }
    let types: string[] = [];
    try { types = JSON.parse(body?.types || '[]'); } catch { types = []; }
    const items = questionsFromNotes(r.text, { max: Number(body?.max) || 15, types: types.filter(t => ['fill_blank', 'mcq', 'true_false', 'short'].includes(t)) as any, unsure: r.unsure });
    return { text: r.text, pages: r.pages, readPages: r.readPages, method: r.method, details: r.details, unsure: r.unsure || [], items, note: [r.note, items.length ? 'Check each question before using it.' : 'No questions could be made from these pages.'].filter(Boolean).join(' ') };
  }

  // ── pictures
  @Post('media') @RequirePermissions('test:create', 'test:manage')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: MAX_IMAGE_BYTES, files: 1 } }))
  async upload(@CurrentUser() user: any, @UploadedFile() file: any) {
    if (!file) throw new BadRequestException('Choose a picture.');
    const c = code(user);
    const { store, key } = await this.media.put(c, file.buffer, file.mimetype);
    const Media = await this.tenants.getTenantModel<any>(c, 'MediaFile');
    const doc: any = await Media.create({ store, key, mime: file.mimetype, size: file.size, uploadedBy: oid(uid(user)), name: String(file.originalname || '').slice(0, 120) });
    return { _id: String(doc._id), ...(await this.media.link(doc, c)) };
  }

  @Get('media/:id/url') @RequirePermissions('test:create', 'test:manage')
  async mediaUrl(@CurrentUser() user: any, @Param('id') id: string) {
    const Media = await this.tenants.getTenantModel<any>(code(user), 'MediaFile');
    const f: any = oid(id) ? await Media.findById(id).lean() : null;
    if (!f) throw new NotFoundException('Picture not found');
    return this.media.link(f, code(user));
  }

  /** The picture itself, for disk storage. Works only with a fresh signed link from /url. */
  @Public()
  @Get('media/raw/:id')
  async raw(@Param('id') id: string, @Query('exp') exp: string, @Query('sig') sig: string, @Query('s') school: string, @Res() res: Response) {
    if (!this.media.verify(id, school, exp, sig)) throw new ForbiddenException('This picture link has expired.');
    const Media = await this.tenants.getTenantModel<any>(school, 'MediaFile');
    const f: any = oid(id) ? await Media.findById(id).lean() : null;
    if (!f || f.store !== 'disk') throw new NotFoundException('Picture not found');
    const buf = await this.media.readDisk(f.key);
    res.setHeader('Content-Type', f.mime);
    if (f.mime === 'application/pdf') res.setHeader('Content-Disposition', `inline; filename="${String(f.name || 'notes.pdf').replace(/[^\w. -]/g, '_')}"`);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(buf);
  }
}

/** Students taking online tests. */
@ApiTags('My tests')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('my-tests')
export class MyTestsController {
  constructor(private readonly attempts: TestAttemptsService, private readonly media: MediaStorageService, private readonly tenants: TenantDatabaseService) {}

  @Get() @RequirePermissions('test:take', 'test:view')
  list(@CurrentUser() user: any, @Query('studentId') studentId?: string) { return this.attempts.myList(code(user), user, studentId); }

  @Post(':paperId/start') @RequirePermissions('test:take')
  start(@CurrentUser() user: any, @Param('paperId') id: string) { return this.attempts.start(code(user), user, id); }

  @Put('attempts/:id/answers') @RequirePermissions('test:take')
  answers(@CurrentUser() user: any, @Param('id') id: string, @Body() body: any) { return this.attempts.saveAnswers(code(user), user, id, body); }

  @Post('attempts/:id/leave') @RequirePermissions('test:take')
  leave(@CurrentUser() user: any, @Param('id') id: string) { return this.attempts.leave(code(user), user, id); }

  @Post('attempts/:id/submit') @RequirePermissions('test:take')
  submit(@CurrentUser() user: any, @Param('id') id: string) { return this.attempts.submit(code(user), user, id); }

  @Get('attempts/:id') @RequirePermissions('test:take', 'test:view')
  result(@CurrentUser() user: any, @Param('id') id: string) { return this.attempts.myResult(code(user), user, id); }

  /** A picture from a test the student is taking now (or has finished). */
  @Get('attempts/:id/media/:mediaId') @RequirePermissions('test:take', 'test:view')
  async mediaUrl(@CurrentUser() user: any, @Param('id') attemptId: string, @Param('mediaId') mediaId: string) {
    const c = code(user);
    const r: any = await this.attempts.myResult(c, user, attemptId).catch(() => null);
    if (!r) throw new NotFoundException('Picture not found');
    const [Attempt, Paper, Media] = await Promise.all(['TestAttempt', 'TestPaper', 'MediaFile'].map(n => this.tenants.getTenantModel<any>(c, n)));
    const a: any = await Attempt.findById(attemptId).select('paper').lean();
    const paper: any = a ? await Paper.findById(a.paper).select('parts').lean() : null;
    if (!paper || !mediaIdsOf(paper).includes(String(mediaId))) throw new NotFoundException('Picture not found');
    const f: any = await Media.findById(mediaId).lean();
    if (!f) throw new NotFoundException('Picture not found');
    return this.media.link(f, c);
  }
}
