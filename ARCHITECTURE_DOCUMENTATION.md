# NestJS School Management Application - Complete Architecture Documentation

**Generated**: May 17, 2026  
**Application**: School Management System (Multi-Tenant)  
**Framework**: NestJS with MongoDB & Mongoose

---

## Table of Contents
1. [Overview](#overview)
2. [Database Schemas](#database-schemas)
3. [Module Structure](#module-structure)
4. [API Endpoints](#api-endpoints)
5. [Entity Relationships](#entity-relationships)
6. [Authentication & Authorization Flow](#authentication--authorization-flow)
7. [Middleware, Guards, Interceptors & Decorators](#middleware-guards-interceptors--decorators)
8. [Multi-Tenancy Architecture](#multi-tenancy-architecture)
9. [Service Dependencies](#service-dependencies)

---

## Overview

This is a **multi-tenant school management system** with:
- **Master Database**: Stores platform-wide data (users, schools, subscriptions)
- **Tenant Databases**: Each school has isolated MongoDB database
- **Role-Based Access Control (RBAC)**: Dynamic permissions per school
- **JWT Authentication**: Dual-path login (Platform Admin vs School Users)
- **Microservice Pattern**: Loosely coupled modules with clear boundaries

---

## Database Schemas

### Master Database Schemas

#### **User Schema** (Main DB)
Stores platform admins and metadata for tenant users.

```typescript
User {
  _id: ObjectId
  firstName: string
  lastName: string
  email: string (unique per school)
  password: string (bcrypt hashed)
  phone: string
  avatar: string
  role: enum [PLATFORM_ADMIN, SCHOOL_ADMIN, PRINCIPAL, TEACHER, STUDENT, PARENT, ...]
  roleCode: string (custom role code)
  permissions: string[] (e.g., ['student:create', 'fee:view'])
  school: ObjectId (ref: School) [null for platform_admin]
  profile: ObjectId (polymorphic ref to Student/Teacher/Parent)
  profileModel: enum ['Student', 'Teacher', 'Parent']
  isActive: boolean
  lastLogin: Date
  passwordResetToken: string
  passwordResetExpires: Date
  preferences: {
    language: string
    notifications: boolean
    emailNotifications: boolean
    smsNotifications: boolean
  }
  createdAt: Date
  updatedAt: Date
}
```

**Indexes**:
- `{ email: 1, school: 1 }` - Unique
- `{ role: 1, school: 1 }`
- `{ school: 1, isActive: 1 }`

---

#### **School Schema** (Main DB)
Represents schools with approval workflow.

```typescript
School {
  _id: ObjectId
  name: string (required)
  code: string (unique, e.g., "SIA-001")
  slug: string (unique, URL-friendly)
  logo: string
  address: string
  city: string
  state: string
  country: string
  zipCode: string
  phone: string
  email: string
  website: string
  settings: {
    academicYearStart: number (month 1-12)
    academicYearEnd: number
    gradingSystem: string
    attendanceType: string
    currency: string
    timezone: string
    dateFormat: string
    workingDays: string[] (days open)
  }
  features: {
    attendance: boolean
    fees: boolean
    exams: boolean
    library: boolean
    transport: boolean
    hostel: boolean
    canteen: boolean
    notifications: boolean
    parentPortal: boolean
    studentPortal: boolean
    onlinePayment: boolean
  }
  subscription: ObjectId (ref: Subscription)
  isActive: boolean
  status: enum [PENDING_APPROVAL, ACTIVE, REJECTED, SUSPENDED]
  dbName: string (tenant DB name: school_<code>)
  pendingAdmin: {
    firstName: string
    lastName: string
    email: string
    passwordHash: string
    phone: string
  }
  rejectionReason: string (if rejected)
  createdAt: Date
  updatedAt: Date
}
```

**Indexes**:
- `{ code: 1 }` - Unique
- `{ slug: 1 }` - Unique
- `{ status: 1 }`

---

### Tenant Database Schemas (Per-School Isolated)

Each school database contains these schemas. All are accessed via `school_<code>` MongoDB database.

#### **1. Student Schema**
```typescript
Student {
  _id: ObjectId
  school: ObjectId (ref: School) [from master DB]
  admissionNumber: string (unique per school)
  firstName: string
  lastName: string
  middleName: string
  dateOfBirth: Date
  gender: string
  bloodGroup: string
  nationality: string
  religion: string
  category: string
  photo: string
  address: {
    street: string
    city: string
    state: string
    country: string
    zipCode: string
  }
  contact: {
    email: string
    phone: string
    emergencyContact: string
  }
  currentAcademicYear: ObjectId (ref: AcademicYear)
  currentClass: ObjectId (ref: Class)
  currentSection: string (A, B, C, etc.)
  rollNumber: string
  admissionDate: Date
  status: enum [ACTIVE, INACTIVE, TRANSFERRED, PROMOTED, PASSED, FAILED]
  parents: ObjectId[] (ref: Parent)
  user: ObjectId (ref: User - for login)
  academicHistory: [{
    academicYear: ObjectId
    class: ObjectId
    section: string
    rollNumber: string
    result: string (pass/fail/promoted/retained)
    percentage: number
    rank: number
    remarks: string
  }]
  transferHistory: [{
    type: string (in/out)
    date: Date
    fromSchool: string
    toSchool: string
    reason: string
    transferCertificateNumber: string
    remarks: string
  }]
  previousSchool: string
  previousSchoolTC: string
  healthInfo: {
    allergies: string[]
    medicalConditions: string[]
    medications: string[]
  }
  createdAt: Date
  updatedAt: Date
}
```

---

#### **2. Class Schema**
```typescript
Class {
  _id: ObjectId
  school: ObjectId (ref: School)
  name: string (e.g., "Grade 1", "Class 10")
  grade: number (numeric level for sorting)
  description: string
  sections: [{
    name: string (A, B, C)
    capacity: number
    classTeacher: ObjectId (ref: Teacher)
  }]
  subjects: ObjectId[] (ref: Subject)
  nextClass: ObjectId (ref: Class - for promotion chain)
  promotionCriteria: {
    minimumPercentage: number
    minimumAttendance: number
    mandatorySubjects: ObjectId[]
  }
  feeStructure: {
    tuitionFee: number
    admissionFee: number
    examFee: number
    libraryFee: number
    labFee: number
    sportsFee: number
    otherFees: [{ name: string, amount: number }]
  }
  isActive: boolean
  createdAt: Date
  updatedAt: Date
}
```

**Indexes**:
- `{ school: 1, name: 1 }` - Unique per school
- `{ school: 1, grade: 1 }`

---

#### **3. Teacher Schema**
```typescript
Teacher {
  _id: ObjectId
  school: ObjectId (ref: School)
  employeeId: string
  firstName: string
  lastName: string
  email: string
  phone: string
  photo: string
  dateOfBirth: Date
  gender: string
  address: {
    street: string
    city: string
    state: string
    country: string
    zipCode: string
  }
  joiningDate: Date
  designation: string
  roleCode: string (custom role code)
  department: string
  subjects: ObjectId[] (ref: Subject)
  assignedClasses: ObjectId[] (ref: Class)
  classTeacherOf: ObjectId (ref: Class - if is class teacher)
  classTeacherSection: string
  subjectAssignments: [{
    subject: ObjectId (ref: Subject)
    class: ObjectId (ref: Class)
    sections: string[]
    academicYear: ObjectId
    assignedDate: Date
    startDate: Date
  }]
  qualifications: [{
    degree: string
    institution: string
    year: number
    grade: string
  }]
  experience: [{
    institution: string
    designation: string
    fromDate: Date
    toDate: Date
    description: string
  }]
  salary: {
    basic: number
    allowances: number
    deductions: number
    bankAccount: string
    bankName: string
    ifscCode: string
  }
  isActive: boolean
  createdAt: Date
  updatedAt: Date
}
```

---

#### **4. Enrollment Schema**
Links Student → Class for an Academic Year.

```typescript
Enrollment {
  _id: ObjectId
  school: ObjectId (ref: School)
  student: ObjectId (ref: Student) [REQUIRED]
  academicYear: ObjectId (ref: AcademicYear) [REQUIRED]
  class: ObjectId (ref: Class) [REQUIRED]
  section: string [REQUIRED]
  rollNumber: string
  status: enum [ACTIVE, COMPLETED, WITHDRAWN, TRANSFERRED, PROMOTED, PASSED, FAILED, RETAINED]
  enrollmentDate: Date
  withdrawalDate: Date
  withdrawalReason: string
  remarks: string
  result: enum [pass, fail, promoted, retained, pending]
  percentage: number
  rank: number
  enrolledBy: ObjectId (ref: User)
  previousEnrollment: {
    academicYear: ObjectId
    class: ObjectId
    section: string
    rollNumber: string
  }
  createdAt: Date
  updatedAt: Date
}
```

**Indexes**:
- `{ student: 1, academicYear: 1, status: 1 }` - Unique (partial: only ACTIVE)
- `{ school: 1, academicYear: 1, class: 1, section: 1 }`
- `{ student: 1, academicYear: 1 }`

---

#### **5. Attendance Schema**
```typescript
Attendance {
  _id: ObjectId
  school: ObjectId (ref: School)
  date: Date
  academicYear: ObjectId (ref: AcademicYear)
  class: ObjectId (ref: Class)
  section: string
  subject: ObjectId (ref: Subject)
  period: number
  student: ObjectId (ref: Student)
  status: enum [present, absent, late, half-day, on-leave]
  remarks: string
  markedBy: ObjectId (ref: User)
  createdAt: Date
  updatedAt: Date
}
```

**Indexes**:
- `{ date: 1, class: 1, section: 1 }`
- `{ student: 1, academicYear: 1 }`
- `{ school: 1, date: 1 }`

---

#### **6. Exam Schema**
```typescript
Exam {
  _id: ObjectId
  school: ObjectId (ref: School)
  academicYear: ObjectId (ref: AcademicYear)
  name: string (e.g., "Mid-Term", "Final")
  description: string
  startDate: Date
  endDate: Date
  classes: ObjectId[] (ref: Class)
  sections: string[] (if empty, applies to all sections)
  schedule: [{
    _id: ObjectId
    class: ObjectId (ref: Class)
    className: string
    section: string
    subject: ObjectId (ref: Subject)
    subjectName: string
    date: Date
    startTime: string (HH:MM)
    endTime: string (HH:MM)
    maxMarks: number (default: 100)
    passingMarks: number (default: 40)
    room: string
    instructions: string
    status: enum [scheduled, ongoing, completed, cancelled, postponed]
    supervisor: string
  }]
  examType: string (unit_test, midterm, final, quarterly, half_yearly, monthly, weekly, practical, oral, project)
  status: enum [draft, scheduled, ongoing, completed, cancelled]
  resultsPublished: boolean
  resultPublishDate: Date
  isActive: boolean
  studyLeaveDays: Date[]
  createdAt: Date
  updatedAt: Date
}
```

---

#### **7. Result Schema**
Student result in an exam.

```typescript
Result {
  _id: ObjectId
  school: ObjectId (ref: School)
  exam: ObjectId (ref: Exam) [REQUIRED]
  student: ObjectId (ref: Student) [REQUIRED]
  class: ObjectId (ref: Class)
  subject: ObjectId (ref: Subject)
  academicYear: ObjectId (ref: AcademicYear)
  marksObtained: number
  maxMarks: number
  percentage: number
  grade: string (A+, A, B, etc.)
  isPassed: boolean
  remarks: string
  isPublished: boolean
  publishedDate: Date
  enteredBy: ObjectId (ref: User)
  createdAt: Date
  updatedAt: Date
}
```

**Indexes**:
- `{ exam: 1, student: 1 }` - Unique
- `{ student: 1, academicYear: 1 }`

---

#### **8. Fee Schema**
Individual student fee record.

```typescript
Fee {
  _id: ObjectId
  school: ObjectId (ref: School)
  student: ObjectId (ref: Student)
  academicYear: ObjectId (ref: AcademicYear)
  month: number
  year: number
  feeStructure: ObjectId (ref: FeeStructure)
  components: [{
    name: string
    amount: number
    isOptional: boolean
    isPaid: boolean
  }]
  totalAmount: number
  paidAmount: number
  status: enum [pending, partial, paid, overdue, waived]
  dueDate: Date
  paidDate: Date
  paymentMethod: string
  paymentReference: string
  remarks: string
  createdAt: Date
  updatedAt: Date
}
```

---

#### **9. FeeStructure Schema**
Template for calculating fees.

```typescript
FeeStructure {
  _id: ObjectId
  school: ObjectId (ref: School)
  academicYear: ObjectId (ref: AcademicYear)
  class: ObjectId (ref: Class)
  section: string (optional, null = all sections)
  name: string
  billingCycle: enum [monthly, quarterly, half_yearly, yearly]
  splitOption: enum [no_split, monthly, quarterly, half_yearly]
  components: [{
    name: string
    amount: number
    isOptional: boolean
    description: string
  }]
  totalAmount: number
  dueDays: number[] (e.g., [10] = 10th of each billing period)
  lateFeePenalty: number (%)
  gracePeriodDays: number
  isActive: boolean
  description: string
  createdBy: ObjectId (ref: User)
  createdAt: Date
  updatedAt: Date
}
```

---

#### **10. Timetable Schema**
```typescript
Timetable {
  _id: ObjectId
  school: ObjectId (ref: School)
  academicYear: ObjectId (ref: AcademicYear)
  class: ObjectId (ref: Class)
  section: string
  schedule: [{
    day: enum [MONDAY, TUESDAY, WEDNESDAY, THURSDAY, FRIDAY, SATURDAY, SUNDAY]
    periods: [{
      periodNumber: number
      subject: ObjectId (ref: Subject)
      teacher: ObjectId (ref: Teacher)
      room: string
      startTime: string (HH:MM)
      endTime: string (HH:MM)
      type: string (theory, practical, lab)
    }]
  }]
  isActive: boolean
  startDate: Date
  endDate: Date
  createdBy: ObjectId (ref: User)
  createdAt: Date
  updatedAt: Date
}
```

---

#### **11. Parent Schema**
```typescript
Parent {
  _id: ObjectId
  school: ObjectId (ref: School)
  firstName: string
  lastName: string
  email: string
  phone: string
  photo: string
  relationship: string (Father, Mother, Guardian, etc.)
  occupation: string
  address: {
    street: string
    city: string
    state: string
    country: string
    zipCode: string
  }
  children: ObjectId[] (ref: Student)
  user: ObjectId (ref: User - for login)
  isPrimary: boolean
  createdAt: Date
  updatedAt: Date
}
```

---

#### **12. AcademicYear Schema**
```typescript
AcademicYear {
  _id: ObjectId
  school: ObjectId (ref: School)
  name: string (e.g., "2025-2026")
  code: string (unique per school, e.g., "AY2025-26")
  startDate: Date
  endDate: Date
  isCurrent: boolean
  isActive: boolean
  terms: [{
    _id: ObjectId
    name: string (Term 1, Term 2, etc.)
    startDate: Date
    endDate: Date
  }]
  holidays: [{
    _id: ObjectId
    name: string
    startDate: Date
    endDate: Date
    type: string (vacation, festival, etc.)
  }]
  createdAt: Date
  updatedAt: Date
}
```

---

#### **13. Subject Schema**
```typescript
Subject {
  _id: ObjectId
  school: ObjectId (ref: School)
  name: string
  code: string (unique per school)
  description: string
  type: enum [theory, practical, lab, arts, sports]
  credits: number
  syllabus: string
  minPassMarks: number
  maxMarks: number
  classes: ObjectId[] (ref: Class)
  teachers: ObjectId[] (ref: Teacher)
  isActive: boolean
  createdAt: Date
  updatedAt: Date
}
```

---

#### **14. Promotion Schema**
```typescript
Promotion {
  _id: ObjectId
  school: ObjectId (ref: School)
  student: ObjectId (ref: Student)
  fromAcademicYear: ObjectId (ref: AcademicYear)
  toAcademicYear: ObjectId (ref: AcademicYear)
  fromClass: ObjectId (ref: Class)
  toClass: ObjectId (ref: Class)
  fromSection: string
  toSection: string
  status: enum [pending, promoted, retained, failed, transferred]
  eligibilityChecks: {
    minimumPercentage: number
    minimumAttendance: number
    passingSubjects: ObjectId[]
  }
  remarks: string
  promotedBy: ObjectId (ref: User)
  createdAt: Date
  updatedAt: Date
}
```

---

#### **15. Transfer Schema**
```typescript
Transfer {
  _id: ObjectId
  school: ObjectId (ref: School)
  student: ObjectId (ref: Student)
  type: enum [in, out]
  fromSchool: ObjectId (ref: School)
  toSchool: ObjectId (ref: School)
  externalSchoolName: string (if transfer outside system)
  transferDate: Date
  transferCertificateNumber: string
  reason: string
  status: enum [pending, approved, completed, cancelled]
  remarks: string
  approvedBy: ObjectId (ref: User)
  createdAt: Date
  updatedAt: Date
}
```

---

#### **16. Notification Schema**
```typescript
Notification {
  _id: ObjectId
  school: ObjectId (ref: School)
  title: string
  message: string
  type: enum [info, warning, error, success]
  category: enum [attendance, fees, results, exams, events]
  sender: ObjectId (ref: User)
  recipients: [{
    user: ObjectId (ref: User)
    recipient: ObjectId (polymorphic ref)
    recipientModel: enum [Student, Teacher, Parent, User]
    isRead: boolean
    readAt: Date
  }]
  scheduledFor: Date
  status: enum [draft, scheduled, sent, failed, cancelled]
  deliveryStats: {
    total: number
    sent: number
    read: number
    failed: number
  }
  createdAt: Date
  updatedAt: Date
}
```

---

#### **17. Transport Schema**
```typescript
Transport {
  _id: ObjectId
  school: ObjectId (ref: School)
  route: string
  vehicle: string
  driver: string
  capacity: number
  students: ObjectId[] (ref: Student)
  fare: number
  pickupPoints: [{
    name: string
    time: string (HH:MM)
    location: string
  }]
  isActive: boolean
  createdAt: Date
  updatedAt: Date
}
```

---

#### **18. Event Schema**
```typescript
SchoolEvent {
  _id: ObjectId
  school: ObjectId (ref: School)
  title: string
  description: string
  startDate: Date
  endDate: Date
  location: string
  eventType: string (academic, cultural, sports, etc.)
  attendees: ObjectId[] (ref: User/Student/Teacher)
  createdBy: ObjectId (ref: User)
  isActive: boolean
  createdAt: Date
  updatedAt: Date
}
```

---

#### **19. ClassTeacherAssignment Schema**
Scoped access control for teachers to classes.

```typescript
ClassTeacherAssignment {
  _id: ObjectId
  teacher: ObjectId (ref: Teacher) [REQUIRED]
  class: ObjectId (ref: Class) [REQUIRED]
  academicYear: ObjectId (ref: AcademicYear) [REQUIRED]
  section: string (A, B, C, etc.)
  isClassTeacher: boolean (true = full class admin rights)
  isActive: boolean
  assignedBy: ObjectId (ref: User)
  assignedAt: Date
  notes: string
  createdAt: Date
  updatedAt: Date
}
```

**Indexes**:
- `{ teacher: 1, class: 1, section: 1, academicYear: 1 }` - Unique
- `{ class: 1, section: 1, academicYear: 1, isClassTeacher: 1 }`

---

#### **20. Role Schema**
Dynamic role with permissions per school.

```typescript
Role {
  _id: ObjectId
  school: ObjectId (ref: School)
  name: string (e.g., "Senior Teacher")
  code: string (unique per school, e.g., "senior_teacher")
  description: string
  permissions: string[] (e.g., ["student:view", "attendance:create"])
  type: enum [system, custom] (system = cannot be modified)
  isActive: boolean
  createdAt: Date
  updatedAt: Date
}
```

Default System Roles (created for every school):
- `school_admin` - Full access
- `principal` - School management
- `vice_principal` - Assist principal
- `teacher` - Class-scoped access
- `class_teacher` - Teacher + class management
- `accountant` - Fees module
- `parent` - View own children's data
- `student` - View own data
- `librarian` - Library module
- `receptionist` - Basic data entry

---

#### **21. AuditLog Schema**
```typescript
AuditLog {
  _id: ObjectId
  school: ObjectId (ref: School)
  user: ObjectId (ref: User)
  action: enum [CREATE, READ, UPDATE, DELETE, LOGIN, LOGOUT, EXPORT]
  resource: string (e.g., "Student", "Fee")
  resourceId: ObjectId
  previousData: any
  newData: any
  description: string
  metadata: {
    endpoint: string
    method: string
    ip: string
    userAgent: string
  }
  createdAt: Date
  updatedAt: Date
}
```

---

#### **22. Settings Schema** (Per School)
```typescript
Settings {
  _id: ObjectId
  school: ObjectId (ref: School)
  academicYearStart: number (month 1-12)
  academicYearEnd: number
  workingDays: string[]
  holidays: [{
    name: string
    date: Date
    type: string
  }]
  currency: string
  timezone: string
  dateFormat: string
  defaultLanguage: string
  createdAt: Date
  updatedAt: Date
}
```

---

## Module Structure

### Feature Modules (25 Total)

```
src/modules/
├── academic-years/          # Academic year management
├── activity-logs/           # Audit logging [GLOBAL]
├── attendance/              # Student attendance tracking
├── auth/                    # Authentication & authorization
├── classes/                 # Class management
├── class-teacher-assignments/ # Teacher-to-class assignments
├── dashboard/               # Analytics & KPIs
├── enrollments/             # Student enrollment management
├── events/                  # School events
├── exams/                   # Exam scheduling & management
├── fees/                    # Fee management & billing
├── notifications/           # In-app notifications
├── parents/                 # Parent management
├── promotions/              # Student promotions/retentions
├── reports/                 # Report generation
├── results/                 # Exam results & grading
├── roles/                   # Dynamic role management
├── schools/                 # School management (approval workflow)
├── seed/                    # Database seeding
├── settings/                # School settings
├── students/                # Student management
├── subjects/                # Subject management
├── subscriptions/           # Subscription plans
├── teachers/                # Teacher management
├── timetable/               # Class timetable management
├── transfers/               # Student transfers
└── transport/               # Transport routes & fees
```

### Module Dependencies Graph

```
AppModule
├── DatabaseModule [GLOBAL]
│   └── TenantDatabaseService
├── AuthModule
│   ├── JwtModule
│   ├── PassportModule
│   ├── UsersModule
│   └── SchoolsModule
├── UsersModule
├── SchoolsModule
├── SubscriptionsModule
├── AcademicYearsModule
├── ClassesModule
├── StudentsModule
├── EnrollmentsModule
├── TeachersModule
├── ParentsModule
├── SubjectsModule
├── AttendanceModule
├── ExamsModule
├── ResultsModule
├── FeesModule
├── PromotionsModule
├── TransfersModule
├── TimetableModule
├── TransportModule
├── NotificationsModule [GLOBAL]
├── ReportsModule
├── SettingsModule
├── ActivityLogsModule [GLOBAL]
├── DashboardModule
├── ClassTeacherAssignmentsModule
├── EventsModule
├── RolesModule
└── SeedModule
```

---

## API Endpoints

### Authentication Endpoints

| Method | Endpoint | Description | Auth |
|--------|----------|-------------|------|
| POST | `/auth/login` | Login with email & password (multi-tenant) | None |
| POST | `/auth/register` | Register new user | None |
| POST | `/auth/register-school` | Self-service school + admin registration | None |
| POST | `/auth/register-student` | Student self-registration | None |
| POST | `/auth/register-teacher` | Teacher self-registration | None |
| POST | `/auth/refresh-token` | Refresh access token | None |
| POST | `/auth/forgot-password` | Request password reset | None |
| POST | `/auth/reset-password` | Reset password with token | None |
| POST | `/auth/change-password` | Change password (logged in user) | JWT |
| POST | `/auth/logout` | Logout user | JWT |
| GET | `/auth/profile` | Get current user profile | JWT |
| GET | `/auth/schools/pending` | Get pending school registrations | JWT (ADMIN) |
| POST | `/auth/schools/:id/approve` | Approve school registration | JWT (ADMIN) |
| POST | `/auth/schools/:id/reject` | Reject school registration | JWT (ADMIN) |
| GET | `/auth/public/schools` | List active schools (registration) | None |
| GET | `/auth/public/schools/:code/classes` | Get classes for school | None |

---

### Students Endpoints

| Method | Endpoint | Description | Permissions |
|--------|----------|-------------|-------------|
| POST | `/students` | Create student | `student:create` |
| GET | `/students` | List students with filters | `student:view` |
| GET | `/students/:id` | Get student details | `student:view` |
| PATCH | `/students/:id` | Update student | `student:update` |
| DELETE | `/students/:id` | Soft delete student | `student:delete` |
| POST | `/students/bulk` | Bulk import students | `student:create` |
| GET | `/students/stats` | Student statistics | `student:view` |
| PATCH | `/students/:id/assign-class` | Assign to class/section | `student:update` |
| GET | `/students/:id/academic-history` | Academic history | `student:view` |
| GET | `/students/:id/transfer-history` | Transfer history | `student:view` |

---

### Enrollments Endpoints

| Method | Endpoint | Description | Permissions |
|--------|----------|-------------|-------------|
| POST | `/enrollments` | Enroll student to class | `enrollment:create` |
| POST | `/enrollments/bulk` | Bulk enroll students | `enrollment:bulk` |
| GET | `/enrollments` | List enrollments | `enrollment:view` |
| GET | `/enrollments/stats` | Enrollment statistics | `enrollment:view` |
| GET | `/enrollments/unenrolled` | Get unenrolled students | `enrollment:view` |
| GET | `/enrollments/class/:classId/section/:section` | Class enrollments | `enrollment:view` |
| GET | `/enrollments/student/:studentId/history` | Student enrollment history | `enrollment:view` |
| GET | `/enrollments/:id` | Get enrollment | `enrollment:view` |
| PATCH | `/enrollments/:id` | Update enrollment | `enrollment:update` |
| PATCH | `/enrollments/:id/withdraw` | Withdraw student | `enrollment:delete` |

---

### Classes Endpoints

| Method | Endpoint | Description | Permissions |
|--------|----------|-------------|-------------|
| POST | `/classes` | Create class | `class:create` |
| GET | `/classes` | List classes | `class:view` |
| GET | `/classes/:id` | Get class details | `class:view` |
| PATCH | `/classes/:id` | Update class | `class:update` |
| DELETE | `/classes/:id` | Delete class | `class:delete` |
| GET | `/classes/:id/students` | Get class students | `class:view` |
| GET | `/classes/:id/subjects` | Get class subjects | `class:view` |
| POST | `/classes/:id/subjects/:subjectId` | Add subject to class | `class:update` |
| DELETE | `/classes/:id/subjects/:subjectId` | Remove subject from class | `class:update` |
| POST | `/classes/:id/sections/:sectionName/teacher/:teacherId` | Assign class teacher | `class:update` |

---

### Teachers Endpoints

| Method | Endpoint | Description | Permissions |
|--------|----------|-------------|-------------|
| POST | `/teachers` | Create teacher | `teacher:create` |
| GET | `/teachers` | List teachers | `teacher:view` |
| GET | `/teachers/:id` | Get teacher details | `teacher:view` |
| PATCH | `/teachers/:id` | Update teacher | `teacher:update` |
| DELETE | `/teachers/:id` | Soft delete teacher | `teacher:delete` |
| POST | `/teachers/:id/assign-subject` | Assign subject | `teacher:update` |
| DELETE | `/teachers/:id/subjects/:subjectId` | Remove subject | `teacher:update` |
| POST | `/teachers/:id/assign-class` | Assign class | `teacher:update` |
| DELETE | `/teachers/:id/classes/:classId` | Remove class | `teacher:update` |

---

### Attendance Endpoints

| Method | Endpoint | Description | Permissions |
|--------|----------|-------------|-------------|
| GET | `/attendance` | Get attendance records | `attendance:view` |
| GET | `/attendance/daily-summary` | Daily attendance summary | `attendance:view` |
| POST | `/attendance` | Mark attendance (class) | `attendance:create` |
| POST | `/attendance/mark-class` | Mark class attendance | `attendance:create` |
| POST | `/attendance/mark-individual` | Mark individual attendance | `attendance:create` |
| GET | `/attendance/student/:studentId` | Student attendance | `attendance:view` |

---

### Exams Endpoints

| Method | Endpoint | Description | Permissions |
|--------|----------|-------------|-------------|
| POST | `/exams` | Create exam | `exam:create` |
| GET | `/exams` | List exams | `exam:view` |
| GET | `/exams/upcoming` | Upcoming exams (30 days) | `exam:view` |
| GET | `/exams/dashboard` | Exam dashboard | `exam:view` |
| GET | `/exams/class/:classId/section/:section` | Class exams | `exam:view` |
| GET | `/exams/student/:studentId` | Student exams | `exam:view` |
| GET | `/exams/:id` | Get exam details | `exam:view` |
| PATCH | `/exams/:id` | Update exam | `exam:update` |
| DELETE | `/exams/:id` | Delete exam | `exam:delete` |
| POST | `/exams/:id/assign-class/:classId` | Assign class to exam | `exam:update` |

---

### Results Endpoints

| Method | Endpoint | Description | Permissions |
|--------|----------|-------------|-------------|
| POST | `/results` | Create result | `result:create` |
| POST | `/results/bulk` | Bulk create results | `result:create` |
| GET | `/results` | List results | `result:view` |
| GET | `/results/student/:studentId` | Student results | `result:view` |
| GET | `/results/report-card/:studentId` | Report card | `result:view` |
| GET | `/results/trend/:studentId` | Performance trend | `result:view` |
| GET | `/results/class/:examId/:classId` | Class results | `result:view` |
| GET | `/results/top-performers/:examId/:classId` | Top performers | `result:view` |
| GET | `/results/analysis/:examId/:classId/:subjectId` | Subject analysis | `result:view` |
| GET | `/results/:id` | Get result | `result:view` |
| PATCH | `/results/:id` | Update result | `result:update` |
| DELETE | `/results/:id` | Delete result | `result:delete` |

---

### Fees Endpoints

| Method | Endpoint | Description | Permissions |
|--------|----------|-------------|-------------|
| POST | `/fees` | Create fee | `fee:create` |
| POST | `/fees/generate` | Generate monthly fees | `fee:create` |
| GET | `/fees/my-fees` | Get current user fees | None (logged in) |
| GET | `/fees` | List all fees | `fee:view` |
| GET | `/fees/pending` | Get pending fees | `fee:view` |
| GET | `/fees/overdue` | Get overdue fees | `fee:view` |
| GET | `/fees/defaulters` | Get defaulter list | `fee:view` |
| GET | `/fees/statistics` | Fee statistics | `fee:view` |
| GET | `/fees/collection-report` | Collection report | `fee:view` |
| GET | `/fees/student/:studentId` | Student fees | `fee:view` |

---

### Promotions Endpoints

| Method | Endpoint | Description | Permissions |
|--------|----------|-------------|-------------|
| POST | `/promotions` | Bulk promote students | `promotion:create` |
| POST | `/promotions/check-eligibility/:studentId` | Check eligibility | `promotion:view` |
| POST | `/promotions/promote` | Promote single student | `promotion:execute` |
| POST | `/promotions/retain` | Retain student | `promotion:execute` |
| POST | `/promotions/bulk-promote` | Bulk promotion | `promotion:execute` |
| POST | `/promotions/bulk-check-eligibility` | Check bulk eligibility | `promotion:view` |
| GET | `/promotions` | List promotions | `promotion:view` |
| GET | `/promotions/history/:studentId` | Promotion history | `promotion:view` |
| GET | `/promotions/pending` | Pending promotions | `promotion:view` |
| GET | `/promotions/statistics` | Promotion statistics | `promotion:view` |

---

### More Endpoints...

Similar comprehensive endpoint coverage for:
- **Fees**: Fee structure, payments, collection reports
- **Transfers**: Student transfers in/out
- **Timetable**: Schedule management
- **Notifications**: In-app messaging
- **Reports**: Academic, financial, attendance reports
- **Roles**: Dynamic role management per school
- **Academic Years**: Term management, holidays
- **Settings**: School configuration
- **Parents**: Parent management, child linking

Total: **150+** API endpoints

---

## Entity Relationships

### Entity Relationship Diagram

```
MAIN DB (Master Database)
├── School (1) ──┐
│                │
├── User (many)  ├──── Subscription (1)
│                │
└── Subscription (1)

TENANT DB (Per-School Isolated)
┌──────────────────────────────────┐
│                                  │
│  Student (many) ────┐            │
│          │          │            │
│          └──► Enrollment (many)  │
│                     │            │
│                     └──► Class   │
│                          │       │
│                     ┌────┤       │
│                     │    └───────┴─► AcademicYear
│                     │               
│                 Attendance        
│                     │
│             ┌───────┼────────┐
│             │       │        │
│          Timetable Period Subject
│             │
│          Teacher
│             │
│      ClassTeacherAssignment
│
│  Result ────► Exam
│      │        │
│      └───────► Grade/Score
│
│  Fee ────► FeeStructure
│     │
│     └──► Payment
│
│  Transport ──► Student (many)
│
│  Promotion ──► Student
│     │
│     ├──► FromClass
│     └──► ToClass
│
│  Transfer ──► Student
│     │
│     ├──► FromSchool
│     └──► ToSchool
│
│  Notification ──► User[] (recipients)
│
│  Role ──► Permissions[]
│
│  AuditLog ──► User
│
└──────────────────────────────────┘
```

### One-to-Many Relationships

| Parent | Child | Description |
|--------|-------|-------------|
| School | Student | One school has many students |
| School | Teacher | One school has many teachers |
| School | Class | One school has many classes |
| School | AcademicYear | One school has multiple academic years |
| School | Exam | One school has multiple exams |
| School | Fee | One school tracks fees for all students |
| School | Enrollment | One school has multiple enrollments |
| AcademicYear | Class | One academic year has many classes |
| AcademicYear | Enrollment | One academic year has many enrollments |
| Class | Section | One class has multiple sections |
| Class | Enrollment | One class has many enrollments |
| Student | Enrollment | One student enrolls in multiple classes (across years) |
| Student | Attendance | One student has many attendance records |
| Student | Result | One student has many exam results |
| Student | Fee | One student has multiple fee records (monthly/term) |
| Exam | Result | One exam has many student results |
| Exam | ExamScheduleItem | One exam has schedule for multiple classes/subjects |
| Teacher | ClassTeacherAssignment | One teacher can be assigned to multiple classes |
| Class | ClassTeacherAssignment | One class can have multiple teachers assigned |
| Role | Permissions | One role has many permissions |
| User | AuditLog | One user creates many audit logs |

---

### Many-to-Many Relationships

| Entity 1 | Entity 2 | Through/Join | Description |
|----------|----------|-------------|-------------|
| Class | Subject | Array in Class schema | Classes teach multiple subjects |
| Teacher | Subject | `subjectAssignments` | Teachers teach multiple subjects |
| Teacher | Class | `ClassTeacherAssignment` | Teachers teach multiple classes |
| Student | Parent | Array in Student schema | Students have multiple parents |
| Parent | Student | Array in Parent schema | Parents have multiple children |
| Transport | Student | Array in Transport schema | Routes serve multiple students |
| Exam | Class | Array in Exam schema | Exams assigned to multiple classes |

---

### Polymorphic References

**User Profile Reference**:
- `User.profile` → Can reference Student, Teacher, or Parent
- `User.profileModel` → enum ['Student', 'Teacher', 'Parent']

**Notification Recipients**:
- Recipients can be Students, Teachers, Parents, or generic Users
- Uses polymorphic ref

---

## Authentication & Authorization Flow

### 1. Login Flow (Multi-Tenant)

```
Request: POST /auth/login
{
  email: "user@school.com",
  password: "password123",
  schoolCode?: "SIA-001",  // Optional - to hint at school
  selectedRole?: "school_admin"  // Optional - for multi-persona login
}

Response Scenarios:

1. NO RESULTS → 401 Unauthorized "Invalid credentials"

2. PLATFORM_ADMIN FOUND (Main DB)
   └─→ Check password
       ├─→ Valid → Return JWT Token (isTenantUser: false)
       └─→ Invalid → 401 Unauthorized

3. TENANT USER FOUND (School Database)
   └─→ Check password
       ├─→ Valid → Return JWT Token (isTenantUser: true, schoolCode)
       └─→ Invalid → 401 Unauthorized

4. MULTIPLE OPTIONS (User in multiple schools)
   └─→ Return requireRoleSelection: true
       With list of available roles/schools
   └─→ Client calls login again with selectedRole
```

**JWT Payload** (Tenant User):
```json
{
  "sub": "user_id",
  "email": "user@school.com",
  "role": "school_admin",
  "school": "school_id",
  "schoolCode": "SIA-001",
  "permissions": ["*"],
  "isTenantUser": true,
  "profile": "teacher_id",
  "profileModel": "Teacher",
  "iat": 1694000000,
  "exp": 1694086400
}
```

**JWT Payload** (Platform Admin):
```json
{
  "sub": "admin_id",
  "email": "admin@platform.com",
  "role": "platform_admin",
  "school": null,
  "schoolCode": "platform",
  "permissions": ["*"],
  "isTenantUser": false,
  "iat": 1694000000,
  "exp": 1694086400
}
```

---

### 2. Authorization Pipeline

```
Request → JwtAuthGuard → RolesGuard → PermissionsGuard → SchoolAccessGuard → Endpoint

1. JwtAuthGuard (@UseGuards(JwtAuthGuard))
   ├─→ Extract JWT from Authorization header
   ├─→ Validate signature
   ├─→ If @Public() decorator present → Skip (bypass auth)
   ├─→ If invalid/expired → 401 Unauthorized
   └─→ Inject user into request.user

2. RolesGuard (@Roles(UserRole.PLATFORM_ADMIN, ...))
   ├─→ Check @Roles() decorator on endpoint
   ├─→ If no roles required → Pass through
   ├─→ If user.role in required roles → Pass
   ├─→ Otherwise → 403 Forbidden

3. PermissionsGuard (@RequirePermissions('student:create', 'student:view', ...))
   ├─→ Check @RequirePermissions() decorator
   ├─→ If PLATFORM_ADMIN → Automatically allowed
   ├─→ Check if user has ANY of the required permissions
   ├─→ Match at least one → Pass
   ├─→ Otherwise → 403 Forbidden "Insufficient permissions"

4. SchoolAccessGuard (@UseGuards(SchoolAccessGuard))
   ├─→ If PLATFORM_ADMIN → Pass (super admin)
   ├─→ If schoolId in params/body/query:
   │   └─→ Verify user.school === requested schoolId
   ├─→ Otherwise → 403 Forbidden "Access denied to this school"
   └─→ Inject user.schoolId into request

5. ClassAccessGuard (for class-scoped operations)
   ├─→ If PLATFORM_ADMIN/PRINCIPAL → Pass
   ├─→ If TEACHER/CLASS_TEACHER:
   │   ├─→ Get classId from params
   │   └─→ Check ClassTeacherAssignment table
   │       └─→ hasClassAccess(teacherId, classId)?
   │           ├─→ Yes → Pass
   │           └─→ No → 403 Forbidden
   └─→ Otherwise → Pass

6. Controller Handler
   └─→ Execute business logic
```

---

### 3. Permissions Model

**Permission Format**: `<resource>:<action>`

**Available Permissions** (by module):

```
Academic Year
├─ academic-year:view
├─ academic-year:create
├─ academic-year:update
└─ academic-year:delete

Attendance
├─ attendance:view
├─ attendance:create
├─ attendance:update
└─ attendance:delete

Class
├─ class:view
├─ class:create
├─ class:update
└─ class:delete

Class Assignment
├─ class-assignment:view
├─ class-assignment:create
├─ class-assignment:update
└─ class-assignment:delete

Enrollment
├─ enrollment:view
├─ enrollment:create
├─ enrollment:bulk
├─ enrollment:update
└─ enrollment:delete

Exam
├─ exam:view
├─ exam:create
├─ exam:update
└─ exam:delete

Result
├─ result:view
├─ result:create
├─ result:update
└─ result:delete

Fee
├─ fee:view
├─ fee:create
├─ fee:update
└─ fee:delete

Promotion
├─ promotion:view
├─ promotion:create
├─ promotion:execute
└─ promotion:delete

Student
├─ student:view
├─ student:create
├─ student:update
└─ student:delete

Teacher
├─ teacher:view
├─ teacher:create
├─ teacher:update
└─ teacher:delete

Timetable
├─ timetable:view
├─ timetable:create
├─ timetable:update
└─ timetable:delete

And many more...
```

---

### 4. Role-Based Default Permissions

| Role | Key Permissions |
|------|-----------------|
| **PLATFORM_ADMIN** | * (all) |
| **SCHOOL_ADMIN** | All school resources, user management |
| **PRINCIPAL** | Students, classes, exams, results, fees, promotions |
| **VICE_PRINCIPAL** | Same as principal (assist) |
| **TEACHER** | Own classes/students: attendance, exams, results, timetable |
| **CLASS_TEACHER** | Teacher + class management duties |
| **STUDENT** | Own academic data: results, attendance, fees, timetable |
| **PARENT** | Own children's data |
| **ACCOUNTANT** | Fee creation, collection, payments, reports |
| **LIBRARIAN** | Library management |
| **RECEPTIONIST** | Basic data entry, visitor logs |

---

## Middleware, Guards, Interceptors & Decorators

### Middleware

#### **TenantContextMiddleware**
```typescript
// Purpose: Extract and inject tenant context from JWT
// Applied globally in AppModule

// Effect:
request.schoolId = user.school
request.tenantContext = {
  schoolCode: user.schoolCode,
  isTenantUser: user.isTenantUser
}
```

---

### Guards (Executed in Order)

#### **1. JwtAuthGuard** ⭐
```typescript
@UseGuards(JwtAuthGuard)

// Validates JWT token
// Skips validation if endpoint has @Public() decorator
// Throws: 401 Unauthorized if invalid
// Returns: Validated user in request.user
```

**Implementation**:
- Extends `AuthGuard('jwt')` from Passport
- Uses JWT strategy for validation
- Checks token expiration, signature

---

#### **2. RolesGuard**
```typescript
@UseGuards(RolesGuard)
@Roles(UserRole.PLATFORM_ADMIN, UserRole.PRINCIPAL)

// Checks if user.role matches @Roles() metadata
// Throws: 403 Forbidden if role doesn't match
```

**Permission Bypass**:
- `PLATFORM_ADMIN` can access any `@Roles()` protected endpoint

---

#### **3. PermissionsGuard**
```typescript
@UseGuards(PermissionsGuard)
@RequirePermissions('student:create', 'student:view')

// Checks if user has ANY of the required permissions
// Throws: 403 Forbidden "Insufficient permissions"
// Logs denied attempts
```

**Permission Bypass**:
- `PLATFORM_ADMIN` bypasses permission checks

---

#### **4. SchoolAccessGuard**
```typescript
@UseGuards(SchoolAccessGuard)

// Ensures user only accesses their assigned school
// Extracts schoolId from params/body/query
// Verifies: user.school === requested schoolId
// Throws: 403 Forbidden "Access denied to this school"

// Bypass:
// - PLATFORM_ADMIN can access any school
```

---

#### **5. ClassAccessGuard**
```typescript
@UseGuards(ClassAccessGuard)
@ClassContext('classId')  // specify param name

// Restricts teachers to assigned classes
// Checks ClassTeacherAssignment table
// Throws: 403 Forbidden if teacher not assigned

// Bypass:
// - PLATFORM_ADMIN
// - PRINCIPAL
// - SCHOOL_ADMIN
```

---

### Interceptors

#### **1. LoggingInterceptor**
```typescript
// Purpose: Log all incoming/outgoing HTTP requests
// Applied: @UseInterceptors(LoggingInterceptor)

// Logs:
// - Incoming: Method, URL, User, IP, User-Agent
// - Body: Sanitized (passwords redacted)
// - Outgoing: Method, URL, Status Code, Duration

// Sanitizes:
// - password, token, accessToken, refreshToken, secret, apiKey
```

---

#### **2. AuditLogInterceptor**
```typescript
// Purpose: Automatically log CRUD operations to AuditLog
// Applied: @UseInterceptors(AuditLogInterceptor)
// Configured: @AuditLog({...}) decorator

// Captures:
// - Action: CREATE, READ, UPDATE, DELETE, LOGIN, LOGOUT
// - Resource: entity name (Student, Fee, etc.)
// - Previous Data (for updates)
// - New Data
// - Metadata: endpoint, method, IP, user-agent

// Example Usage:
@AuditLog({
  resource: 'Student',
  action: AuditAction.CREATE,
  getResourceId: (data) => data._id
})
@Post()
createStudent(...) { }
```

---

#### **3. TransformInterceptor**
```typescript
// Purpose: Transform API responses to standard format
// Applied: @UseInterceptors(TransformInterceptor)

// Standard Response:
{
  success: boolean
  data: any
  message?: string
  error?: string
  meta?: {
    page: number
    limit: number
    total: number
  }
}
```

---

### Decorators

#### **Authentication Decorators**

```typescript
@Public()
// Marks endpoint as publicly accessible (bypasses JwtAuthGuard)
// Usage: @Post('login') @Public()

@Roles(UserRole.PLATFORM_ADMIN)
// Requires specific role(s)
// Usage: @Post() @Roles(UserRole.PRINCIPAL, UserRole.SCHOOL_ADMIN)

@RequirePermissions('student:create', 'student:view')
// Requires at least one of the listed permissions
// Alias: @Permissions(...)
```

---

#### **Context Extraction Decorators**

```typescript
@CurrentUser('id')
// Extracts user._id from JWT payload
// Usage: @CurrentUser('id') userId: string

@CurrentUser('school')
// Extracts user.school (schoolId)
// Usage: @CurrentUser('school') schoolId: string

@CurrentUser('email')
// Extracts user.email

@CurrentUser('role')
// Extracts user.role

@CurrentUser('schoolCode')
// Extracts user.schoolCode (for multi-tenant context)

@CurrentUser('isTenantUser')
// Extracts isTenantUser flag

@CurrentUser('profile')
// Extracts polymorphic profile reference (Student/Teacher/Parent ID)

@CurrentUser('profileModel')
// Extracts profile type: 'Student', 'Teacher', 'Parent'
```

---

#### **Business Logic Decorators**

```typescript
@AuditLog({
  resource: 'Student',
  action: AuditAction.CREATE,
  description: (data, req) => `Created student ${data.firstName}`,
  getResourceId: (data) => data._id,
  getNewData: (data) => data
})
// Auto-logs operation to AuditLog collection

@ClassContext('classId')
// Marks which param contains classId for ClassAccessGuard

@SchoolContext()
// Marks endpoint as school-scoped
```

---

## Multi-Tenancy Architecture

### Design Pattern: Database-Per-Tenant

Each school gets **completely isolated MongoDB database**.

```
MONGODB
├── platform-db (MAIN)
│   ├── users (platform admins only)
│   ├── schools (all schools metadata)
│   └── subscriptions
│
├── school_sia_001 (Tenant DB for SIA-001)
│   ├── users (school staff)
│   ├── students
│   ├── teachers
│   ├── classes
│   ├── attendance
│   ├── exams
│   ├── results
│   ├── fees
│   └── ... (all 20+ collections)
│
├── school_demo_002 (Tenant DB for DEMO-002)
│   └── ... (same collections)
│
└── school_xyz_003
    └── ... (same collections)
```

---

### Implementation

#### **TenantDatabaseService**

```typescript
/**
 * Manages dynamic database connections per school
 */
async getSchoolConnection(schoolCode: string): Connection
// Get or create connection for school
// Connections are pooled and reused
// Returns: mongoose.Connection

async getTenantModel<T>(schoolCode: string, modelName: string): Model<T>
// Get model from school database
// Auto-registers all schemas
// Returns: Mongoose Model for querying

async createSchoolDatabase(schoolCode: string): Promise<Connection>
// Called when school is approved
// Creates new database
// Initializes all schemas
// Creates default roles

async dropSchoolDatabase(schoolCode: string): Promise<void>
// Called when school is deleted
// Drops database
// Closes connection
```

**Connection Pooling**:
- Maps schoolCode → Connection
- Reuses connections across requests
- Auto-cleanup on app shutdown

---

#### **Usage in Services**

```typescript
// Example: StudentService

constructor(
  private tenantDatabaseService: TenantDatabaseService
) {}

async findAll(schoolCode: string): Promise<Student[]> {
  // Get model for this school
  const StudentModel = await this.tenantDatabaseService
    .getTenantModel<StudentDocument>(schoolCode, 'Student');
  
  // Query student data (isolated to this school)
  return StudentModel.find({ isActive: true }).exec();
}
```

---

#### **Tenant Context Flow**

```
1. Request arrives with JWT
   └─→ JwtStrategy validates
       └─→ Extracts schoolCode from payload
           └─→ Sets request.user.schoolCode

2. Middleware extracts tenant context
   └─→ Sets request.tenantContext = {
         schoolCode: user.schoolCode,
         isTenantUser: user.isTenantUser
       }

3. Service receives schoolCode/tenantContext
   └─→ Calls tenantDatabaseService.getTenantModel(schoolCode, ...)
       └─→ Gets school-specific model
           └─→ All queries run against school_<code> database

4. Data isolation guaranteed by:
   ├─→ Separate MongoDB databases
   ├─→ No cross-database queries
   └─→ SchoolAccessGuard validates school access
```

---

### Data Isolation

**Platform Admin**:
- Accesses Master DB only
- Can view/manage all schools
- No access to tenant data

**School Admin/Teacher/Student**:
- Cannot access other schools' data
- JWT `schoolCode` determines database connection
- `SchoolAccessGuard` prevents cross-school access

**Unique Constraints Per School**:
- `User.email` unique per school (not globally)
- `Student.admissionNumber` unique per school
- `Class.name` unique per school

---

### Database Naming

```
Naming Convention: school_<sanitized_code>

Examples:
- School Code "SIA-001" → Database: school_sia_001
- School Code "DEMO_002" → Database: school_demo_002
- School Code "XYZ @ 123" → Database: school_xyz_123

Sanitization Rules:
1. Lowercase
2. Replace non-alphanumeric with underscore
3. Prefix with "school_"
```

---

### Schema Synchronization

All tenant databases have **identical schema structure**:

```typescript
// In TenantDatabaseService.createSchoolDatabase():

const TENANT_SCHEMAS = {
  User: UserSchema,
  Student: StudentSchema,
  Teacher: TeacherSchema,
  Class: ClassSchema,
  Attendance: AttendanceSchema,
  Exam: ExamSchema,
  Result: ResultSchema,
  Fee: FeeSchema,
  Timetable: TimetableSchema,
  Enrollment: EnrollmentSchema,
  AcademicYear: AcademicYearSchema,
  // ... and 8+ more
};

// Register all schemas with connection
for (const [modelName, schema] of Object.entries(TENANT_SCHEMAS)) {
  connection.model(modelName, schema);
}

// Initialize default roles
await initializeDefaultRoles(connection, schoolCode);
```

---

### School Approval Workflow

```
1. User registers school via /auth/register-school
   ├─→ School created in MAIN DB
   ├─→ Status: PENDING_APPROVAL
   ├─→ Pending admin info stored temporarily
   └─→ No tenant DB created yet

2. Platform Admin approves via /auth/schools/:id/approve
   ├─→ Create school tenant database
   ├─→ Create admin user in tenant DB
   ├─→ Initialize default roles
   ├─→ Set school.status = ACTIVE
   └─→ School ready to use

3. If rejected via /auth/schools/:id/reject
   ├─→ School.status = REJECTED
   ├─→ No tenant DB created
   └─→ User notified

4. If suspended via /schools/:id/suspend
   ├─→ School.status = SUSPENDED
   ├─→ Tenant DB still exists (can be reactivated)
   └─→ Users cannot login

5. If reactivated via /schools/:id/reactivate
   ├─→ School.status = ACTIVE
   ├─→ Users can login again
   └─→ No data lost
```

---

## Service Dependencies

### Dependency Graph

```
AuthService
├─→ UsersService
├─→ SchoolsService
├─→ TenantDatabaseService
└─→ JwtService (NestJS/jwt)

StudentsService
├─→ TenantDatabaseService
└─→ ActivityLogsService

EnrollmentsService
├─→ TenantDatabaseService
├─→ StudentsService
├─→ ClassesService
└─→ ActivityLogsService

ExamsService
├─→ TenantDatabaseService
├─→ ClassesService
├─→ SubjectsService
├─→ StudentsService
└─→ AttendanceService

ResultsService
├─→ TenantDatabaseService
├─→ ExamsService
├─→ StudentsService
├─→ SettingsService
└─→ ActivityLogsService

FeesService
├─→ TenantDatabaseService
├─→ StudentsService
├─→ ClassesService
├─→ AcademicYearsService
└─→ ActivityLogsService

PromotionsService
├─→ TenantDatabaseService
├─→ StudentsService
├─→ ResultsService
├─→ AttendanceService
└─→ EnrollmentsService

ClassesService
├─→ TenantDatabaseService
├─→ SubjectsService
├─→ TeachersService
└─→ StudentsService

TeachersService
├─→ TenantDatabaseService
├─→ SubjectsService
├─→ ClassesService
└─→ ActivityLogsService

NotificationsService
├─→ TenantDatabaseService
└─→ ActivityLogsService

ReportsService
├─→ StudentsService
├─→ ClassesService
├─→ AttendanceService
├─→ FeesService
├─→ ExamsService
├─→ ResultsService
├─→ TeachersService
├─→ AcademicYearsService
├─→ PromotionsService
└─→ TenantDatabaseService

DashboardService
├─→ All above services (aggregates data)
├─→ TenantDatabaseService
└─→ ActivityLogsService

ActivityLogsService (GLOBAL)
├─→ TenantDatabaseService
└─→ ResponseService

RolesService
├─→ TenantDatabaseService
└─→ Uses DEFAULT_SCHOOL_ROLES

ClassTeacherAssignmentsService
├─→ TenantDatabaseService
├─→ TeachersService
├─→ ClassesService
└─→ AcademicYearsService
```

---

### Circular Dependency Prevention

**Pattern Used**: `forwardRef()` for circular imports

```typescript
// Example: class-teacher-assignments.module.ts

@Module({
  imports: [
    MongooseModule.forFeature([...]),
    forwardRef(() => TeachersModule),
    forwardRef(() => ClassesModule),
    forwardRef(() => AcademicYearsModule),
  ],
  providers: [ClassTeacherAssignmentsService],
  exports: [ClassTeacherAssignmentsService],
})
export class ClassTeacherAssignmentsModule {}
```

---

### Service Communication Patterns

**Direct Dependency** (Most Common):
```typescript
constructor(private studentsService: StudentsService) {}
```

**Via Module Exports**:
```typescript
// Module A exports Service A
@Module({
  providers: [ServiceA],
  exports: [ServiceA]
})

// Module B imports Module A
@Module({
  imports: [ModuleA],
  providers: [ServiceB]
})
// ServiceB can inject ServiceA
```

**Global Providers**:
```typescript
// ActivityLogsService is @Global()
// Available in all modules without importing

@Global()
@Module({
  providers: [ActivityLogsService],
  exports: [ActivityLogsService]
})
```

---

### Data Flow Example: Create Student

```
POST /students (Request)
│
├─→ StudentsController.create()
│   ├─→ Extract @CurrentUser() data
│   ├─→ Validate DTO
│   └─→ Call StudentsService.create()
│
├─→ StudentsService.create()
│   ├─→ Get tenant model: tenantDatabaseService.getTenantModel('SIA-001', 'Student')
│   ├─→ Generate admissionNumber
│   ├─→ Insert into school_sia_001.students collection
│   ├─→ Create associated User in school_sia_001.users
│   ├─→ Call ActivityLogsService.create() (optional)
│   └─→ Return created student
│
├─→ AuditLogInterceptor (if enabled)
│   ├─→ Capture action: CREATE
│   ├─→ Save to AuditLog
│   └─→ Include metadata
│
└─→ Response
    {
      "success": true,
      "data": { ... created student ... },
      "message": "Student created successfully"
    }
```

---

## Summary

This **NestJS School Management** application is a sophisticated multi-tenant system with:

✅ **25 Feature Modules** covering all school management aspects  
✅ **Database-per-Tenant** isolation for maximum security  
✅ **25 Database Schemas** with complex relationships  
✅ **150+ API Endpoints** with fine-grained permission control  
✅ **JWT-based Authentication** supporting platform admins & school users  
✅ **Role-Based Access Control** with dynamic permissions  
✅ **Multi-Layer Security** with guards, middleware, interceptors  
✅ **Comprehensive Audit Logging** for compliance & debugging  
✅ **Teacher-Class Scoping** for restricted access patterns  
✅ **Student Transfer & Promotion** workflows with eligibility checks  
✅ **Fee Management** with billing cycles & payment tracking  
✅ **Academic Year Management** with terms, holidays, settings  

All built with **NestJS best practices**: dependency injection, modular architecture, async/await, TypeScript strict mode, comprehensive error handling.

---

**Generated**: May 17, 2026  
**Version**: 1.0  
**Last Updated**: Complete architecture documentation created.
