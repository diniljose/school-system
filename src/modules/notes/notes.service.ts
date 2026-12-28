import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { SchoolStructureService } from '../school-structure/school-structure.service';
import { MediaStorageService } from '../tests/media-storage.service';
import { TextExtractService } from '../tests/text-extract.service';
import { questionsFromNotes } from '../tests/notes-to-questions';
import { familyStudentIds } from '../my-class/my-class.service';
import { can, oid, sameId, uid } from '../tests/tests-access';

const MAX_FILES = 10;
const leader = (user: any) => can(user, 'note:manage');

/** Class notes: teachers share lesson notes; students and parents of that class read them. */
@Injectable()
export class NotesService {
  private readonly log = new Logger('ClassNotes');
  constructor(
    private readonly tenants: TenantDatabaseService,
    private readonly structure: SchoolStructureService,
    private readonly media: MediaStorageService,
    private readonly extract: TextExtractService,
  ) {}
  private m(code: string, name: string) { return this.tenants.getTenantModel<any>(code, name); }

  // ───────────────────────── files ─────────────────────────

  async upload(code: string, user: any, file: any) {
    if (!file) throw new BadRequestException('Choose a file.');
    const { store, key } = await this.media.put(code, file.buffer, file.mimetype, 'notes');
    const kind = file.mimetype === 'application/pdf' ? 'pdf' : 'image';
    let pages: number | undefined;
    if (kind === 'pdf') pages = this.pdfPageCount(file.buffer);
    const Media = await this.m(code, 'MediaFile');
    const doc: any = await Media.create({ store, key, mime: file.mimetype, size: file.size, kind, pages, uploadedBy: oid(uid(user)), name: String(file.originalname || '').slice(0, 160) });
    return { _id: String(doc._id), name: doc.name, kind, size: doc.size, pages };
  }

  /** rough page count without opening the whole PDF ("/Type /Page" objects) */
  private pdfPageCount(buf: Buffer) {
    const m = buf.toString('latin1').match(/\/Type\s*\/Page(?!s)/g);
    return m ? m.length : undefined;
  }

  // ───────────────────────── who may post where ─────────────────────────

  private async assertMayPost(code: string, user: any, classId: string, subjectId: string, sections: string[]) {
    if (leader(user)) return sections;
    const { places } = await this.structure.teachingPlaces(code, user);
    const here = places.filter((p: any) => p.classId === classId && p.subjects.some((s: any) => String(s._id) === subjectId));
    if (!here.length) throw new ForbiddenException('You can only share notes for the classes and subjects you teach.');
    const mine = here.map((p: any) => p.section || '');
    if (!sections.length) return mine.includes('') ? [] : mine;     // "whole class" for a teacher of some sections = their sections
    const bad = sections.filter(s => !mine.includes(s));
    if (bad.length) throw new ForbiddenException(`You do not teach this subject in section ${bad.join(', ')}.`);
    return sections;
  }

  private assertOwner(user: any, note: any) {
    if (leader(user) || sameId(note.createdBy, uid(user))) return;
    throw new ForbiddenException('Only the teacher who shared this note, or the principal, can change it.');
  }

  // ───────────────────────── staff ─────────────────────────

