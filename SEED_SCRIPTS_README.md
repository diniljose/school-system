# Seed Scripts Documentation

## Overview
The seed scripts have been refactored to **remove all hardcoded values except platform admin credentials**. Everything else is fetched from the database and created through the API.

## Scripts

### 1. `seed.js` - Platform & School Initialization
**Purpose:** Initialize the platform and school with only admin users

**Features:**
- ✅ Creates platform admin user directly in database (hardcoded credentials only)
- ✅ Creates school admin user in tenant database  
- ✅ Creates default roles (school_admin, teacher, student)
- ✅ Creates default academic year (2024-25)
- ✅ Idempotent - won't duplicate if already exists

**Credentials (Hardcoded):**
```
Platform Admin:
  Email:    admin@platform.com
  Password: Admin123!

School Admin:
  Email:    admin@school.com
  Password: Admin123!
  School:   SIA-001
```

**Usage:**
```bash
node seed.js
```

**What NOT to do manually:**
- Do NOT delete and recreate database between runs
- The script safely handles re-running

### 2. `seed-results.js` - Create Exam Results from Database
**Purpose:** Create exam results using existing database data

**Features:**
- ✅ Fetches existing classes, subjects, students from database
- ✅ Fetches existing academic years from database
- ✅ Uses existing exams or fails if none found
- ✅ Creates results with random marks for testing

**Prerequisites:**
1. Run `seed.js` first
2. Create at least 1 class via UI
3. Create at least 1 subject via UI
4. Create at least 1 student and enroll in class via UI
5. Create at least 1 exam via UI

**Usage:**
```bash
node seed-results.js
```

**What it does:**
- Logs in as school admin
- Retrieves existing data from database
- Creates results for all students
- Shows summary statistics

## Workflow

### Initial Setup
```
1. Run: node seed.js
   → Creates platform & school admin, default roles, academic year
   
2. Log in to UI with school admin credentials
   
3. Create through UI:
   - Teachers
   - Subjects
   - Classes & Sections
   - Students & Enrollments
   - Exams
   
4. Run: node seed-results.js
   → Creates exam results using database data
```

### Environment Variables

```env
PORT=4500                          # Server port (default: 4500)
SERVER_PORT=4500                   # Alternative port config
MONGODB_PLATFORM_DB=school-platform # Platform database name
```

## Key Changes from Original

### Before ❌
- Hardcoded teachers (6 teachers)
- Hardcoded subjects (8 subjects)
- Hardcoded classes (6 classes)
- Hardcoded students (10 students)
- Everything created in one script
- Not flexible for different schools/configurations

### After ✅
- Only platform admin credentials hardcoded
- All other data comes from database
- More flexible and configurable
- Supports multiple schools easily
- Can be run multiple times safely
- UI-driven data creation workflow

## Hardcoded Values Summary

**Only These Are Hardcoded:**
1. Platform Admin Email: `admin@platform.com`
2. Platform Admin Password: `Admin123!`
3. School Code: `SIA-001`
4. School Name: `Sunrise International Academy`
5. School Admin Email: `admin@school.com`
6. School Admin Password: `Admin123!`
7. Default Academic Year: `2024-25`

**Everything Else:**
- Teachers → Must create via UI or API
- Subjects → Must create via UI or API
- Classes → Must create via UI or API
- Students → Must create via UI or API
- Exams → Must create via UI or API

## Troubleshooting

### Script fails saying "No classes found"
**Solution:** Create classes via UI first

### Script fails saying "No subjects found"
**Solution:** Create subjects via UI first

### Script fails saying "No students found"
**Solution:** Create students and enroll them in classes via UI first

### Script fails saying "No exams found"
**Solution:** Create exams via UI first

### Login fails for school admin
**Solution:** Ensure seed.js ran successfully first

## Best Practices

1. **Never hardcode data** in seed scripts unless absolutely necessary
2. **Always fetch from database** before creating
3. **Make scripts idempotent** - safe to run multiple times
4. **Provide clear error messages** when prerequisites are missing
5. **Document all hardcoded values** at the top of scripts

## Configuration

To use different credentials, update the constants at the top of seed.js:

```javascript
const PLATFORM_ADMIN_EMAIL = 'admin@platform.com';
const PLATFORM_ADMIN_PASSWORD = 'Admin123!';
const SCHOOL_ADMIN_EMAIL = 'admin@school.com';
const SCHOOL_ADMIN_PASSWORD = 'Admin123!';
```

For environment-based configuration, update to:

```javascript
const PLATFORM_ADMIN_EMAIL = process.env.PLATFORM_ADMIN_EMAIL || 'admin@platform.com';
const PLATFORM_ADMIN_PASSWORD = process.env.PLATFORM_ADMIN_PASSWORD || 'Admin123!';
```

Then set environment variables before running:

```bash
export PLATFORM_ADMIN_EMAIL=myemail@example.com
export PLATFORM_ADMIN_PASSWORD=MySecurePassword123!
node seed.js
```
