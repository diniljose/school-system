/**
 * Database Seed Script for Results Testing
 * Creates exam results using data from the database.
 * All exam, student, class, and subject data is fetched from the database.
 *
 * Usage:  node seed-results.js
 *
 * Prerequisites: Run seed.js first to create the base school structure
 * Then create teachers, subjects, classes, and students through the UI
 * Then create exams through the UI
 *
 * Login:
 *   Email: admin@school.com
 *   Password: Admin123!
 */

const http = require('http');
require('dotenv').config();

const PORT = process.env.PORT || process.env.SERVER_PORT || 4500;
const BASE = `http://127.0.0.1:${PORT}`;

// Hardcoded credentials only
const SCHOOL_ADMIN_EMAIL = 'admin@school.com';
const SCHOOL_ADMIN_PASSWORD = 'Admin123!';
const SCHOOL_CODE = 'SIA-001';

let TOKEN = '';
let schoolId = '';

// ── helpers ──────────────────────────────────────────────────────────
function request(method, path, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, BASE);
    const data = body ? JSON.stringify(body) : null;
    const headers = { 'Content-Type': 'application/json' };
    if (TOKEN) headers['Authorization'] = `Bearer ${TOKEN}`;
    if (data) headers['Content-Length'] = Buffer.byteLength(data);

    const req = http.request(
      { hostname: url.hostname, port: url.port, path: url.pathname + url.search, method, headers },
      (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, body: JSON.parse(raw) });
          } catch {
            resolve({ status: res.statusCode, body: raw });
          }
        });
      },
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

const post = (p, b) => request('POST', p, b);
const get = (p) => request('GET', p);

