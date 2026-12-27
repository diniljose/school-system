import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { SchoolStructureService } from '../school-structure/school-structure.service';
import { TimetableService } from '../timetable/timetable.service';

/** The student ids a student (themselves) or parent (their children) may look at. Empty for staff. */
export async function familyStudentIds(tenants: TenantDatabaseService, user: any): Promise<string[]> {
  const code = user?.schoolCode; const profile = String(user?.profile || '');
  if (!code || !Types.ObjectId.isValid(profile)) return [];
  if (user.role === 'student') return [profile];
  if (user.role !== 'parent') return [];
  const [Parent, Student] = await Promise.all([tenants.getTenantModel<any>(code, 'Parent'), tenants.getTenantModel<any>(code, 'Student')]);
  const [p, linked] = await Promise.all([
    Parent.findById(profile).select('children').lean(),
    Student.find({ parents: new Types.ObjectId(profile) }).select('_id').lean(),
  ]);
  return [...new Set([...((p as any)?.children || []).map(String), ...(linked as any[]).map(x => String(x._id))])];
}

/** The classes (and sections) of those students. */
export async function familyPlaces(tenants: TenantDatabaseService, user: any): Promise<{ classId: string; section: string }[]> {
  const ids = await familyStudentIds(tenants, user);
  if (!ids.length) return [];
  const Student = await tenants.getTenantModel<any>(user.schoolCode, 'Student');
  const rows: any[] = await Student.find({ _id: { $in: ids.map(i => new Types.ObjectId(i)) } }).select('currentClass currentSection').lean();
  return rows.filter(r => r.currentClass).map(r => ({ classId: String(r.currentClass), section: r.currentSection || '' }));
}

/**
 * What a student (or a parent, for one child) needs about their own class:
 * class teacher, subjects with their teachers, timetable and exams. Nothing about other classes.
 */
@Injectable()
export class MyClassService {
  constructor(
    private readonly tenants: TenantDatabaseService,
    private readonly structure: SchoolStructureService,
    private readonly timetables: TimetableService,
  ) {}

  private m(code: string, name: string) { return this.tenants.getTenantModel<any>(code, name); }

  ownStudents(user: any) { return familyStudentIds(this.tenants, user); }
  ownPlaces(user: any) { return familyPlaces(this.tenants, user); }

  async get(user: any, studentId?: string) {
    const code = user?.schoolCode;
    if (!code) throw new ForbiddenException('This is only available inside a school.');
    const ids = await this.ownStudents(user);
    if (!ids.length) throw new ForbiddenException('This page is for students and parents.');
    const sid = studentId && Types.ObjectId.isValid(studentId) ? studentId : ids[0];
    if (!ids.includes(String(sid))) throw new ForbiddenException('You can only see your own family’s records');

    const [Student, Exam, Year] = await Promise.all([this.m(code, 'Student'), this.m(code, 'Exam'), this.m(code, 'AcademicYear')]);
    const s: any = await Student.findById(sid).select('firstName lastName admissionNumber rollNumber photo currentClass currentSection currentAcademicYear').lean();
    if (!s) throw new NotFoundException('Student not found');
    const year: any = (s.currentAcademicYear && await Year.findById(s.currentAcademicYear).select('name isCurrent').lean())
      || await Year.findOne({ isCurrent: true }).select('name isCurrent').lean();

    const base = {
      student: { _id: String(s._id), name: `${s.firstName || ''} ${s.lastName || ''}`.trim(), admissionNumber: s.admissionNumber || '', rollNumber: s.rollNumber || '', photo: s.photo || '' },
      children: user.role === 'parent' ? await this.childList(code, ids) : undefined,
      academicYear: year ? { _id: String(year._id), name: year.name } : null,
    };
    if (!s.currentClass) return { ...base, class: null, section: '', classTeacher: null, subjects: [], timetable: null, exams: [] };

    const classId = String(s.currentClass); const section = s.currentSection || '';
    const overview: any = await this.structure.classesOverview(code, year ? String(year._id) : undefined);
    const cls = (overview?.classes || []).find((c: any) => String(c._id) === classId);
    const sec = cls?.sections?.find((x: any) => (x.name || '') === section) || cls?.sections?.[0];
    const person = (t: any) => (t ? { name: t.name, photo: t.photo || '', designation: t.designation || '' } : null);

    let timetable: any = null;
    if (year) {
      try {
        const t: any = await this.timetables.findByClass(classId, section, String(year._id));
        timetable = t ? { periods: t.periods || [], schedule: (t.schedule || []).map((p: any) => ({
          day: p.day, periodNumber: p.periodNumber, startTime: p.startTime, endTime: p.endTime, room: p.room || '',
          isBreak: !!p.isBreak, periodName: p.periodName || p.name || '',
          subject: p.subject ? { name: p.subject.name, code: p.subject.code } : null,
          teacher: p.teacher ? { name: `${p.teacher.firstName || ''} ${p.teacher.lastName || ''}`.trim() } : null,
        })) } : null;
      } catch { timetable = null; }
    }

    // exams for this class (and this section, when the exam lists sections)
    const examFilter: any = { isActive: { $ne: false }, status: { $nin: ['draft', 'cancelled'] }, $or: [{ classes: new Types.ObjectId(classId) }, { 'schedule.class': new Types.ObjectId(classId) }] };
    if (year) examFilter.academicYear = year._id;
    const examRows: any[] = await Exam.find(examFilter).select('name examType startDate endDate status sections schedule resultsPublished').sort({ startDate: 1 }).lean();
    const exams = examRows
      .filter(e => !e.sections?.length || !section || e.sections.includes(section))
      // a test with papers only for other sections (e.g. a teacher's test for 5A) is not this student's
      .filter(e => !(e.schedule || []).length || (e.schedule || []).some((p: any) => String(p.class) === classId && (!p.section || !section || p.section === section)))
      .map(e => ({
        _id: String(e._id), name: e.name, examType: e.examType || '', startDate: e.startDate, endDate: e.endDate, status: e.status, resultsPublished: !!e.resultsPublished,
        papers: (e.schedule || []).filter((p: any) => String(p.class) === classId && (!p.section || !section || p.section === section))
          .map((p: any) => ({ subject: p.subjectName || '', subjectId: p.subject ? String(p.subject) : '', date: p.date, startTime: p.startTime, endTime: p.endTime, room: p.room || '', maxMarks: p.maxMarks }))
          .sort((a: any, b: any) => +new Date(a.date) - +new Date(b.date)),
      }));

    return {
      ...base,
      class: { _id: classId, name: cls?.name || '', roomNumber: cls?.roomNumber || '' },
      section,
      classmates: sec?.students ?? null,
      classTeacher: person(sec?.classTeacher),
      subjects: (sec?.subjects || []).map((r: any) => ({ _id: r.subject._id, name: r.subject.name, code: r.subject.code, teacher: person(r.teacher) })),
      timetable,
      exams,
    };
  }

  private async childList(code: string, ids: string[]) {
    const Student = await this.m(code, 'Student');
    const rows: any[] = await Student.find({ _id: { $in: ids.map(i => new Types.ObjectId(i)) } }).select('firstName lastName').lean();
    return rows.map(r => ({ _id: String(r._id), name: `${r.firstName || ''} ${r.lastName || ''}`.trim() }));
  }
}
