import { CallHandler, ExecutionContext, ForbiddenException, Injectable, NestInterceptor } from '@nestjs/common';
import { Types } from 'mongoose';
import { Observable } from 'rxjs';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { familyPlaces } from '../../modules/my-class/my-class.service';

/**
 * Parents and students may only see their own family's records.
 *
 * Their roles carry broad view permissions (student:view, result:view, fee:view …) so the screens work,
 * but without this check anyone signed in as a parent or student could open another child's marks,
 * attendance or fees by changing the id. This runs after sign-in and permission checks.
 */
const FAMILY_ROLES = new Set(['parent', 'student']);

/** Routes whose :id is a student id. */
const STUDENT_ID_ROUTES: RegExp[] = [
  /^\/students\/([0-9a-f]{24})(?:\/|$)/i,
  /^\/attendance\/student\/([0-9a-f]{24})(?:\/|$)/i,
  /^\/results\/(?:student|report-card|trend)\/([0-9a-f]{24})(?:\/|$)/i,
  /^\/results\/analytics\/student\/([0-9a-f]{24})(?:\/|$)/i,
  /^\/insights\/student\/([0-9a-f]{24})(?:\/|$)/i,
  /^\/fees\/student\/([0-9a-f]{24})(?:\/|$)/i,
  /^\/year-end\/student\/([0-9a-f]{24})(?:\/|$)/i,
  /^\/parents\/by-student\/([0-9a-f]{24})(?:\/|$)/i,
  /^\/exams\/student\/([0-9a-f]{24})(?:\/|$)/i,
  /^\/reports\/student\/([0-9a-f]{24})(?:\/|$)/i,
];

/** Lists that are fine for a family only when narrowed to one of their own children (?studentId=). */
const NEEDS_OWN_STUDENT = [/^\/fees\/?$/i, /^\/results\/?$/i, /^\/attendance\/?$/i];

/** School-wide data a family never needs. */
const CLOSED: RegExp[] = [
  /^\/students\/?$/i, /^\/students\/(stats|bulk|options)(\/|$)/i,
  /^\/parents\/?$/i, /^\/parents\/from-guardians/i,
  /^\/fee-collection/i, /^\/fee-analytics/i, /^\/fee-activity/i, /^\/fee-adjustments/i, /^\/fee-setup/i,
  /^\/fees\/(pending|overdue|defaulters|statistics|collection-report|class-fees|structures|generate|bulk-mark-paid|individual)/i,
  /^\/structure\//i, /^\/search/i, /^\/staff/i, /^\/users/i, /^\/reports/i, /^\/activity-logs/i,
  /^\/dashboard\/(stats|recent-activities|teacher)/i, /^\/transfers/i, /^\/promotions/i, /^\/enrollments/i,
  /^\/year-end\/(years|overview|section)/i, /^\/attendance\/(class|daily-summary|status)/i,
  /^\/results\/(class|top-performers|analysis|entry|analytics\/class)/i, /^\/insights\/teacher/i,
  // other classes' subjects, teachers, timetables and exams: a family gets their own from /my-class
  /^\/achievements(\/|$)/i, /^\/tests(\/|$)/i, /^\/notes(\/|$)/i, /^\/subjects(\/|$)/i, /^\/classes(\/|$)/i, /^\/teachers(\/|$)/i, /^\/exams\/?$/i, /^\/events\/stats/i,
  /^\/timetable\/?$/i, /^\/timetable\/(?!class\/)/i,
];

/** A class timetable a family may open only for their own child's class and section. */
const CLASS_TIMETABLE = /^\/timetable\/class\/([0-9a-f]{24})\/([^/]+)\/?$/i;

@Injectable()
export class FamilyScopeInterceptor implements NestInterceptor {
  constructor(private readonly tenants: TenantDatabaseService) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<any>> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest();
    const user = req.user;
    if (!user || !FAMILY_ROLES.has(String(user.role))) return next.handle();

    const path = String(req.path || req.url || '').replace(/^\/api\/v\d+/i, '').split('?')[0];
    if (CLOSED.some((r) => r.test(path))) throw new ForbiddenException('This is only for school staff');

    const tt = CLASS_TIMETABLE.exec(path);
    if (tt && req.method === 'GET') {
      const section = decodeURIComponent(tt[2] || '');
      const places = await familyPlaces(this.tenants, user).catch(() => []);
      if (!places.some(p => p.classId.toLowerCase() === tt[1].toLowerCase() && (p.section || '') === (section === '_' ? '' : section))) {
        throw new ForbiddenException('You can only see your own class timetable');
      }
    }

    const own = () => this.ownStudents(user);
    for (const r of STUDENT_ID_ROUTES) {
      const m = r.exec(path);
      if (m && !(await own()).has(m[1].toLowerCase())) throw new ForbiddenException('You can only see your own family’s records');
    }
    if (NEEDS_OWN_STUDENT.some((r) => r.test(path))) {
      const sid = String(req.query?.studentId || '').toLowerCase();
      if (!sid || !(await own()).has(sid)) throw new ForbiddenException('You can only see your own family’s records');
    }
    // one bill (or its receipt)
    const bill = /^\/fees\/([0-9a-f]{24})(?:\/receipt)?\/?$/i.exec(path);
    if (bill && req.method === 'GET') {
      const Fee = await this.tenants.getTenantModel<any>(user.schoolCode, 'Fee');
      const f: any = await Fee.findById(bill[1]).select('student').lean();
      if (f && !(await own()).has(String(f.student).toLowerCase())) throw new ForbiddenException('You can only see your own family’s records');
    }
    // a parent may open their own parent record
    const par = /^\/parents\/([0-9a-f]{24})\/?$/i.exec(path);
    if (par && String(par[1]).toLowerCase() !== String(user.profile || '').toLowerCase()) throw new ForbiddenException('This is only for school staff');
    return next.handle();
  }

  private cache = new WeakMap<object, Promise<Set<string>>>();

  /** Student ids this parent or student may see (cached for the request). */
  private ownStudents(user: any): Promise<Set<string>> {
    let p = this.cache.get(user);
    if (!p) {
      p = this.load(user);
      this.cache.set(user, p);
    }
    return p;
  }

  private async load(user: any): Promise<Set<string>> {
    const ids = new Set<string>();
    const profile = String(user.profile || '');
    if (!Types.ObjectId.isValid(profile) || !user.schoolCode) return ids;
    if (user.role === 'student') {
      ids.add(profile.toLowerCase());
      return ids;
    }
    const [Parent, Student] = await Promise.all([this.tenants.getTenantModel<any>(user.schoolCode, 'Parent'), this.tenants.getTenantModel<any>(user.schoolCode, 'Student')]);
    const [p, linked] = await Promise.all([
      Parent.findById(profile).select('children').lean<any>(),
      Student.find({ parents: new Types.ObjectId(profile) }).select('_id').lean<any[]>(),
    ]);
    for (const c of p?.children || []) ids.add(String(c).toLowerCase());
    for (const s of linked || []) ids.add(String(s._id).toLowerCase());
    return ids;
  }
}