  async list(code: string, user: any, q: { class?: string; subject?: string; page?: string; search?: string }) {
    const Note = await this.m(code, 'ClassNote');
    const filter: any = {};
    if (oid(q.class)) filter.class = oid(q.class);
    if (oid(q.subject)) filter.subject = oid(q.subject);
    if (q.search) filter.title = { $regex: String(q.search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').slice(0, 60), $options: 'i' };
    if (!leader(user)) {
      // teachers see their own notes and the notes of the classes + subjects they teach
      const { places } = await this.structure.teachingPlaces(code, user);
      const pairs = places.flatMap((p: any) => p.subjects.map((s: any) => ({ class: oid(p.classId), subject: oid(s._id) })));
      filter.$or = [{ createdBy: oid(uid(user)) }, ...(pairs.length ? [{ $or: pairs }] : [])];
    }
    const page = Math.max(Number(q.page) || 1, 1); const limit = 30;
    const [rows, total] = await Promise.all([
      Note.find(filter).select('-text').populate('class', 'name').populate('subject', 'name').sort({ date: -1, createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      Note.countDocuments(filter),
    ]);
    return { items: rows.map((n: any) => this.out(n, user)), total, page, limit };
  }

  private out(n: any, user?: any) {
    return {
      _id: String(n._id), title: n.title, date: n.date, description: n.description, sections: n.sections || [],
      class: String(n.class?._id || n.class), className: n.class?.name, subject: String(n.subject?._id || n.subject), subjectName: n.subject?.name,
      files: (n.files || []).map((f: any) => ({ media: String(f.media), name: f.name, kind: f.kind, size: f.size, pages: f.pages })),
      textStatus: n.textStatus, createdByName: n.createdByName, updatedAt: n.updatedAt,
      ...(user ? { canEdit: leader(user) || sameId(n.createdBy, uid(user)) } : {}),
    };
  }

  async get(code: string, user: any, id: string) {
    const note = await this.load(code, id);
    await this.assertStaffCanSee(code, user, note);
    const Class = await this.m(code, 'Class'); const Subject = await this.m(code, 'Subject');
    const [c, s]: any[] = await Promise.all([Class.findById(note.class).select('name').lean(), Subject.findById(note.subject).select('name').lean()]);
    return { ...this.out({ ...note, class: c || note.class, subject: s || note.subject }, user), text: note.text || '' };
  }

  private async load(code: string, id: string) {
    const Note = await this.m(code, 'ClassNote');
    const n: any = oid(id) ? await Note.findById(id).lean() : null;
    if (!n) throw new NotFoundException('Note not found');
    return n;
  }

  private async assertStaffCanSee(code: string, user: any, note: any) {
    if (leader(user) || sameId(note.createdBy, uid(user))) return;
    const { places } = await this.structure.teachingPlaces(code, user);
    if (places.some((p: any) => p.classId === String(note.class) && p.subjects.some((s: any) => String(s._id) === String(note.subject)))) return;
    throw new ForbiddenException('You can only open notes of the classes and subjects you teach.');
  }

  private async cleanFiles(code: string, user: any, ids: any[]) {
    const list = (Array.isArray(ids) ? ids : []).map((x: any) => oid(x?.media || x)).filter(Boolean).slice(0, MAX_FILES + 1);
    if (list.length > MAX_FILES) throw new BadRequestException(`A note can have up to ${MAX_FILES} files.`);
    if (!list.length) return [];
    const Media = await this.m(code, 'MediaFile');
    const found: any[] = await Media.find({ _id: { $in: list } }).lean();
    // only files this person uploaded (or any, for leaders) can be attached
    const ok = found.filter(f => leader(user) || sameId(f.uploadedBy, uid(user)));
    if (ok.length !== list.length) throw new BadRequestException('One of the files was not found. Upload it again.');
    return list.map(id => { const f = ok.find(x => String(x._id) === String(id)); return { media: f._id, name: f.name, kind: f.kind || (f.mime === 'application/pdf' ? 'pdf' : 'image'), size: f.size, pages: f.pages }; });
  }

  async create(code: string, user: any, dto: any, byName: string) {
    const Note = await this.m(code, 'ClassNote');
    const classId = oid(dto?.class); const subjectId = oid(dto?.subject);
    if (!classId || !subjectId) throw new BadRequestException('Choose the class and subject.');
    const title = String(dto.title || '').trim().slice(0, 200);
    if (!title) throw new BadRequestException('Give the note a title, e.g. "Photosynthesis – lesson 2".');
    const date = dto.date ? new Date(dto.date) : new Date();
    if (isNaN(+date)) throw new BadRequestException('Check the date.');
    if (+date > Date.now() + 86400000 * 7) throw new BadRequestException('The lesson date cannot be more than a week ahead.');
    const sections = await this.assertMayPost(code, user, String(classId), String(subjectId), [...new Set((Array.isArray(dto.sections) ? dto.sections : []).map(String))].slice(0, 30) as string[]);
    const files = await this.cleanFiles(code, user, dto.files);
    const description = String(dto.description || '').slice(0, 5000);
    if (!files.length && !description.trim()) throw new BadRequestException('Add a file or write the notes.');
    const Year = await this.m(code, 'AcademicYear');
    const year: any = await Year.findOne({ isCurrent: true }).select('_id').lean();
    const doc: any = await Note.create({ academicYear: year?._id, class: classId, subject: subjectId, sections, title, date, description, files, createdBy: oid(uid(user)), createdByName: byName, textStatus: files.length ? 'reading' : 'ready', text: files.length ? '' : description });
    if (files.length) this.readLater(code, String(doc._id));
    return this.get(code, user, String(doc._id));
  }

  async update(code: string, user: any, id: string, dto: any) {
    const Note = await this.m(code, 'ClassNote');
    const cur = await this.load(code, id);
    this.assertOwner(user, cur);
    const set: any = {};
    if (dto.title !== undefined) { const t = String(dto.title).trim().slice(0, 200); if (!t) throw new BadRequestException('Give the note a title.'); set.title = t; }
    if (dto.description !== undefined) set.description = String(dto.description).slice(0, 5000);
    if (dto.date !== undefined) { const d = new Date(dto.date); if (isNaN(+d)) throw new BadRequestException('Check the date.'); set.date = d; }
    if (dto.sections !== undefined) set.sections = await this.assertMayPost(code, user, String(cur.class), String(cur.subject), (Array.isArray(dto.sections) ? dto.sections : []).map(String));
    let reread = false;
    if (dto.files !== undefined) {
      set.files = await this.cleanFiles(code, user, dto.files);
      reread = set.files.map((f: any) => String(f.media)).join() !== (cur.files || []).map((f: any) => String(f.media)).join();
      if (reread) set.textStatus = set.files.length ? 'reading' : 'ready';
    }
    if (!(set.files ?? cur.files).length && !(set.description ?? cur.description).trim()) throw new BadRequestException('Add a file or write the notes.');
    if (!(set.files ?? cur.files).length) set.text = set.description ?? cur.description;
    await Note.updateOne({ _id: cur._id }, { $set: set });
    if (reread && set.files.length) this.readLater(code, id);
    return this.get(code, user, id);
  }

  async remove(code: string, user: any, id: string) {
    const Note = await this.m(code, 'ClassNote');
    const cur = await this.load(code, id);
    this.assertOwner(user, cur);
    await Note.deleteOne({ _id: cur._id });
    // the files go too (they belong to this note only)
    const Media = await this.m(code, 'MediaFile');
    for (const f of cur.files || []) {
      const mf: any = await Media.findById(f.media).lean();
      if (mf) { await this.media.remove(mf.store, mf.key); await Media.deleteOne({ _id: mf._id }); }
    }
    return { removed: true };
  }

  /** read the words in the files in the background (the teacher does not wait) */
  private readLater(code: string, id: string) {
    setImmediate(async () => {
      const Note = await this.m(code, 'ClassNote');
      try {
        const note: any = await Note.findById(id).lean(); if (!note) return;
        const Media = await this.m(code, 'MediaFile');
        const files: { buffer: Buffer; mime: string }[] = [];
        for (const f of note.files || []) {
          const mf: any = await Media.findById(f.media).lean(); if (!mf) continue;
          files.push({ buffer: await this.media.read(mf.store, mf.key), mime: mf.mime });
        }
        const r = await this.extract.fromFiles(files, 10);
        const text = [note.description, r.text].filter(x => String(x || '').trim()).join('\n\n');
        await Note.updateOne({ _id: note._id }, { $set: { text, textStatus: 'ready', textPages: r.readPages } });
      } catch (e: any) {
        this.log.warn(`Could not read note ${id}: ${e?.message}`);
        await Note.updateOne({ _id: id }, { $set: { textStatus: 'failed' } }).catch(() => undefined);
      }
    });
  }

  /** draft questions from a note (for the paper builder) */
  async questions(code: string, user: any, id: string, dto: any) {
    const note: any = await this.get(code, user, id);
    if (note.textStatus === 'reading') return { items: [], reading: true, note: 'The files are still being read. Try again in a minute.' };
    const text = String(note.text || note.description || '');
    if (text.trim().length < 40) return { items: [], text, note: 'There are not enough words in this note to make questions. Paste the lesson text instead.' };
    const types = (Array.isArray(dto?.types) ? dto.types : []).filter((t: string) => ['fill_blank', 'mcq', 'true_false', 'short'].includes(t)) as any;
    const items = questionsFromNotes(text, { max: Number(dto?.max) || 15, types });
    return { items, text, note: items.length ? 'Check each question before using it.' : 'No questions could be made from this note.' };
  }

  async fileLink(code: string, user: any, id: string, mediaId: string, family: boolean, studentId?: string) {
    const note = await this.load(code, id);
    if (family) await this.assertFamilyCanSee(code, user, note, studentId);
    else await this.assertStaffCanSee(code, user, note);
    if (!(note.files || []).some((f: any) => String(f.media) === String(mediaId))) throw new NotFoundException('File not found');
    const Media = await this.m(code, 'MediaFile');
    const f: any = await Media.findById(mediaId).lean();
    if (!f) throw new NotFoundException('File not found');
    return { ...(await this.media.link(f, code)), name: f.name, kind: f.kind };
  }

  // ───────────────────────── students and parents ─────────────────────────

  private async child(code: string, user: any, studentId?: string) {
    const ids = (await familyStudentIds(this.tenants, user)).map(String);
    if (studentId && !ids.includes(String(studentId))) throw new ForbiddenException('You can only see your own notes.');
    const id = studentId || ids[0];
    if (!id) throw new ForbiddenException('No student is linked to this sign-in.');
    const Student = await this.m(code, 'Student');
    const s: any = await Student.findById(id).select('firstName lastName currentClass currentSection').lean();
    if (!s?.currentClass) throw new ForbiddenException('Not in a class yet.');
    return s;
  }

  private visibleFor(s: any) {
    return { class: s.currentClass, $or: [{ sections: { $size: 0 } }, { sections: s.currentSection || '' }] };
  }

  private async assertFamilyCanSee(code: string, user: any, note: any, studentId?: string) {
    const ids = (await familyStudentIds(this.tenants, user)).map(String);
    const Student = await this.m(code, 'Student');
    const kids: any[] = await Student.find({ _id: { $in: (studentId ? [studentId] : ids).filter(i => ids.includes(String(i))).map(oid) } }).select('currentClass currentSection').lean();
    const ok = kids.some(k => sameId(k.currentClass, note.class) && (!(note.sections || []).length || note.sections.includes(k.currentSection || '')));
    if (!ok) throw new NotFoundException('Note not found');
  }

  async familyList(code: string, user: any, q: { studentId?: string; subject?: string; page?: string }) {
    const s = await this.child(code, user, q.studentId);
    const Note = await this.m(code, 'ClassNote');
    const base: any = this.visibleFor(s);
    const filter: any = { ...base };
    if (oid(q.subject)) filter.subject = oid(q.subject);
    const page = Math.max(Number(q.page) || 1, 1); const limit = 30;
    const [rows, total, subjects] = await Promise.all([
      Note.find(filter).select('-text').populate('subject', 'name').sort({ date: -1, createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      Note.countDocuments(filter),
      Note.aggregate([{ $match: base }, { $group: { _id: '$subject', count: { $sum: 1 } } }]),
    ]);
    const Subject = await this.m(code, 'Subject');
    const names: any[] = subjects.length ? await Subject.find({ _id: { $in: subjects.map(x => x._id) } }).select('name').lean() : [];
    return {
      student: { _id: String(s._id), name: `${s.firstName || ''} ${s.lastName || ''}`.trim() },
      subjects: subjects.map(x => ({ _id: String(x._id), name: names.find(n => String(n._id) === String(x._id))?.name || '', count: x.count })).sort((a, b) => a.name.localeCompare(b.name)),
      items: rows.map((n: any) => { const o: any = this.out(n); delete o.textStatus; return o; }), total, page, limit,
    };
  }
}
