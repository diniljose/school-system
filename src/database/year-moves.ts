import { Connection, Model, Types } from 'mongoose';
import { EnrollmentSchema } from './schemas/enrollment.schema';

/**
 * How a student moves from one school year to the next.
 *
 *  - Each year a student has one "place" (an Enrollment): class + section + status.
 *  - At year end the place gets an outcome: promoted, retained (kept back) or completed (graduating).
 *  - Promoting into a year that has not started yet only BOOKS the new place. The student keeps sitting in
 *    this year's class (attendance, fees, timetable stay the same) until the new year is made current.
 *  - When a year is made current, every student with a booked place in it moves across (alignToYear),
 *    and students who finished the last class become "graduated".
 */

const oid = (v: any) => (v instanceof Types.ObjectId ? v : new Types.ObjectId(String(v)));
function enrollments(conn: Connection): Model<any> {
  return (conn.models['Enrollment'] as Model<any>) || conn.model('Enrollment', EnrollmentSchema);
}

export type YearOutcome = 'promoted' | 'retained' | 'graduated';

export interface YearMove {
  student: any;               // student document or lean object (needs _id, school, currentClass, currentSection, rollNumber)
  fromYear: any;
  toYear?: any;               // not needed when graduating
  fromClass: any;
  fromSection?: string;
  toClass?: any;              // retained → same class
  toSection?: string;
  outcome: YearOutcome;
  percentage?: number;
  remarks?: string;
  by?: any;
}

/** Records the year-end outcome and books (or, for the current year, starts) next year's place. */
export async function moveToNextYear(conn: Connection, m: YearMove): Promise<void> {
  const E = enrollments(conn);
  const S = conn.models['Student'] as Model<any>;
  const Y = conn.models['AcademicYear'] as Model<any>;
  const s = m.student;
  const fromYear = oid(m.fromYear);
  const fromSection = m.fromSection ?? s.currentSection ?? '';
  const status = m.outcome === 'graduated' ? 'completed' : m.outcome;
  const result = m.outcome;

  // 1. this year's place gets its outcome (the active one; or a new record if there was none)
  const cur = await E.findOne({ student: s._id, academicYear: fromYear, status: 'active' });
  const outcomeSet: any = { status, result, remarks: m.remarks || label(m.outcome) };
  if (m.percentage != null) outcomeSet.percentage = m.percentage;
  if (cur) await E.updateOne({ _id: cur._id }, { $set: outcomeSet });
  else await E.create({ school: s.school, student: s._id, academicYear: fromYear, class: oid(m.fromClass), section: fromSection, rollNumber: s.rollNumber || '', enrollmentDate: new Date(), ...outcomeSet });

  // 2. a line in the student's own history
  await S.collection.updateOne({ _id: s._id }, {
    $push: { academicHistory: { academicYear: fromYear, class: oid(m.fromClass), section: fromSection, rollNumber: s.rollNumber || '', result, percentage: m.percentage, remarks: m.remarks || label(m.outcome) } } as any,
  });

  if (m.outcome === 'graduated' || !m.toYear) return;

  // 3. next year's place (booked)
  const toYear = oid(m.toYear);
  const toClass = oid(m.toClass || m.fromClass);
  const toSection = m.toSection ?? fromSection;
  await E.findOneAndUpdate(
    { student: s._id, academicYear: toYear, status: 'active' },
    {
      $set: {
        school: s.school, class: toClass, section: toSection, ...(m.by ? { enrolledBy: oid(m.by) } : {}),
        previousEnrollment: { academicYear: fromYear, class: oid(m.fromClass), section: fromSection, rollNumber: s.rollNumber || '' },
        remarks: m.outcome === 'retained' ? 'Kept back in the same class' : 'Promoted from last year',
      },
      $setOnInsert: { enrollmentDate: new Date(), rollNumber: '' },
    },
    { upsert: true },
  );

  // 4. only when the new year is already running does the student move now
  const y = Y ? await Y.findById(toYear).select('isCurrent').lean<any>() : null;
  if (y?.isCurrent) {
    await S.collection.updateOne({ _id: s._id }, { $set: { currentClass: toClass, currentSection: toSection, currentAcademicYear: toYear, rollNumber: '' } });
  }
}

