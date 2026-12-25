import { Connection, Model, Query, Schema, Types } from 'mongoose';

/**
 * Keeps every reference field (school, class, student, teacher …) stored as a real ObjectId.
 *
 * Background: the schemas used to declare these fields as `type: Types.ObjectId`, which
 * @nestjs/mongoose silently turns into "Mixed". Whatever the code passed in was saved as-is,
 * so some records hold text ids and others real ids, and a search with one kind misses the other.
 * The schemas now use Schema.Types.ObjectId; this file repairs old data and makes
 * aggregation `$match` stages cast ids the same way normal queries do.
 */

const HEX = /^[0-9a-fA-F]{24}$/;
const MARK = 'objectid-tidy-v1';

/** Paths in a schema that hold ObjectIds, e.g. ['school', 'parents.$', 'academicHistory.$.class']. */
export function objectIdPaths(schema: Schema, prefix = ''): string[] {
  const out: string[] = [];
  schema.eachPath((path, type: any) => {
    const full = prefix + path;
    if (type.instance === 'ObjectId' && path !== '_id') out.push(full);
    else if (type.instance === 'Array' && type.caster?.instance === 'ObjectId') out.push(full + '.$');
    if (type.schema) out.push(...objectIdPaths(type.schema, full + (type.instance === 'Array' ? '.$.' : '.')));
  });
  return out;
}

/** Turns hex strings at the given path into ObjectIds. Returns true when something changed. */
function fix(node: any, parts: string[]): boolean {
  if (node == null || typeof node !== 'object') return false;
  const [head, ...rest] = parts;
  if (head === '$') {
    if (!Array.isArray(node)) return false;
    let changed = false;
    node.forEach((v, i) => {
      if (!rest.length) { if (typeof v === 'string' && HEX.test(v)) { node[i] = new Types.ObjectId(v); changed = true; } }
      else if (fix(v, rest)) changed = true;
    });
    return changed;
  }
  if (!rest.length) {
    const v = node[head];
    if (typeof v === 'string' && HEX.test(v)) { node[head] = new Types.ObjectId(v); return true; }
    return false;
  }
  return fix(node[head], rest);
}

/**
 * Lists inside records that are stored free-form (schema type Object) but hold ids.
 * The schema cannot cast these, so hooks below do it on save, update and search.
 */
export const EMBEDDED_IDS: Record<string, string[]> = {
  Attendance: ['records.$.student', 'changes.$.by', 'changes.$.items.$.student'],
  Class: ['sections.$.classTeacher', 'promotionCriteria.mandatorySubjects.$'],
  Enrollment: ['previousEnrollment.academicYear', 'previousEnrollment.class'],
  Fee: ['payments.$.receivedBy', 'adjustments.$.adjustmentId', 'changeLog.$.by'],
  Notification: ['delivery.$.recipient', 'acknowledgements.$.user', 'readBy.$.user'],
  Result: ['subjects.$.subject'],
  Student: ['academicHistory.$.academicYear', 'academicHistory.$.class'],
};
const embeddedOf = new WeakMap<Schema, string[]>();

const canon = (key: string) => key.split('.').map((s) => (/^\d+$/.test(s) || /^\$(\[.*\])?$/.test(s) ? '$' : s)).join('.');
const toId = (v: any) => (typeof v === 'string' && HEX.test(v) ? new Types.ObjectId(v) : v);

/** Fixes one written value whose key is `key` (e.g. 'records', 'records.2.student', 'previousEnrollment'). */
function fixWritten(key: string, value: any, paths: string[]): any {
  const k = canon(key);
  for (const p of paths) {
    if (p === k) value = toId(value);
    else if (p.startsWith(k + '.')) {
      const box = { v: value };
      fix(box, ['v', ...p.slice(k.length + 1).split('.')]);
      value = box.v;
    }
  }
  return value;
}

function fixUpdate(u: any, paths: string[]) {
  if (!u || typeof u !== 'object' || Array.isArray(u)) return;
  for (const k of Object.keys(u)) if (!k.startsWith('$')) u[k] = fixWritten(k, u[k], paths);
  for (const op of ['$set', '$setOnInsert']) if (u[op]) for (const k of Object.keys(u[op])) u[op][k] = fixWritten(k, u[op][k], paths);
  for (const op of ['$push', '$addToSet']) {
    if (!u[op]) continue;
    for (const k of Object.keys(u[op])) {
      const v = u[op][k];
      if (v && typeof v === 'object' && Array.isArray(v.$each)) v.$each = fixWritten(k, v.$each, paths);
      else u[op][k] = fixWritten(k, [v], paths)[0];
    }
  }
}

/** Search values on these paths become ObjectIds too, so a text id still finds the record. */
function fixFilter(f: any, dotted: Set<string>, prefix = '') {
  if (!f || typeof f !== 'object') return;
  for (const k of Object.keys(f)) {
    if (k === '$and' || k === '$or' || k === '$nor') { (f[k] || []).forEach((x: any) => fixFilter(x, dotted, prefix)); continue; }
    if (k.startsWith('$')) continue;
    const full = canon(prefix + k).replace(/\.\$/g, '');
    const v = f[k];
    if (dotted.has(full)) {
      if (typeof v === 'string') f[k] = toId(v);
      else if (v && typeof v === 'object' && !(v instanceof Types.ObjectId)) {
        for (const op of ['$eq', '$ne']) if (op in v) v[op] = toId(v[op]);
        for (const op of ['$in', '$nin', '$all']) if (Array.isArray(v[op])) v[op] = v[op].map(toId);
      }
    } else if (v && typeof v === 'object' && v.$elemMatch) fixFilter(v.$elemMatch, dotted, full + '.');
  }
}

