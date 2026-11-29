/**
 * Database Seed Script - Platform Admin Only
 * 
 * This script creates the platform admin user and a school with admin user only.
 * All other data (teachers, subjects, classes, students) must be created through the API.
 *
 * Usage:  node seed.js
 *
 * After running, log in with:
 *   Platform Admin:
 *     Email:    admin@platform.com
 *     Password: Admin123!
 *
 *   School Admin:
 *     Email:    admin@school.com
 *     Password: Admin123!
 *     School:   SIA-001
 */

const http = require('http');
require('dotenv').config();

const PORT = process.env.PORT || process.env.SERVER_PORT || 4500;
const BASE = `http://127.0.0.1:${PORT}`;
const PLATFORM_DB = process.env.MONGODB_PLATFORM_DB || 'school-platform';

// Hardcoded credentials - only for initial platform admin
const PLATFORM_ADMIN_EMAIL = 'admin@platform.com';
const PLATFORM_ADMIN_PASSWORD = 'Admin123!';
const SCHOOL_ADMIN_EMAIL = 'admin@school.com';
const SCHOOL_ADMIN_PASSWORD = 'Admin123!';

let TOKEN = '';

// ── helpers ──────────────────────────────────────────────────────────
function request(method, path, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, BASE);
    const data = body ? JSON.stringify(body) : null;
    const headers = { 'Content-Type': 'application/json' };
    if (TOKEN) headers['Authorization'] = `Bearer ${TOKEN}`;
    if (data) headers['Content-Length'] = Buffer.byteLength(data);

    const req = http.request(
      { hostname: url.hostname, port: url.port, path: url.pathname, method, headers },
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

// ── create platform admin user ──────────────────────────────────────
async function createPlatformAdmin() {
  const { MongoClient, ObjectId } = require('mongodb');
  const bcrypt = require('bcrypt');
  
  const client = await MongoClient.connect('mongodb://localhost:27017');
  const platformDb = client.db(PLATFORM_DB);
  
  // Check if platform admin already exists
  const existing = await platformDb.collection('users').findOne({ email: PLATFORM_ADMIN_EMAIL });
  if (existing) {
    console.log('✓ Platform admin already exists');
    await client.close();
    return;
  }
  
  // Hash password
  const password = await bcrypt.hash(PLATFORM_ADMIN_PASSWORD, 10);
  
  // Create platform admin user in main database
  const adminUser = {
    _id: new ObjectId(),
    firstName: 'Platform',
    lastName: 'Admin',
    email: PLATFORM_ADMIN_EMAIL,
    password: password,
    role: 'platform_admin',
    school: null,
    isPlatformAdmin: true,
    isSuperAdmin: true,
    permissions: ['*'],
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  await platformDb.collection('users').insertOne(adminUser);
  console.log('✓ Platform admin created in main DB');
  
  await client.close();
}

// ── create school admin user only ──────────────────────────────────
async function createSchoolAdmin() {
  const { MongoClient, ObjectId } = require('mongodb');
  const bcrypt = require('bcrypt');
  
  const client = await MongoClient.connect('mongodb://localhost:27017');
  const platformDb = client.db(PLATFORM_DB);
  
  // Check if school exists
  let school = await platformDb.collection('schools').findOne({ code: 'SIA-001' });
  
  if (!school) {
    // Create new school
    const schoolId = new ObjectId();
    const school = {
      _id: schoolId,
      name: 'Sunrise International Academy',
      code: 'SIA-001',
      slug: 'sunrise-international-academy',
      email: SCHOOL_ADMIN_EMAIL,
      status: 'active',
      isActive: true,
      dbName: 'school_sia_001',
      settings: {
        currency: 'INR',
        timezone: 'Asia/Kolkata',
        dateFormat: 'DD/MM/YYYY',
        workingDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
      },
      features: {
        attendance: true,
        fees: true,
        exams: true,
        notifications: true,
        parentPortal: true,
        studentPortal: true,
      },
      approvedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    await platformDb.collection('schools').insertOne(school);
    console.log('✓ School created in platform DB: SIA-001');
  } else {
    console.log('✓ School already exists: SIA-001');
  }
  
  // Create/Verify tenant database for the school
  const tenantDb = client.db('school_sia_001');
  
  // Check if school admin user already exists
  const existingAdmin = await tenantDb.collection('users').findOne({ email: SCHOOL_ADMIN_EMAIL });
  if (existingAdmin) {
    console.log('✓ School admin already exists');
    await client.close();
    return school;
  }
  
  // Hash password
  const password = await bcrypt.hash(SCHOOL_ADMIN_PASSWORD, 10);
  
  // Create school admin user in tenant database
  const userId = new ObjectId();
  const adminUser = {
    _id: userId,
    firstName: 'Admin',
    lastName: 'User',
    email: SCHOOL_ADMIN_EMAIL,
    password: password,
    role: 'school_admin',
    school: school._id,
    isActive: true,
    isSuperAdmin: true,
    permissions: ['*'],
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  await tenantDb.collection('users').insertOne(adminUser);
  console.log('✓ School admin user created in tenant DB');
  
  // Create default roles if they don't exist
  const roleCount = await tenantDb.collection('roles').countDocuments();
  if (roleCount === 0) {
    const roles = [
      { name: 'school_admin', displayName: 'School Administrator', permissions: ['*'], isDefault: false, isSystemRole: true },
      { name: 'teacher', displayName: 'Teacher', permissions: ['result:create', 'result:view', 'result:update', 'attendance:create', 'attendance:view', 'student:view', 'class:view'], isDefault: false, isSystemRole: true },
      { name: 'student', displayName: 'Student', permissions: ['result:view', 'attendance:view'], isDefault: true, isSystemRole: true },
    ];
    await tenantDb.collection('roles').insertMany(roles.map(r => ({ ...r, _id: new ObjectId(), createdAt: new Date(), updatedAt: new Date() })));
    console.log('✓ Default roles created');
  } else {
    console.log('✓ Roles already exist');
  }
  
  // Create default academic year if it doesn't exist
  const ayCount = await tenantDb.collection('academicyears').countDocuments();
  if (ayCount === 0) {
    await tenantDb.collection('academicyears').insertOne({
      _id: new ObjectId(),
      name: '2024-25',
      startDate: new Date('2024-04-01'),
      endDate: new Date('2025-03-31'),
      isCurrent: true,
      school: school._id,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    console.log('✓ Default academic year created');
  } else {
    console.log('✓ Academic year already exists');
  }
  
  await client.close();
  
  return school;
}

// ── seed ─────────────────────────────────────────────────────────────
async function seed() {
  console.log('\n🌱 Initializing platform and school...\n');

  try {
    // 1. Create platform admin user
    console.log('📋 Step 1: Platform Admin Setup');
    await createPlatformAdmin();
    
    // 2. Create school and admin user
    console.log('\n📋 Step 2: School Setup');
    const school = await createSchoolAdmin();
    
    // 3. Test login with platform admin
    console.log('\n📋 Step 3: Testing Logins');
    const platformLoginRes = await post('/v1/auth/login', {
      email: PLATFORM_ADMIN_EMAIL,
      password: PLATFORM_ADMIN_PASSWORD,
    });
    
    if (platformLoginRes.status !== 200 && platformLoginRes.status !== 201) {
      console.error('✗ Platform admin login failed:', platformLoginRes.body?.message);
      process.exit(1);
    }
    TOKEN = platformLoginRes.body?.data?.accessToken || platformLoginRes.body?.accessToken;
    console.log('✓ Platform admin login successful');
    
    // 4. Test login with school admin
    const schoolLoginRes = await post('/v1/auth/login', {
      email: SCHOOL_ADMIN_EMAIL,
      password: SCHOOL_ADMIN_PASSWORD,
      schoolCode: 'SIA-001',
    });
    
    if (schoolLoginRes.status !== 200 && schoolLoginRes.status !== 201) {
      console.error('✗ School admin login failed:', schoolLoginRes.body?.message);
      process.exit(1);
    }
    console.log('✓ School admin login successful');
    
    // 5. Verify school data from database
    console.log('\n📊 Database Verification:');
    const teacherRes = await get('/v1/teachers?limit=1');
    const teacherCount = teacherRes.body?.data?.total ?? teacherRes.body?.data?.data?.length ?? 0;
    console.log(`  ✓ Teachers: ${teacherCount} found`);
    
    const classRes = await get('/v1/classes?limit=1');
    const classCount = classRes.body?.data?.total ?? classRes.body?.data?.data?.length ?? 0;
    console.log(`  ✓ Classes:  ${classCount} found`);
    
    const studentRes = await get('/v1/students?limit=1');
    const studentCount = studentRes.body?.data?.total ?? studentRes.body?.data?.data?.length ?? 0;
    console.log(`  ✓ Students: ${studentCount} found`);
    
    const subjectRes = await get('/v1/subjects?limit=1');
    const subjectCount = subjectRes.body?.data?.total ?? subjectRes.body?.data?.data?.length ?? 0;
    console.log(`  ✓ Subjects: ${subjectCount} found`);

    console.log('\n' + '═'.repeat(70));
    console.log('  ✅ Platform initialized successfully!');
    console.log('');
    console.log('  🔐 Platform Admin Login:');
    console.log(`     Email:    ${PLATFORM_ADMIN_EMAIL}`);
    console.log(`     Password: ${PLATFORM_ADMIN_PASSWORD}`);
    console.log('');
    console.log('  🏫 School Admin Login:');
    console.log(`     Email:    ${SCHOOL_ADMIN_EMAIL}`);
    console.log(`     Password: ${SCHOOL_ADMIN_PASSWORD}`);
    console.log(`     School:   SIA-001`);
    console.log('');
    console.log('  📝 Next Steps:');
    console.log('     1. Log in to the application');
    console.log('     2. Create Teachers via UI');
    console.log('     3. Create Subjects via UI');
    console.log('     4. Create Classes and Sections via UI');
    console.log('     5. Create Students and enroll in classes via UI');
    console.log('');
    console.log('  📚 Or use other seed scripts:');
    console.log('     - node seed-results.js (for exam results)');
    console.log('═'.repeat(70) + '\n');
    
  } catch (err) {
    console.error('✗ Seed failed:', err.message);
    process.exit(1);
  }
}

seed().catch((err) => {
  console.error('❌ Initialization failed:', err.message);
  process.exit(1);
});
