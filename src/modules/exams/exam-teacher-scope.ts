import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { currentSchoolCode } from '../../database/tenant-context';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { SchoolStructureService } from '../school-structure/school-structure.service';

/** Kinds of test a teacher may set. Term and year exams are set by the school leaders. */
export const TEACHER_EXAM_TYPES = ['unit_test', 'weekly', 'monthly', 'practical', 'oral', 'project', 'other'];

const PLATFORM_ADMIN = 'platform_admin';

/** True when the signed-in user holds this permission (platform admin holds all). */
export function can(user: any, permission: string): boolean {
  return user?.role === PLATFORM_ADMIN || (Array.isArray(user?.permissions) && user.permissions.includes(permission));
}

const userIdOf = (user: any) => String(user?.id || user?.sub || user?._id || '');
const codeOf = (user: any) => currentSchoolCode() || user?.schoolCode;

/**
 * The one place that answers "is this teacher's own class test" — used by the results publish action too.
 * Throws when the exam is not a class test made by this user.
 */
export async function assertOwnTeacherExam(tenants: TenantDatabaseService, user: any, examId: string) {
  const code = codeOf(user);
  if (!code || !Types.ObjectId.isValid(examId)) throw new NotFoundException('Exam not found');
  const Exam = await tenants.getTenantModel<any>(code, 'Exam');
  const exam: any = await Exam.findById(examId).lean();
  if (!exam) throw new NotFoundException('Exam not found');
  if (exam.scope !== 'teacher' || String(exam.createdBy || '') !== userIdOf(user)) {
    throw new ForbiddenException('Only the teacher who set this test, or the school office, can change it.');
  }
  return exam;
}

/**
 * Rules for class tests that teachers set themselves: only for the class sections and subjects they teach,
 * only test-type exams, and only their own tests can be changed or removed.
 */
@Injectable()
export class ExamTeacherScopeService {
  constructor(private readonly tenants: TenantDatabaseService, private readonly structure: SchoolStructureService) {}

  /** Where this teacher teaches, for the exam form. */
  places(user: any, yearId?: string) {
    return this.structure.teachingPlaces(codeOf(user), user, yearId);
  }

  async ownExam(user: any, examId: string) {
    return assertOwnTeacherExam(this.tenants, user, examId);
  }

  async hasMarks(user: any, examId: string): Promise<boolean> {
    const Result = await this.tenants.getTenantModel<any>(codeOf(user), 'Result');
    return !!(await Result.exists({ exam: new Types.ObjectId(examId) }));
  }

  async creatorName(user: any): Promise<string> {
    const code = codeOf(user);
    const id = userIdOf(user);
    if (!code || !Types.ObjectId.isValid(id)) return '';
    const User = await this.tenants.getTenantModel<any>(code, 'User');
    const u: any = await User.findById(id).select('firstName lastName').lean().catch(() => null);
    return u ? `${u.firstName || ''} ${u.lastName || ''}`.trim() : '';
  }

  /**
   * Checks a teacher's test before it is saved and fills in its classes and sections from the papers.
   * `dto` is the create body, or an update body merged over the saved exam.
   */
  async checkTest(user: any, dto: any) {
    const type = String(dto.examType || '').toLowerCase();
    if (!TEACHER_EXAM_TYPES.includes(type)) {
      throw new BadRequestException('Teachers can set unit tests, weekly or monthly tests, practicals, orals and projects. Term and final exams are set by the school office.');
    }
    const schedule: any[] = Array.isArray(dto.schedule) ? dto.schedule : [];
    if (!schedule.length) throw new BadRequestException('Add at least one subject paper to the test.');

    const { places } = await this.places(user, dto.academicYear ? String(dto.academicYear) : undefined);
    if (!places.length) throw new ForbiddenException('You have no classes or subjects assigned to you this year, so you cannot set a test yet.');

    const start = dto.startDate ? new Date(dto.startDate) : null;
    const end = dto.endDate ? new Date(dto.endDate) : null;
    const day = (d: any) => new Date(d).toISOString().slice(0, 10);
    const seen = new Set<string>();
    for (const item of schedule) {
      const classId = String(item.class?._id || item.class || '');
      const subjectId = String(item.subject?._id || item.subject || '');
      const section = String(item.section || '');
      if (!classId || !subjectId) throw new BadRequestException('Each paper needs a class and a subject.');
      const inClass = places.filter(p => p.classId === classId);
      if (!inClass.length) throw new ForbiddenException('You can only set tests for the classes you teach.');
      const p = inClass.find(x => x.section === section);
      if (!p) {
        if (!section && inClass.some(x => x.section)) throw new BadRequestException(`Pick the section for ${inClass[0].className}.`);
        throw new ForbiddenException(`You do not teach ${inClass[0].className}${section ? ' ' + section : ''}.`);
      }
      const subject: any = p.subjects.find((s: any) => String(s._id) === subjectId);
      if (!subject) throw new ForbiddenException(`You do not teach this subject in ${p.className}${p.section ? ' ' + p.section : ''}.`);
      const k = `${classId}|${section}|${subjectId}`;
      if (seen.has(k)) throw new BadRequestException(`${subject.name} for ${p.className}${p.section ? ' ' + p.section : ''} is listed twice.`);
      seen.add(k);
      if (start && end && item.date && (day(item.date) < day(start) || day(item.date) > day(end))) {
        throw new BadRequestException(`The ${subject.name} paper date must be between the test's start and end dates.`);
      }
      item.section = section || undefined;
    }
    dto.classes = [...new Set(schedule.map(i => String(i.class?._id || i.class)))];
    dto.sections = [...new Set(schedule.map(i => String(i.section || '')).filter(Boolean))];
    return dto;
  }
}
