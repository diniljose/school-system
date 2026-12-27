import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { SchoolStructureService } from '../school-structure/school-structure.service';

const NONE = '_';

export interface TeachingRow { classId: string; section: string; teacherId?: string | null }

/**
 * Who teaches each subject in each class section.
 * Reads and writes go through SchoolStructureService (the same place the Classes and Teachers screens use),
 * so a subject can have a different teacher in each class or section and every screen shows the same thing.
 */
@Injectable()
export class SubjectTeachingService {
  constructor(private readonly tenants: TenantDatabaseService, private readonly structure: SchoolStructureService) {}

  private m(code: string, name: string) { return this.tenants.getTenantModel<any>(code, name); }
  private oid(id: string) {
    if (!id || !Types.ObjectId.isValid(id)) throw new BadRequestException('That ID is not valid.');
    return new Types.ObjectId(id);
  }

  /** Every subject with its classes, sections and teachers (for the Subjects page). */
  async overview(code: string, yearId?: string) {
    const [ov, Subject]: [any, any] = await Promise.all([this.structure.classesOverview(code, yearId), this.m(code, 'Subject')]);
    const subjects: any[] = await Subject.find({}).select('name code type isActive classes description hoursPerWeek maxMarks passingMarks').sort({ name: 1 }).lean();
    const Teacher = await this.m(code, 'Teacher');
    const teachers: any[] = await Teacher.find({ isActive: { $ne: false }, status: { $nin: ['pending_approval', 'rejected', 'inactive'] } })
      .select('firstName lastName designation photo subjects subjectAssignments').sort({ firstName: 1 }).lean();
    return {
      academicYear: ov?.academicYear || null,
      subjects: subjects.map(s => this.shape(s, ov)),
      // for the teacher pickers: who already teaches which subjects (any class), and how many class sections in all
      teachers: teachers.map(t => ({
        _id: String(t._id), name: `${t.firstName || ''} ${t.lastName || ''}`.trim(), designation: t.designation || '', photo: t.photo || '',
        subjects: [...new Set([...(t.subjects || []), ...(t.subjectAssignments || []).map((a: any) => a.subject)].map(String))],
        load: (t.subjectAssignments || []).reduce((n: number, a: any) => n + Math.max(1, (a.sections || []).length), 0),
      })),
    };
  }

  /** One subject: where it is taught, by whom, who could teach it, and what uses it. */
  async teaching(code: string, id: string, yearId?: string) {
    const Subject = await this.m(code, 'Subject');
    const s: any = await Subject.findById(this.oid(id)).select('name code type isActive classes description').lean();
    if (!s) throw new NotFoundException('Subject not found');
    const ov: any = await this.structure.classesOverview(code, yearId);
    return { academicYear: ov?.academicYear || null, ...this.shape(s, ov), teachers: await this.teacherOptions(code, id), usage: await this.usage(code, id) };
  }

  private shape(s: any, ov: any) {
    const sid = String(s._id);
    const listed = new Set((s.classes || []).map(String));
    const classes: any[] = [];
    for (const c of ov?.classes || []) {
      const rows = (c.sections || []).map((x: any) => ({ x, r: (x.subjects || []).find((r: any) => r.subject?._id === sid) }));
      const taught = rows.some((v: any) => v.r);
      if (!taught && !listed.has(String(c._id))) continue;
      classes.push({
        _id: c._id, name: c.name, grade: c.grade, hasSections: !!c.hasSections,
        sections: rows.map((v: any) => ({ name: v.x.name, key: v.x.key, students: v.x.students, teacher: v.r?.teacher || null })),
      });
    }
    const all = classes.flatMap(c => c.sections);
    const teachers = new Map<string, any>();
    for (const x of all) if (x.teacher) teachers.set(x.teacher._id, x.teacher);
    return {
      _id: sid, name: s.name, code: s.code, type: s.type, isActive: s.isActive !== false, description: s.description || '',
      hoursPerWeek: s.hoursPerWeek || 0, maxMarks: s.maxMarks, passingMarks: s.passingMarks,
      classes,
      sectionCount: all.length,
      withTeacher: all.filter(x => x.teacher).length,
      teachers: [...teachers.values()],
    };
  }

