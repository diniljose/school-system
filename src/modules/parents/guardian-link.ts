import { Model, Types } from 'mongoose';

/**
 * Same phone written differently ("+966 56 777 6178", "0567 776178") gives the same key: its last 9 digits.
 * Country codes and a leading 0 are dropped this way.
 */
export function phoneKey(phone?: string | null): string {
  const d = String(phone || '').replace(/\D/g, '');
  return d.length > 9 ? d.slice(-9) : d;
}

const REL = ['father', 'mother', 'guardian', 'other'];

/**
 * Links a student to a parent record built from the guardian details on the student itself.
 * Re-uses a parent with the same phone (brothers and sisters share one family).
 * Returns what happened: created | linked | skipped.
 */
export async function guardianToParent(P: Model<any>, S: Model<any>, s: any, schoolId?: string): Promise<'created' | 'linked' | 'skipped'> {
  const key = phoneKey(s?.guardianPhone);
  if (key.length < 6) return 'skipped';
  const tail = key.slice(-6);
  const near: any[] = await P.find({ phone: { $regex: tail.split('').join('\\D*') } }).select('_id phone children').limit(20).lean();
  const same = near.find(p => phoneKey(p.phone) === key);
  let pid: Types.ObjectId;
  let result: 'created' | 'linked';
  if (same) {
    pid = same._id; result = 'linked';
    await P.updateOne({ _id: pid }, { $addToSet: { children: s._id } });
  } else {
    const parts = String(s.guardianName || '').trim().split(/\s+/).filter(Boolean);
    const rel = String(s.guardianRelation || '').toLowerCase();
    const p: any = await P.create({
      school: schoolId && Types.ObjectId.isValid(schoolId) ? new Types.ObjectId(schoolId) : undefined,
      firstName: parts[0] || 'Parent', lastName: parts.slice(1).join(' ') || s.lastName || '',
      relationship: REL.includes(rel) ? rel : 'guardian', phone: String(s.guardianPhone).trim(),
      children: [s._id], isActive: true, isPrimary: true,
    });
    pid = p._id; result = 'created';
  }
  await S.updateOne({ _id: s._id }, { $addToSet: { parents: pid } });
  return result;
}