export function addEmbeddedIdHooks(schema: Schema, paths: string[]) {
  if (embeddedOf.has(schema)) return;
  embeddedOf.set(schema, paths);
  const roots = [...new Set(paths.map((p) => p.split('.')[0]))];
  const dotted = new Set(paths.map((p) => p.replace(/\.\$/g, '')));
  schema.pre('save', function (this: any) {
    for (const r of roots) {
      const v = this.get(r);
      if (v == null) continue;
      const plain = typeof v.toObject === 'function' ? v.toObject() : v;
      const box = { [r]: plain };
      let changed = false;
      for (const p of paths) if (p.split('.')[0] === r && fix(box, p.split('.'))) changed = true;
      if (changed) { this.set(r, box[r]); this.markModified(r); }
    }
  });
  schema.pre('insertMany', function (next: any, docs: any[]) {
    for (const d of Array.isArray(docs) ? docs : [docs]) fixUpdate(d, paths);
    next();
  });
  const updates = ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne'] as const;
  schema.pre(updates as any, function (this: any) { if (typeof this.getUpdate === "function") fixUpdate(this.getUpdate(), paths); });
  const reads = ['find', 'findOne', 'countDocuments', 'distinct', 'deleteOne', 'deleteMany', 'findOneAndDelete', ...updates] as const;
  schema.pre(reads as any, function (this: any) { if (typeof this.getFilter === "function") fixFilter(this.getFilter(), dotted); });
}

/** One pass over a single model's collection. Returns how many documents were repaired. */
async function tidyModel(model: Model<any>): Promise<number> {
  const paths = [...objectIdPaths(model.schema), ...(embeddedOf.get(model.schema) || [])];
  if (!paths.length) return 0;
  const dotted = [...new Set(paths.map((p) => p.replace(/\.\$/g, '')))];
  const roots = [...new Set(dotted.map((p) => p.split('.')[0]))];
  const filter = { $or: dotted.map((p) => ({ [p]: { $type: 'string' } })) };
  const projection = Object.fromEntries(roots.map((r) => [r, 1]));
  let fixed = 0;
  let ops: any[] = [];
  const flush = async () => {
    if (!ops.length) return;
    // ordered:false so one clash (e.g. a unique index) does not stop the rest
    const res = await model.collection.bulkWrite(ops, { ordered: false }).catch((e: any) => e?.result ?? null);
    fixed += res?.modifiedCount ?? res?.nModified ?? 0;
    ops = [];
  };
  for await (const doc of model.collection.find(filter, { projection })) {
    const changed = new Set<string>();
    for (const p of paths) if (fix(doc, p.split('.'))) changed.add(p.split('.')[0]);
    if (changed.size) ops.push({ updateOne: { filter: { _id: doc._id }, update: { $set: Object.fromEntries([...changed].map((r) => [r, doc[r]])) } } });
    if (ops.length >= 500) await flush();
  }
  await flush();
  return fixed;
}

const running = new WeakMap<Connection, Promise<void>>();

/** Repairs every model on this connection once (remembered in the `_maintenance` collection). */
export function tidyObjectIds(conn: Connection, log?: (m: string) => void): Promise<void> {
  if (!running.has(conn)) {
    running.set(conn, (async () => {
      const maint = conn.collection('_maintenance');
      if (await maint.findOne({ _id: MARK as any })) return;
      const done: string[] = [];
      for (const name of conn.modelNames()) {
        try {
          const n = await tidyModel(conn.model(name));
          if (n) done.push(`${name} ${n}`);
        } catch (e: any) {
          log?.(`Id tidy skipped ${name}: ${e?.message}`);
        }
      }
      await maint.updateOne({ _id: MARK as any }, { $set: { at: new Date(), fixed: done } }, { upsert: true });
      if (done.length) log?.(`Stored ids tidied in ${conn.name}: ${done.join(', ')}`);
    })().catch((e) => { running.delete(conn); log?.(`Id tidy failed in ${conn.name}: ${e?.message}`); }));
  }
  return running.get(conn)!;
}

const RESHAPE = ['$group', '$project', '$replaceRoot', '$replaceWith', '$addFields', '$set', '$unset', '$facet', '$bucket', '$bucketAuto', '$sortByCount'];

/**
 * Global plugin: aggregation `$match` stages get the same id casting as find().
 * Stops at the first stage that reshapes documents, because field names may mean something else after it.
 */
export function castAggregateMatch(schema: Schema) {
  schema.pre('aggregate', function (this: any) {
    const model = this.model?.();
    if (!model) return;
    for (const stage of this.pipeline()) {
      const op = Object.keys(stage)[0];
      if (RESHAPE.includes(op) || op === '$lookup') break;
      if (op !== '$match' || !stage.$match) continue;
      try {
        const q: any = new (Query as any)({}, {}, model, model.collection);
        stage.$match = q.cast(model, { ...stage.$match });
        const emb = embeddedOf.get(model.schema);
        if (emb) fixFilter(stage.$match, new Set(emb.map((p) => p.replace(/\.\$/g, ''))));
      } catch {
        /* leave the stage as written */
      }
    }
  });
}
