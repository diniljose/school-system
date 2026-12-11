import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { School, SchoolDocument } from '../../database/schemas/school.schema';

export interface SearchHit {
  type: 'student' | 'teacher' | 'parent' | 'class' | 'school';
  id: string;
  title: string;
  subtitle: string;
  route: string;
}

interface SearchUser {
  role?: string;
  school?: string;
  schoolCode?: string;
  isTenantUser?: boolean;
  permissions?: string[];
}

/**
 * Global "type anything" search used by the command palette.
 * Results are capped per entity so the query stays fast even for schools
 * with hundreds of thousands of records; only fields needed for display are
 * selected and documents are read with `lean()`.
 */
@Injectable()
export class SearchService {
  private readonly logger = new Logger(SearchService.name);

  constructor(
    private readonly tenantDb: TenantDatabaseService,
    @InjectModel(School.name) private readonly schoolModel: Model<SchoolDocument>,
  ) {}

  private can(user: SearchUser, permission: string): boolean {
    if (user.role === 'platform_admin') return true;
    const perms = user.permissions || [];
    return perms.includes('*') || perms.includes(permission);
  }

  private escape(q: string): string {
    return q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  async search(user: SearchUser, rawQuery: string, perType = 5): Promise<SearchHit[]> {
    const q = String(rawQuery || '').trim().slice(0, 60);
    if (q.length < 2) return [];
    const limit = Math.min(Math.max(Number(perType) || 5, 1), 10);
    const rx = new RegExp(this.escape(q), 'i');
    const startsWith = new RegExp('^' + this.escape(q), 'i');
    const parts = q.split(/\s+/).filter(Boolean);
    const nameFilter =
      parts.length > 1
        ? { firstName: new RegExp('^' + this.escape(parts[0]), 'i'), lastName: new RegExp('^' + this.escape(parts.slice(1).join(' ')), 'i') }
        : { $or: [{ firstName: startsWith }, { lastName: startsWith }] };

    const jobs: Promise<SearchHit[]>[] = [];

    if (!user.isTenantUser || !user.schoolCode) {
      if (user.role === 'platform_admin') {
        jobs.push(
          this.schoolModel
            .find({ $or: [{ name: rx }, { code: startsWith }] })
            .select('name code city status')
            .limit(limit)
            .lean()
            .exec()
            .then((rows: any[]) =>
              rows.map((s) => ({
                type: 'school' as const,
                id: String(s._id),
                title: s.name,
                subtitle: [s.code, s.city, s.status].filter(Boolean).join(' · '),
                route: `/schools/${s._id}`,
              })),
            ),
        );
      }
      return (await Promise.all(jobs)).flat();
    }

    const code = user.schoolCode;
    const schoolFilter = user.school && Types.ObjectId.isValid(user.school) ? { school: new Types.ObjectId(user.school) } : {};

    const safe = (p: Promise<SearchHit[]>) =>
      p.catch((err) => {
        this.logger.warn(`Search sub-query failed: ${err?.message}`);
        return [] as SearchHit[];
      });

    if (this.can(user, 'student:view')) {
      jobs.push(
        safe(
          this.tenantDb.getTenantModel<any>(code, 'Student').then((M) =>
            M.find({ ...schoolFilter, $or: [nameFilter, { admissionNumber: startsWith }, { guardianPhone: startsWith }] })
              .select('firstName lastName admissionNumber currentSection status currentClass')
              .populate('currentClass', 'name')
              .limit(limit)
              .lean()
              .exec()
              .then((rows: any[]) =>
                rows.map((s) => ({
                  type: 'student' as const,
                  id: String(s._id),
                  title: `${s.firstName} ${s.lastName}`.trim(),
                  subtitle: [s.admissionNumber, s.currentClass?.name && `${s.currentClass.name}${s.currentSection ? ' - ' + s.currentSection : ''}`, s.status]
                    .filter(Boolean)
                    .join(' · '),
                  route: `/students/${s._id}`,
                })),
              ),
          ),
        ),
      );
    }

    if (this.can(user, 'teacher:view')) {
      jobs.push(
        safe(
          this.tenantDb.getTenantModel<any>(code, 'Teacher').then((M) =>
            M.find({ ...schoolFilter, $or: [nameFilter, { employeeId: startsWith }, { email: startsWith }] })
              .select('firstName lastName employeeId designation department')
              .limit(limit)
              .lean()
              .exec()
              .then((rows: any[]) =>
                rows.map((t) => ({
                  type: 'teacher' as const,
                  id: String(t._id),
                  title: `${t.firstName} ${t.lastName}`.trim(),
                  subtitle: [t.employeeId, t.designation, t.department].filter(Boolean).join(' · '),
                  route: `/teachers/${t._id}/profile`,
                })),
              ),
          ),
        ),
      );
    }

    if (this.can(user, 'parent:view')) {
      jobs.push(
        safe(
          this.tenantDb.getTenantModel<any>(code, 'Parent').then((M) =>
            M.find({ ...schoolFilter, $or: [nameFilter, { phone: startsWith }, { email: startsWith }] })
              .select('firstName lastName phone relationship')
              .limit(limit)
              .lean()
              .exec()
              .then((rows: any[]) =>
                rows.map((p) => ({
                  type: 'parent' as const,
                  id: String(p._id),
                  title: `${p.firstName} ${p.lastName}`.trim(),
                  subtitle: [p.relationship, p.phone].filter(Boolean).join(' · '),
                  route: `/parents`,
                })),
              ),
          ),
        ),
      );
    }

    if (this.can(user, 'class:view')) {
      jobs.push(
        safe(
          this.tenantDb.getTenantModel<any>(code, 'Class').then((M) =>
            M.find({ ...schoolFilter, name: rx })
              .select('name grade sections')
              .limit(limit)
              .lean()
              .exec()
              .then((rows: any[]) =>
                rows.map((c) => ({
                  type: 'class' as const,
                  id: String(c._id),
                  title: c.name,
                  subtitle: `${(c.sections || []).length} section(s)`,
                  route: `/classes/${c._id}`,
                })),
              ),
          ),
        ),
      );
    }

    return (await Promise.all(jobs)).flat();
  }
}