// ── seed results ─────────────────────────────────────────────────────
async function seedResults() {
  console.log('\n🌱 Seeding exam results...\n');

  try {
    // 1. Login as school admin
    console.log('📋 Step 1: Authentication');
    const loginRes = await post('/v1/auth/login', {
      email: SCHOOL_ADMIN_EMAIL,
      password: SCHOOL_ADMIN_PASSWORD,
      schoolCode: SCHOOL_CODE,
    });
    if (loginRes.status !== 200 && loginRes.status !== 201) {
      console.error('✗ Login failed:', loginRes.body?.message || loginRes.body);
      console.log('\n⚠️  Please run seed.js first to create the school structure.');
      process.exit(1);
    }
    TOKEN = loginRes.body?.data?.accessToken || loginRes.body?.accessToken;
    schoolId = loginRes.body?.data?.user?.school || loginRes.body?.user?.school;
    console.log('✓ Logged in as school admin, school:', schoolId);

    // 2. Get existing classes
    console.log('\n📋 Step 2: Fetching Base Data');
    const classRes = await get('/v1/classes?limit=100');
    const classes = classRes.body?.data?.data || classRes.body?.data || [];
    console.log(`✓ Found ${classes.length} classes`);

    if (classes.length === 0) {
      console.error('✗ No classes found.');
      console.log('⚠️  Please create classes through the UI first.');
      process.exit(1);
    }

    // 3. Get existing subjects
    const subjectRes = await get('/v1/subjects?limit=100');
    const subjects = subjectRes.body?.data?.data || subjectRes.body?.data || [];
    console.log(`✓ Found ${subjects.length} subjects`);

    if (subjects.length === 0) {
      console.error('✗ No subjects found.');
      console.log('⚠️  Please create subjects through the UI first.');
      process.exit(1);
    }

    // 4. Get existing students
    const studentRes = await get('/v1/students?limit=100');
    const students = studentRes.body?.data?.data || studentRes.body?.data || [];
    console.log(`✓ Found ${students.length} students`);

    if (students.length === 0) {
      console.error('✗ No students found.');
      console.log('⚠️  Please create and enroll students through the UI first.');
      process.exit(1);
    }

    // 5. Get or create academic year
    console.log('\n📋 Step 3: Academic Year');
    let academicYearId;
    const ayRes = await get('/v1/academic-years?limit=1');
    const academicYears = ayRes.body?.data?.data || ayRes.body?.data || [];
    
    if (academicYears.length > 0) {
      academicYearId = academicYears[0]._id;
      console.log(`✓ Using academic year: ${academicYears[0].name}`);
    } else {
      console.error('✗ No academic year found.');
      console.log('⚠️  Academic year should exist from seed.js. Check database.');
      process.exit(1);
    }

    // 6. Get existing exams or create if needed
    console.log('\n📋 Step 4: Exam Setup');
    let examId;
    const examsRes = await get('/v1/exams?limit=10&status=completed');
    const exams = examsRes.body?.data?.data || examsRes.body?.data || [];
    
    if (exams.length > 0) {
      examId = exams[0]._id;
      console.log(`✓ Using existing exam: ${exams[0].name}`);
    } else {
      // Try to get any exam
      const allExamsRes = await get('/v1/exams?limit=10');
      const allExams = allExamsRes.body?.data?.data || allExamsRes.body?.data || [];
      if (allExams.length > 0) {
        examId = allExams[0]._id;
        console.log(`✓ Using existing exam: ${allExams[0].name}`);
      } else {
        console.error('✗ No exams found.');
        console.log('⚠️  Please create an exam through the UI first.');
        process.exit(1);
      }
    }

    // 7. Create results for students
    console.log('\n📋 Step 5: Creating Results');
    let resultsCreated = 0;
    let resultsSkipped = 0;

    for (const student of students) {
      const classId = student.currentClass?._id || student.currentClass;
      const section = student.currentSection || 'A';

      if (!classId) {
        console.log(`  ⚠️  Student ${student.firstName} has no class assigned, skipping`);
        continue;
      }

      // Generate random marks for each subject
      const subjectResults = subjects.map((subj) => {
        const maxMarks = 100;
        const obtainedMarks = Math.floor(Math.random() * 61) + 40; // 40-100 marks
        const percentage = (obtainedMarks / maxMarks) * 100;
        const isPassed = obtainedMarks >= 40;
        let grade;
        if (percentage >= 90) grade = 'A+';
        else if (percentage >= 80) grade = 'A';
        else if (percentage >= 70) grade = 'B+';
        else if (percentage >= 60) grade = 'B';
        else if (percentage >= 50) grade = 'C';
        else if (percentage >= 40) grade = 'D';
        else grade = 'F';

        return {
          subject: subj._id,
          maxMarks: maxMarks,
          obtainedMarks: obtainedMarks,
          grade: grade,
          isPassed: isPassed,
        };
      });

      const totalMarks = subjectResults.reduce((sum, s) => sum + s.maxMarks, 0);
      const obtainedMarks = subjectResults.reduce((sum, s) => sum + s.obtainedMarks, 0);
      const percentage = totalMarks > 0 ? (obtainedMarks / totalMarks) * 100 : 0;

      let overallGrade;
      if (percentage >= 90) overallGrade = 'A+';
      else if (percentage >= 80) overallGrade = 'A';
      else if (percentage >= 70) overallGrade = 'B+';
      else if (percentage >= 60) overallGrade = 'B';
      else if (percentage >= 50) overallGrade = 'C';
      else if (percentage >= 40) overallGrade = 'D';
      else overallGrade = 'F';

      const resultRes = await post('/v1/results', {
        exam: examId,
        student: student._id,
        class: classId,
        academicYear: academicYearId,
        subjects: subjectResults,
        isPublished: true,
      });

      if (resultRes.status === 201) {
        resultsCreated++;
        console.log(`  ✓ Result for ${student.firstName} ${student.lastName}: ${percentage.toFixed(1)}% (${overallGrade})`);
      } else if (resultRes.body?.message?.includes('already exists') || resultRes.status === 409) {
        resultsSkipped++;
        console.log(`  ⚠️  Result already exists for ${student.firstName} ${student.lastName}`);
      } else {
        console.log(`  ✗ Failed for ${student.firstName}: ${resultRes.status}`, resultRes.body?.message);
      }
    }

    // 8. Summary
    console.log(`\n✓ ${resultsCreated} results created, ${resultsSkipped} skipped (already exist)`);

    // 9. Verify results
    console.log('\n📊 Database Verification:');
    const resultsList = await get('/v1/results?limit=100');
    const resultCount = resultsList.body?.data?.total ?? resultsList.body?.data?.data?.length ?? 0;
    console.log(`  ✓ Results: ${resultCount} found`);

    console.log('\n' + '═'.repeat(70));
    console.log('  ✅ Results seeded successfully!');
    console.log('');
    console.log('  You can now test:');
    console.log('    1. Results list - should show student names and classes');
    console.log('    2. Report cards - click 📄 icon to see specific exam results');
    console.log('    3. Analytics - select exam and class to see statistics');
    console.log('═'.repeat(70) + '\n');
    
  } catch (err) {
    console.error('❌ Seed failed:', err.message);
    process.exit(1);
  }
}

seedResults().catch((err) => {
  console.error('❌ Seed failed:', err.message);
  process.exit(1);
});
