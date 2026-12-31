import { Connection } from 'mongoose';

const DAY = 86_400_000;
const roundToDay = (d: Date) => new Date(Math.floor((+new Date(d) + DAY / 2) / DAY) * DAY);

/**
 * One-time repair (per school database): every attendance register is moved to its calendar date at 00:00 UTC.
 * Older versions saved "the server computer's midnight", so one day could be stored as 21:00Z, 18:30Z or 00:00Z,
 * and the same class + day could end up with two registers. Registers that land on the same class, section,
 * subject, period and day are merged into one (for each student the most recently saved mark wins).
 */
export async function repairAttendanceDays(connection: Connection, log: (m: string) => void): Promise<void> {
  const db = connection.db;
  if (!db) return;
  const meta = db.collection('app_meta');
  if (await meta.findOne({ _id: 'attendanceDays' as any })) return;
  const col = db.collection('attendances');
  const off: any[] = await col.aggregate([
    { $match: { date: { $type: 'date' } } },
    { $project: { class: 1, section: 1, subject: 1, period: 1, date: 1, ms: { $mod: [{ $toLong: '$date' }, DAY] } } },
    { $match: { ms: { $ne: 0 } } },
  ]).toArray();
  let moved = 0, merged = 0;
  for (const doc of off) {
    const day = roundToDay(doc.date);
    const same: any[] = await col.find({
      _id: { $ne: doc._id }, class: doc.class, section: doc.section,
      subject: doc.subject ?? null, period: doc.period ?? null,
      date: { $gte: new Date(+day - DAY / 2), $lt: new Date(+day + DAY / 2) },
    }).toArray();
    const self: any = await col.findOne({ _id: doc._id });
    if (!self) continue;                                   // already merged into another register
    const group = [self, ...same].sort((a, b) => +new Date(a.updatedAt || a.createdAt || 0) - +new Date(b.updatedAt || b.createdAt || 0));
    const keep = group[group.length - 1];
    if (group.length > 1) {
      const byStudent = new Map<string, any>();
      for (const g of group) for (const r of g.records || []) if (r?.student) byStudent.set(String(r.student), r);   // newest wins
      const others = group.filter(g => String(g._id) !== String(keep._id)).map(g => g._id);
      await col.deleteMany({ _id: { $in: others } });
      await col.updateOne({ _id: keep._id }, { $set: { date: day, records: [...byStudent.values()] } });
      merged += others.length;
    } else {
      await col.updateOne({ _id: keep._id }, { $set: { date: day } });
    }
    moved++;
  }
  await meta.updateOne({ _id: 'attendanceDays' as any }, { $set: { at: new Date(), moved, merged } }, { upsert: true });
  if (moved || merged) log(`attendance dates repaired: ${moved} registers moved to their calendar day, ${merged} duplicates merged`);
}