  /** Active teachers, those who already teach this subject first. `load` = class sections they teach in all. */
  private async teacherOptions(code: string, subjectId: string) {
    const Teacher = await this.m(code, 'Teacher');
    const rows: any[] = await Teacher.find({ isActive: { $ne: false }, status: { $nin: ['pending_approval', 'rejected', 'inactive'] } })
      .select('firstName lastName designation subjects subjectAssignments photo').lean();
    return rows.map(t => {
      const teaches = (t.subjects || []).some((x: any) => String(x) === subjectId) || (t.subjectAssignments || []).some((a: any) => String(a.subject) === subjectId);
      const load = (t.subjectAssignments || []).reduce((n: number, a: any) => n + Math.max(1, (a.sections || []).length), 0);
      return { _id: String(t._id), name: `${t.firstName || ''} ${t.lastName || ''}`.trim(), designation: t.designation || '', photo: t.photo || '', teaches, load };
    }).sort((a, b) => Number(b.teaches) - Number(a.teaches) || a.name.localeCompare(b.name));
  }

  /** How much of the school uses this subject (deleting it would break these). */
  async usage(code: string, subjectId: string, classId?: string) {
    const sid = this.oid(subjectId);
    const cid = classId ? this.oid(classId) : null;
    const [Timetable, Exam, Result, Attendance] = await Promise.all(['Timetable', 'Exam', 'Result', 'Attendance'].map(n => this.m(code, n)));
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const [timetables, upcomingExams, exams, results, attendance] = await Promise.all([
      Timetable.countDocuments({ isActive: { $ne: false }, ...(cid ? { class: cid } : {}), 'schedule.subject': sid }),
      Exam.countDocuments({ isActive: { $ne: false }, status: { $nin: ['cancelled', 'completed'] }, schedule: { $elemMatch: { subject: sid, ...(cid ? { class: cid } : {}), date: { $gte: today } } } }),
      cid ? Promise.resolve(0) : Exam.countDocuments({ 'schedule.subject': sid }),
      cid ? Promise.resolve(0) : Result.countDocuments({ 'subjects.subject': sid }),
      cid ? Promise.resolve(0) : Attendance.countDocuments({ subject: sid }),
    ]);
    return { timetables, upcomingExams, exams, results, attendance };
  }

  /**
   * Save who teaches the subject in each class section. Only rows that change are written.
   * A row for a class not yet in the subject adds the class.
   */
  async save(code: string, subjectId: string, rows: TeachingRow[], yearId?: string) {
    const Subject = await this.m(code, 'Subject');
    const subject: any = await Subject.findById(this.oid(subjectId)).select('_id name').lean();
    if (!subject) throw new NotFoundException('Subject not found');
    if (!Array.isArray(rows)) throw new BadRequestException('Send the list of class sections.');
    if (rows.length > 500) throw new BadRequestException('Too many rows at once.');

    const ov: any = await this.structure.classesOverview(code, yearId);
    const classById = new Map<string, any>((ov?.classes || []).map((c: any) => [String(c._id), c]));
    const seen = new Set<string>();
    const todo: { classId: string; key: string; teacherId: string | null }[] = [];
    const teacherIds = new Set<string>();
    for (const r of rows) {
      const c = classById.get(String(r?.classId));
      if (!c) throw new BadRequestException('One of the classes no longer exists. Refresh and try again.');
      const section = r.section === NONE ? '' : String(r.section ?? '');
      const sec = (c.sections || []).find((x: any) => (x.name || '') === section);
      if (!sec) throw new BadRequestException(`${c.name} has no section ${section || '(whole class)'}.`);
      const k = `${c._id}|${section}`;
      if (seen.has(k)) continue; seen.add(k);
      const want = r.teacherId ? String(r.teacherId) : null;
      if (want) { this.oid(want); teacherIds.add(want); }
      const now = (sec.subjects || []).find((x: any) => x.subject?._id === String(subject._id))?.teacher?._id || null;
      const inClass = (sec.subjects || []).some((x: any) => x.subject?._id === String(subject._id));
      if (now !== want || !inClass) todo.push({ classId: String(c._id), key: section || NONE, teacherId: want });
    }
    if (teacherIds.size) {
      const Teacher = await this.m(code, 'Teacher');
      const ok = await Teacher.countDocuments({ _id: { $in: [...teacherIds].map(i => new Types.ObjectId(i)) }, isActive: { $ne: false } });
      if (ok !== teacherIds.size) throw new BadRequestException('One of the teachers is not active any more. Pick another teacher.');
    }
    for (const t of todo) {
      // a class with no teacher yet still belongs to the subject
      if (!t.teacherId) {
        const cur = classById.get(t.classId);
        const sec = cur.sections.find((x: any) => (x.key || NONE) === t.key || (x.name || '') === (t.key === NONE ? '' : t.key));
        const had = (sec?.subjects || []).find((x: any) => x.subject?._id === String(subject._id))?.teacher;
        if (!had) {
          await (await this.m(code, 'Class')).updateOne({ _id: new Types.ObjectId(t.classId) }, { $addToSet: { subjects: subject._id } });
          await Subject.updateOne({ _id: subject._id }, { $addToSet: { classes: new Types.ObjectId(t.classId) } });
          continue;
        }
      }
      await this.structure.setSubjectTeacher(code, t.classId, t.key, String(subject._id), t.teacherId, yearId);
    }
    return { changed: todo.length, ...(await this.teaching(code, String(subject._id), yearId)) };
  }

