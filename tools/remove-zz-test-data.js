// One-off: removes the "ZZ" test records made while testing the phone app (1 Jan 2027),
// which the app itself refuses to delete because a student took the test.
// It only touches these exact records, and only if their names still start with "ZZ".
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env.dev') });
const mongoose = require('mongoose');

const SCHOOL = 'AEM-6043';
const PAPER = '6b37c070647e9bbac67fe7bb';   // "ZZ Quick quiz"
const STUDENT = '6b37bfdd647e9bbac67fe597'; // "ZZ Kid"

(async () => {
  const uri = process.env.SERVER_DB_URI || process.env.MONGODB_URI || 'mongodb://localhost:27017/school-platform';
  const base = uri.substring(0, uri.lastIndexOf('/'));
  const q = uri.includes('?') ? uri.substring(uri.indexOf('?')) : '';
  const dbName = 'school_' + SCHOOL.toLowerCase().replace(/[^a-z0-9]/g, '_');
  const conn = await mongoose.createConnection(base + '/' + dbName + q).asPromise();
  const db = conn.db;
  const id = (x) => new mongoose.Types.ObjectId(x);

  const paper = await db.collection('test_papers').findOne({ _id: id(PAPER) });
  const kid = await db.collection('students').findOne({ _id: id(STUDENT) });
  if (paper && !/^ZZ/.test(paper.title || '')) throw new Error('Stopped: the test paper is not a ZZ test record.');
  if (kid && kid.firstName !== 'ZZ') throw new Error('Stopped: the student is not the ZZ test student.');

  const a = await db.collection('test_attempts').deleteMany({ paper: id(PAPER), student: id(STUDENT) });
  const p = paper ? await db.collection('test_papers').deleteOne({ _id: id(PAPER) }) : { deletedCount: 0 };
  const g = kid ? await db.collection('student_goals').deleteMany({ student: id(STUDENT) }) : { deletedCount: 0 };
  const r = kid ? await db.collection('revision_progress').deleteMany({ student: id(STUDENT) }) : { deletedCount: 0 };

  console.log('');
  console.log('  Removed ' + a.deletedCount + ' test attempt, ' + p.deletedCount + ' test paper, ' + g.deletedCount + ' goal, ' + r.deletedCount + ' revision ticks.');
  console.log('  Nothing else was changed. You can close this window.');
  await conn.close();
})().catch((e) => { console.log('\n  ' + (e.message || e)); process.exit(1); });