/** Takes back a year-end decision while the new year has not started. */
export async function undoMove(conn: Connection, studentId: any, fromYear: any, toYear: any): Promise<boolean> {
  const E = enrollments(conn);
  const S = conn.models['Student'] as Model<any>;
  const sid = oid(studentId), fy = oid(fromYear), ty = oid(toYear);
  const done = await E.findOne({ student: sid, academicYear: fy, $or: [{ result: { $in: ['promoted', 'retained', 'graduated'] } }, { status: { $in: ['promoted', 'retained'] } }] });
  if (!done) return false;
  await E.deleteMany({ student: sid, academicYear: ty, status: 'active', 'previousEnrollment.academicYear': fy });
  await E.updateOne({ _id: done._id }, { $set: { status: 'active' }, $unset: { result: '', percentage: '' } });
  await S.collection.updateOne({ _id: sid }, { $pull: { academicHistory: { academicYear: fy } } as any });
  // in case the student had already been moved (older behaviour): put them back where this year's place is
  await S.collection.updateOne({ _id: sid }, { $set: { currentClass: done.class, currentSection: done.section || '', currentAcademicYear: fy } });
  return true;
}

/**
 * Makes every student's "now" match their place in this year (run when a year becomes current):
 * booked students move into their new class; students who finished the last class become graduated.
 */
export async function alignToYear(conn: Connection, yearId: any): Promise<{ moved: number; graduated: number }> {
  const E = enrollments(conn);
  const S = conn.models['Student'] as Model<any>;
  const Y = conn.models['AcademicYear'] as Model<any>;
  if (!S) return { moved: 0, graduated: 0 };
  const year = oid(yearId);
  // where each student sits in this year: the active place, else the place whose result is already decided
  const rows: any[] = await E.find({ academicYear: year, $or: [{ status: { $in: ['active', 'promoted', 'retained', 'passed', 'failed'] } }, { status: 'completed', result: 'graduated' }] })
    .select('student class section rollNumber status result updatedAt').lean();
  const best = new Map<string, any>();
  for (const r of rows) {
    const b = best.get(String(r.student));
    if (!b || (r.status === 'active' && b.status !== 'active') || (r.status === b.status && +new Date(r.updatedAt) > +new Date(b.updatedAt))) best.set(String(r.student), r);
  }
  const places = [...best.values()];
  const ops: any[] = places.map((p) => ({
    updateOne: {
      filter: { _id: p.student, status: { $in: ['active', 'suspended', 'transferred_in', ...(p.result === 'graduated' ? ['graduated'] : [])] } },
      // going back to a year in which a graduate was still at school makes them a current student again
      update: { $set: { currentClass: p.class, currentSection: p.section || '', currentAcademicYear: year, rollNumber: p.rollNumber || '', ...(p.result === 'graduated' ? { status: 'active' } : {}) } },
    },
  }));
  let moved = 0;
  for (let i = 0; i < ops.length; i += 500) {
    const r = await S.collection.bulkWrite(ops.slice(i, i + 500), { ordered: false });
    moved += r.modifiedCount || 0;
  }
  // graduates: finished the last class in the year just before this one and have no place now
  let graduated = 0;
  const y: any = Y ? await Y.findById(year).select('startDate').lean() : null;
  if (y?.startDate) {
    const prev: any = await Y.findOne({ startDate: { $lt: y.startDate } }).sort({ startDate: -1 }).select('_id').lean();
    if (prev) {
      const grads = await E.distinct('student', { academicYear: prev._id, result: 'graduated' });
      const placed = new Set((await E.distinct('student', { academicYear: year })).map(String));
      const ids = grads.filter((g: any) => !placed.has(String(g)));
      if (ids.length) graduated = (await S.collection.updateMany({ _id: { $in: ids }, status: 'active' }, { $set: { status: 'graduated' } })).modifiedCount || 0;
    }
  }
  return { moved, graduated };
}

function label(o: YearOutcome) {
  return o === 'promoted' ? 'Promoted' : o === 'retained' ? 'Kept back' : 'Finished school (graduated)';
}