  /**
   * Before classes are taken off a subject: refuse if that class's timetable or an upcoming exam still uses it,
   * then take the subject's teachers off those classes (keeping the teaching history).
   */
  async beforeClassesRemoved(code: string, subjectId: string, classIds: string[], yearId?: string) {
    if (!classIds.length) return;
    const Class = await this.m(code, 'Class');
    const Subject = await this.m(code, 'Subject');
    const subject: any = await Subject.findById(this.oid(subjectId)).select('name').lean();
    for (const cid of classIds) {
      const u = await this.usage(code, subjectId, cid);
      if (u.timetables || u.upcomingExams) {
        const c: any = await Class.findById(cid).select('name').lean();
        const where = [u.timetables ? 'timetable' : '', u.upcomingExams ? `${u.upcomingExams} upcoming exam${u.upcomingExams > 1 ? 's' : ''}` : ''].filter(Boolean).join(' and ');
        throw new ConflictException(`${subject?.name || 'This subject'} is still in ${c?.name || 'that class'}’s ${where}. Take it off there first, then remove the class.`);
      }
    }
    const ov: any = await this.structure.classesOverview(code, yearId);
    for (const cid of classIds) {
      const c = (ov?.classes || []).find((x: any) => String(x._id) === String(cid));
      for (const sec of c?.sections || []) {
        const row = (sec.subjects || []).find((x: any) => x.subject?._id === String(subjectId));
        if (row?.teacher) await this.structure.setSubjectTeacher(code, String(cid), sec.key || NONE, String(subjectId), null, yearId, false);
      }
    }
    // older years' assignments for that class too, so the class does not keep showing the subject
    const Teacher = await this.m(code, 'Teacher');
    await Teacher.updateMany(
      { subjectAssignments: { $elemMatch: { subject: new Types.ObjectId(subjectId), class: { $in: classIds.map(i => new Types.ObjectId(i)) } } } },
      { $pull: { subjectAssignments: { subject: new Types.ObjectId(subjectId), class: { $in: classIds.map(i => new Types.ObjectId(i)) } } } },
    );
  }

  /** Deleting is only for a subject nothing uses yet; otherwise switch it off. */
  async assertCanDelete(code: string, subjectId: string) {
    const u = await this.usage(code, subjectId);
    const parts = [
      u.results ? `${u.results} mark sheet${u.results > 1 ? 's' : ''}` : '',
      u.attendance ? 'attendance' : '',
      u.timetables ? `${u.timetables} timetable${u.timetables > 1 ? 's' : ''}` : '',
      u.exams ? `${u.exams} exam${u.exams > 1 ? 's' : ''}` : '',
    ].filter(Boolean);
    if (parts.length) throw new ConflictException(`This subject is used in ${parts.join(', ')}. Switch it off instead, so old records stay correct.`);
  }

  /** After a subject is deleted: nobody is assigned to teach it any more. */
  async afterDelete(code: string, subjectId: string) {
    const Teacher = await this.m(code, 'Teacher');
    const sid = new Types.ObjectId(subjectId);
    await Teacher.updateMany({}, { $pull: { subjectAssignments: { subject: sid }, subjects: sid } });
  }
}
