import { Connection, Model, Types } from 'mongoose';
import { EnrollmentSchema } from './schemas/enrollment.schema';
import { AcademicYearSchema } from './schemas/academic-year.schema';

/**
 * One enrollment per student per academic year says which class and section the student was in that year.
 * Screens that show "who is in Class 5 A in 2025-26" read enrollments, so they must always exist.
 *
 * The student record still keeps currentClass / currentSection / currentAcademicYear (their latest place).
 * Whenever those change, by any route (add, edit, promote, transfer, bulk action), the enrollment
 * for that year is created or updated here.
 */

/** student statuses that mean "not in a class at the moment" → enrollment status */
const LEFT: Record<string, string> = {
  transferred_out: 'transferred', dropped: 'withdrawn', inactive: 'withdrawn', graduated: 'completed',
};
/** students that are not placed in a class at all yet */
const NOT_PLACED = ['pending_approval', 'rejected'];
/** a final outcome for the year that a later sync must not overwrite */
const FINAL = ['promoted', 'passed', 'failed', 'retained', 'completed'];

/** enrollment statuses that mean the student was in that class during the year */
export const IN_CLASS = ['active', 'promoted', 'passed', 'failed', 'retained', 'completed'];

/** a change this soon after a student was placed is a correction, not a move (no history record) */
const CORRECTION_MS = 10 * 60_000;

export const TOUCHES = ['currentClass', 'currentSection', 'currentAcademicYear', 'status'];

function model(conn: Connection, name: string, schema: any): Model<any> {
  return (conn.models[name] as Model<any>) || conn.model(name, schema);
}

const currentYearCache = new WeakMap<Connection, { id: Types.ObjectId | null; at: number }>();
async function currentYear(conn: Connection): Promise<Types.ObjectId | null> {
  const c = currentYearCache.get(conn);
  if (c && Date.now() - c.at < 30_000) return c.id;
  const Y = model(conn, 'AcademicYear', AcademicYearSchema);
  const y: any = await Y.findOne({ isCurrent: true }).select('_id').lean();
  currentYearCache.set(conn, { id: y?._id || null, at: Date.now() });
  return y?._id || null;
}
export function forgetCurrentYear(conn: Connection) { currentYearCache.delete(conn); }

/** Brings the enrollments of these students in line with their current class, section and year. */
export async function syncEnrollments(conn: Connection, ids: any[]): Promise<number> {
  if (!ids?.length) return 0;
  const S = conn.models['Student'] as Model<any>;
  if (!S) return 0;
  const E = model(conn, 'Enrollment', EnrollmentSchema);
  const studs: any[] = await S.find({ _id: { $in: ids } }).select('school currentClass currentSection currentAcademicYear status rollNumber').lean();
  let changed = 0;
  for (const s of studs) {
    if (!s.currentClass || NOT_PLACED.includes(s.status)) continue;
    const year = s.currentAcademicYear || (await currentYear(conn));
    if (!year) continue;
    // anchor older records to the year they were placed in, so moving to a new year leaves them behind
    if (!s.currentAcademicYear) await S.collection.updateOne({ _id: s._id }, { $set: { currentAcademicYear: year } });
    const status = LEFT[s.status] || 'active';
    const rows: any[] = await E.find({ student: s._id, academicYear: year }).sort({ updatedAt: -1 }).lean();
    const active = rows.find(r => r.status === 'active');
    const target = active || rows.find(r => !FINAL.includes(r.status)) || null;
    const set: any = { class: s.currentClass, section: s.currentSection || '', school: s.school };
    const placeChanged = !!target && (String(target.class) !== String(s.currentClass) || (target.section || '') !== (s.currentSection || ''));
    if (target && placeChanged && target.status === 'active' && Date.now() - new Date(target.createdAt || 0).getTime() > CORRECTION_MS) {
      // moved to another class or section during the year: close the old place and start a new one, so the move is history
      const C = conn.models['Class'] as Model<any> | undefined;
      const cls: any = C ? await C.findById(s.currentClass).select('name').lean() : null;
      const to = `${cls?.name || 'another class'}${s.currentSection ? ' ' + s.currentSection : ''}`;
      await E.updateOne({ _id: target._id }, { $set: { status: 'completed', withdrawalDate: new Date(), remarks: `Moved to ${to}` } });
      await E.create({
        ...set, student: s._id, academicYear: year, status, rollNumber: s.rollNumber || target.rollNumber || '', enrollmentDate: new Date(),
        previousEnrollment: { academicYear: year, class: target.class, section: target.section || '', rollNumber: target.rollNumber || '' },
        remarks: `Moved from an earlier class this year`,
      });
    } else if (target) {
      // same place (or a quick correction): keep one record; keep a final outcome (promoted, passed…) as it is
      if (!FINAL.includes(target.status) && target.status !== status) {
        set.status = status;
        if (status !== 'active') set.withdrawalDate = new Date(); // the day the student left
      }
      if (!placeChanged && !set.status) continue;
      await E.updateOne({ _id: target._id }, { $set: set });
    } else if (rows.length && status !== 'active') {
      continue; // the year already ended with a final outcome and the student has left: nothing to add
    } else if (rows.some(r => FINAL.includes(r.status) && String(r.class) === String(s.currentClass) && (r.section || '') === (s.currentSection || ''))) {
      continue; // still sitting in the class whose year-end result is already decided (e.g. promoted for next year)
    } else {
      // first place in this year: link it to where the student was before (last year), so the history reads as a chain
      const prev: any = await E.findOne({ student: s._id, academicYear: { $ne: year } }).sort({ createdAt: -1 }).lean();
      await E.create({
        ...set, student: s._id, academicYear: year, status, rollNumber: s.rollNumber || '', enrollmentDate: new Date(),
        ...(status !== 'active' ? { withdrawalDate: new Date() } : {}),
        ...(prev ? { previousEnrollment: { academicYear: prev.academicYear, class: prev.class, section: prev.section || '', rollNumber: prev.rollNumber || '' } } : {}),
      });
    }
    changed++;
  }
  return changed;
}

const backfilled = new WeakMap<Connection, number>();
/**
 * At most every 5 minutes per school (or when forced): creates the enrollments that are missing for existing
 * students (their current class and year, and the years in their academic history), e.g. after an import.
 */
export async function backfillEnrollments(conn: Connection, force = false): Promise<{ current: number; history: number }> {
  if (!force && Date.now() - (backfilled.get(conn) || 0) < 5 * 60_000) return { current: 0, history: 0 };
  backfilled.set(conn, Date.now());
  const S = conn.models['Student'] as Model<any>;
  if (!S) return { current: 0, history: 0 };
  const E = model(conn, 'Enrollment', EnrollmentSchema);
  const cur = await currentYear(conn);
  // older records without a year belong to the year that is current now
  if (cur) await S.collection.updateMany({ currentClass: { $ne: null }, $or: [{ currentAcademicYear: null }, { currentAcademicYear: { $exists: false } }] }, { $set: { currentAcademicYear: cur } });
  const [studs, enr]: any[][] = await Promise.all([
    S.find({ currentClass: { $ne: null }, status: { $nin: NOT_PLACED } }).select('_id currentAcademicYear academicHistory school').lean(),
    E.find({}).select('student academicYear').lean(),
  ]);
  const have = new Set(enr.map(e => `${e.student}|${e.academicYear}`));
  const missing = studs.filter(s => { const y = s.currentAcademicYear || cur; return y && !have.has(`${s._id}|${y}`); }).map(s => s._id);
  for (let i = 0; i < missing.length; i += 200) await syncEnrollments(conn, missing.slice(i, i + 200));

  // past years from the academic history kept on the student
  const ops: any[] = [];
  for (const s of studs) for (const h of s.academicHistory || []) {
    if (!h?.academicYear || !h?.class || have.has(`${s._id}|${h.academicYear}`)) continue;
    have.add(`${s._id}|${h.academicYear}`);
    const r = String(h.result || '').toLowerCase();
    ops.push({ insertOne: { document: {
      student: s._id, school: s.school, academicYear: h.academicYear, class: h.class, section: h.section || '', rollNumber: h.rollNumber || '',
      status: ['promoted', 'passed', 'failed', 'retained'].includes(r) ? r : 'completed', percentage: h.percentage, rank: h.rank, remarks: h.remarks || '',
      createdAt: new Date(), updatedAt: new Date(),
    } } });
  }
  if (ops.length) await E.bulkWrite(ops, { ordered: false }).catch(() => undefined);
  return { current: missing.length, history: ops.length };
}

/**
 * Hooks on the Student schema: any change to class, section, year or status keeps the enrollment in step.
 * Runs after the change and never fails the original request.
 */
export function addEnrollmentHooks(schema: any) {
  const touched = (u: any) => {
    if (!u) return false;
    const keys = [...Object.keys(u), ...Object.keys(u.$set || {}), ...Object.keys(u.$unset || {})];
    return keys.some(k => TOUCHES.includes(k));
  };
  const safe = (p: Promise<any>) => p.catch(() => undefined);

  schema.pre('save', function (this: any, next: () => void) {
    this.$locals = this.$locals || {};
    this.$locals.syncEnrollment = this.isNew || TOUCHES.some(k => this.isModified(k));
    next();
  });
  schema.post('save', function (doc: any) {
    if (doc?.$locals?.syncEnrollment) return safe(syncEnrollments(doc.constructor.db, [doc._id]));
  });
  schema.post('findOneAndUpdate', function (this: any, res: any) {
    if (res?._id && touched(this.getUpdate())) return safe(syncEnrollments(this.model.db, [res._id]));
  });
  for (const op of ['updateOne', 'updateMany'] as const) {
    // find the students before the update: the filter may use the old class, which no longer matches afterwards
    schema.pre(op, async function (this: any) {
      if (!touched(this.getUpdate())) return;
      try {
        const q = this.model.find(this.getFilter()).select('_id').lean();
        this._syncIds = (await (op === 'updateOne' ? q.limit(1) : q)).map((r: any) => r._id);
      } catch { this._syncIds = []; }
    });
    schema.post(op, function (this: any) {
      if (this._syncIds?.length) return safe(syncEnrollments(this.model.db, this._syncIds));
    });
  }
  schema.post('insertMany', function (this: any, docs: any[]) {
    const db = (this as any).db || docs?.[0]?.constructor?.db;
    if (db && docs?.length) return safe(syncEnrollments(db, docs.map(d => d._id)));
  });
}
