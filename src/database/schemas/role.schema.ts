/**
 * Role Schema
 * Dynamic, per-school role definitions
 * Stored in each tenant database for school-specific customization
 */
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

export type RoleDocument = Role & Document;

@Schema({
  timestamps: true,
  collection: 'roles',
})
export class Role {
  @Prop({ required: true })
  name: string;

  @Prop({ required: true, unique: true })
  code: string;

  @Prop()
  description?: string;

  @Prop({ type: [String], default: [] })
  permissions: string[]; // Array of permission codes like 'student:create', 'student:view'

  @Prop({ default: false })
  isSystemRole: boolean; // Prevents deletion of core roles

  @Prop({ default: true })
  isActive: boolean;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User' })
  createdBy?: Types.ObjectId;
}

export const RoleSchema = SchemaFactory.createForClass(Role);

// Ensure unique code within school (collection is per-tenant DB)
RoleSchema.index({ code: 1 }, { unique: true });

/**
 * Default roles to be created for each school
 */
/** What the built-in Bus attendant role can do: mark the bus, see notices and their own home screen. */
export const BUS_ATTENDANT_PERMISSIONS = ['bus-attendance:mark', 'bus-attendance:view', 'dashboard:view', 'notification:view'];

export const DEFAULT_SCHOOL_ROLES = [
  {
    name: 'School Administrator',
    code: 'school_admin',
    description: 'Full administrative access to the school',
    isSystemRole: true,
    permissions: [
      'achievement:view', 'achievement:create', 'achievement:delete', // achievements
      'test:create', 'test:manage', // question papers and online tests
      'note:create', 'note:manage', 'note:view', // class notes
      // User management
      'user:create', 'user:view', 'user:update', 'user:delete',
      // Role management
      'role:create', 'role:view', 'role:update', 'role:delete',
      // Dashboard
      'dashboard:view',
      // Student management
      'student:create', 'student:view', 'student:update', 'student:delete', 'student:approve',
      // Teacher management
      'teacher:create', 'teacher:view', 'teacher:update', 'teacher:delete', 'teacher:approve',
      // Parent management
      'parent:create', 'parent:view', 'parent:update', 'parent:delete',
      // Class management
      'class:create', 'class:view', 'class:update', 'class:delete',
      // Subject management
      'subject:create', 'subject:view', 'subject:update', 'subject:delete',
      // Exam management
      'exam:create', 'exam:view', 'exam:update', 'exam:delete',
      // Result management
      'result:create', 'result:view', 'result:update', 'result:delete', 'result:publish',
      // Fee management
      'fee:create', 'fee:view', 'fee:update', 'fee:delete',
      // Attendance
      'attendance:create', 'attendance:view', 'attendance:update', 'attendance:delete',
      // Timetable
      'timetable:create', 'timetable:view', 'timetable:update', 'timetable:delete',
      // Transport
      'transport:create', 'transport:view', 'transport:update', 'transport:delete',
      'bus-attendance:mark', 'bus-attendance:view', // bus attendance (only used when the school turns it on)
      // Academic year
      'academic-year:create', 'academic-year:view', 'academic-year:update', 'academic-year:delete',
      // Reports
      'report:view', 'report:export',
      // Activity logs
      'activity-log:create', 'activity-log:view', 'activity-log:export',
      // Settings
      'settings:view', 'settings:update',
      // Notifications
      'notification:create', 'notification:view', 'notification:delete',
      // Transfers
      'transfer:create', 'transfer:view', 'transfer:update', 'transfer:approve',
      // Promotions
      'promotion:create', 'promotion:view', 'promotion:update', 'promotion:execute',
      // Enrollments
      'enrollment:create', 'enrollment:view', 'enrollment:update', 'enrollment:delete', 'enrollment:bulk',
      // Events
      'event:create', 'event:view', 'event:update', 'event:delete',
      // Class-Teacher Assignments
      'class-assignment:create', 'class-assignment:view', 'class-assignment:update', 'class-assignment:delete',
      // School management
      'school:view', 'school:update',
      // Sections
      'section:create', 'section:view', 'section:update', 'section:delete',
    ],
  },
  {
    name: 'Principal',
    code: 'principal',
    description: 'School principal with full view and limited edit access',
    isSystemRole: true,
    permissions: [
      'achievement:view', 'achievement:create', 'achievement:delete', // achievements
      'test:create', 'test:manage', // question papers and online tests
      'note:create', 'note:manage', 'note:view', // class notes
      // User management
      'user:view', 'user:create', 'user:update',
      // Role management
      'role:view', 'role:create', 'role:update', 'role:delete',
      // Delete (the server keeps anyone with school history and only removes records added by mistake)
      'user:delete', 'student:delete', 'teacher:delete', 'parent:delete', 'class:delete', 'subject:delete', 'exam:delete', 'timetable:delete', 'notification:delete',
      'attendance:delete', 'result:delete', 'transport:delete', 'fee:delete',
      // Dashboard
      'dashboard:view',
      // Student management
      'student:view', 'student:create', 'student:update', 'student:approve',
      // Teacher management
      'teacher:view', 'teacher:create', 'teacher:update', 'teacher:approve',
      // Parent management
      'parent:view', 'parent:create', 'parent:update',
      // Class management
      'class:view', 'class:create', 'class:update',
      // Subject management
      'subject:view', 'subject:create', 'subject:update',
      // Exam management
      'exam:view', 'exam:create', 'exam:update',
      // Result management
      'result:view', 'result:create', 'result:update', 'result:publish',
      // Fee management
      'fee:view', 'fee:create', 'fee:update',
      // Attendance
      'attendance:view', 'attendance:create', 'attendance:update',
      // Timetable
      'timetable:view', 'timetable:create', 'timetable:update',
      // Transport
      'transport:view', 'transport:create', 'transport:update',
      'bus-attendance:mark', 'bus-attendance:view', // bus attendance (only used when the school turns it on)
      // Academic year
      'academic-year:view', 'academic-year:create', 'academic-year:update',
      // Reports
      'report:view', 'report:export',
      // Activity logs
      'activity-log:view', 'activity-log:export',
      // Settings
      'settings:view', 'settings:update',
      // Notifications
      'notification:create', 'notification:view',
      // Transfers
      'transfer:view', 'transfer:create', 'transfer:update', 'transfer:approve',
      // Promotions
      'promotion:view', 'promotion:create', 'promotion:update', 'promotion:execute',
      // Enrollments
      'enrollment:create', 'enrollment:view', 'enrollment:update', 'enrollment:bulk',
      // Events
      'event:create', 'event:view', 'event:update', 'event:delete',
      // Class-Teacher Assignments
      'class-assignment:create', 'class-assignment:view', 'class-assignment:update', 'class-assignment:delete',
      // School & Sections
      'school:view', 'school:update',
      'section:create', 'section:view', 'section:update', 'section:delete',
    ],
  },
  {
    name: 'Vice Principal',
    code: 'vice_principal',
    description: 'Vice principal with similar access to principal',
    isSystemRole: true,
    permissions: [
      'achievement:view', 'achievement:create', 'achievement:delete', // achievements
      'test:create', 'test:manage', // question papers and online tests
      'note:create', 'note:manage', 'note:view', // class notes
      // User management
      'user:view', 'user:create', 'user:update',
      // Role management
      'role:view', 'role:create', 'role:update',
      // Dashboard
      'dashboard:view',
      // Student management
      'student:view', 'student:create', 'student:update', 'student:approve',
      // Teacher management
      'teacher:view', 'teacher:create', 'teacher:update', 'teacher:approve',
      // Parent management
      'parent:view', 'parent:create', 'parent:update',
      // Class management
      'class:view', 'class:create', 'class:update',
      // Subject management
      'subject:view', 'subject:create', 'subject:update',
      // Exam management
      'exam:view', 'exam:create', 'exam:update',
      // Result management
      'result:view', 'result:create', 'result:update', 'result:publish',
      // Fee management
      'fee:view', 'fee:create', 'fee:update',
      // Attendance
      'attendance:view',
      // Timetable
      'timetable:view', 'timetable:create', 'timetable:update',
      // Transport
      'transport:view', 'transport:create', 'transport:update',
      'bus-attendance:mark', 'bus-attendance:view', // bus attendance (only used when the school turns it on)
      // Academic year
      'academic-year:view', 'academic-year:create', 'academic-year:update',
      // Reports
      'report:view', 'report:export',
      // Activity logs
      'activity-log:view',
      // Settings
      'settings:view',
      // Notifications
      'notification:create', 'notification:view',
      // Transfers
      'transfer:view', 'transfer:create', 'transfer:update', 'transfer:approve',
      // Promotions
      'promotion:view', 'promotion:create', 'promotion:update', 'promotion:execute',
      // Enrollments
      'enrollment:create', 'enrollment:view', 'enrollment:update', 'enrollment:bulk',
      // Events
      'event:create', 'event:view', 'event:update', 'event:delete',
      // Class-Teacher Assignments
      'class-assignment:create', 'class-assignment:view', 'class-assignment:update', 'class-assignment:delete',
      // School & Sections
      'school:view',
      'section:create', 'section:view', 'section:update', 'section:delete',
    ],
  },
  {
    name: 'Class Teacher',
    code: 'class_teacher',
    description: 'Teacher with administrative access to assigned classes',
    isSystemRole: true,
    permissions: [
      'achievement:view', 'achievement:create', // achievements
      'test:create', // question papers and online tests
      'note:create', 'note:view', // class notes
      'dashboard:view',
      'student:view', 'student:create', 'student:update', 'student:approve', // For assigned classes only
      'parent:view', 'parent:create', 'parent:update',
      'class:view',
      'subject:view',
      'section:view',
      'teacher:view',
      'exam:view', 'exam:create_own', // class tests for the classes and subjects they teach
      'result:view', 'result:create', 'result:update', // For assigned classes only
      'attendance:view', 'attendance:mark_own', // marks attendance only where they are the class teacher
      'timetable:view',
      'report:view',
      'notification:create', 'notification:view',
      'enrollment:view', 'enrollment:create',
      'event:view',
      'class-assignment:view', 'class-assignment:create', 'class-assignment:update',
    ],
  },
  {
    name: 'Teacher',
    code: 'teacher',
    description: 'Regular teacher with basic access',
    isSystemRole: true,
    permissions: [
      'achievement:view', 'achievement:create', // achievements
      'test:create', // question papers and online tests
      'note:create', 'note:view', // class notes
      'dashboard:view',
      'student:view',
      'parent:view',
      'class:view',
      'subject:view',
      'section:view',
      'teacher:view',
      'exam:view', 'exam:create_own', // class tests for the classes and subjects they teach
      'result:view', 'result:create', 'result:update',
      'attendance:view', 'attendance:mark_own', // marks attendance only where they are the class teacher
      'timetable:view',
      'notification:view',
      'event:view',
      'class-assignment:view',
    ],
  },
  {
    name: 'Subject Teacher',
    code: 'subject_teacher',
    description: 'Teacher with access to assigned subjects',
    isSystemRole: true,
    permissions: [
      'achievement:view', // achievements
      'test:create', // question papers and online tests
      'note:create', 'note:view', // class notes
      'dashboard:view',
      'student:view',
      'class:view',
      'subject:view',
      'section:view',
      'teacher:view',
      'exam:view', 'exam:create_own', // class tests for the classes and subjects they teach
      'result:view', 'result:create', 'result:update', // For assigned subjects only
      'attendance:view', 'attendance:mark_own', // marks attendance only where they are the class teacher
      'timetable:view',
      'notification:view',
      'event:view',
      'class-assignment:view',
    ],
  },
  {
    name: 'Accountant',
    code: 'accountant',
    description: 'Financial management access',
    isSystemRole: true,
    permissions: [
      'dashboard:view',
      'student:view',
      'parent:view',
      'fee:create', 'fee:view', 'fee:update', 'fee:delete',
      'report:view', 'report:export',
    ],
  },
  {
    name: 'Librarian',
    code: 'librarian',
    description: 'Library management access',
    isSystemRole: true,
    permissions: [
      'dashboard:view',
      'student:view',
      'teacher:view',
      'class:view',
    ],
  },
  {
    name: 'Receptionist',
    code: 'receptionist',
    description: 'Front-desk access to registration and school information',
    isSystemRole: true,
    permissions: [
      'dashboard:view',
      'student:view',
      'parent:view',
      'event:view',
      'notification:view',
      'enrollment:view',
      'enrollment:create',
    ],
  },
  {
    name: 'Bus attendant',
    code: 'bus_attendant',
    description: 'Marks who gets on the school bus, morning and evening',
    isSystemRole: true,
    permissions: BUS_ATTENDANT_PERMISSIONS,
  },
  {
    name: 'Parent',
    code: 'parent',
    description: 'Parent with view access to their children only',
    isSystemRole: true,
    permissions: [
      'achievement:view', // achievements
      'test:view', 'note:view', // their child's online tests and class notes
      'dashboard:view', // Their own family dashboard
      'student:view', // Own children only
      'result:view',  // Own children only
      'attendance:view', // Own children only
      'fee:view', // Own children only
      'subject:view', // Their children's class only
      'timetable:view', // Their children's class only
      'notification:view',
      'event:view', // Events for their family
    ],
  },
  {
    name: 'Student',
    code: 'student',
    description: 'Student with view access to own data',
    isSystemRole: true,
    permissions: [
      'achievement:view', // achievements
      'test:take', // question papers and online tests
      'note:view', // class notes
      'dashboard:view', // Their own dashboard
      'result:view', // Own only
      'attendance:view', // Own only
      'fee:view', // Own bills only
      'timetable:view', // Own class only
      'subject:view', // Own class only
      'notification:view',
      'event:view', // Events for them and their class
    ],
  },
];

/**
 * All available permission codes in the system
 */
export const ALL_PERMISSIONS = [
  // User management
  'user:create', 'user:view', 'user:update', 'user:delete',
  // Role management
  'role:create', 'role:view', 'role:update', 'role:delete',
  // Dashboard
  'dashboard:view',
  // Student management
  'student:create', 'student:view', 'student:update', 'student:delete', 'student:approve',
  // Teacher management
  'teacher:create', 'teacher:view', 'teacher:update', 'teacher:delete', 'teacher:approve',
  // Parent management
  'parent:create', 'parent:view', 'parent:update', 'parent:delete',
  // Class management
  'class:create', 'class:view', 'class:update', 'class:delete',
  // Subject management
  'subject:create', 'subject:view', 'subject:update', 'subject:delete',
  // Exam management
  'exam:create', 'exam:view', 'exam:update', 'exam:delete', 'exam:create_own',
  // Result management
  'result:create', 'result:view', 'result:update', 'result:delete', 'result:publish',
  // Fee management
  'fee:create', 'fee:view', 'fee:update', 'fee:delete',
  // Attendance
  'attendance:create', 'attendance:view', 'attendance:update', 'attendance:delete', 'attendance:mark_own',
  // Timetable
  'timetable:create', 'timetable:view', 'timetable:update', 'timetable:delete',
  // Transport
  'transport:create', 'transport:view', 'transport:update', 'transport:delete',
  // Bus attendance (who got on the school bus, morning and evening)
  'bus-attendance:mark', 'bus-attendance:view',
  // Academic year
  'academic-year:create', 'academic-year:view', 'academic-year:update', 'academic-year:delete',
  // Reports
  'report:view', 'report:export',
  // Activity logs
  'activity-log:create', 'activity-log:view', 'activity-log:export',
  // Settings
  'settings:view', 'settings:update',
  // Notifications
  'notification:create', 'notification:view', 'notification:delete',
  // Transfers
  'transfer:create', 'transfer:view', 'transfer:update', 'transfer:approve',
  // Promotions
  'promotion:create', 'promotion:view', 'promotion:update', 'promotion:execute',
  // Enrollments
  'enrollment:create', 'enrollment:view', 'enrollment:update', 'enrollment:delete', 'enrollment:bulk',
  // Events
  'event:create', 'event:view', 'event:update', 'event:delete',
  // Achievements (students' prizes, certificates, competitions)
  'achievement:view', 'achievement:create', 'achievement:delete',
  // Question papers and online tests
  'test:create', 'test:manage', 'test:take', 'test:view',
  // Class notes
  'note:create', 'note:manage', 'note:view',
  // Class-Teacher Assignments
  'class-assignment:create', 'class-assignment:view', 'class-assignment:update', 'class-assignment:delete',
  // School management
  'school:create', 'school:view', 'school:update', 'school:delete',
  // Subscription management
  'subscription:create', 'subscription:view', 'subscription:update', 'subscription:delete',
  // Section management
  'section:create', 'section:view', 'section:update', 'section:delete',
];


/**
 * Permissions added to the built-in roles after schools already exist. Each step runs once per school
 * (the school's database remembers the last step), so a school that later takes a permission away keeps it away.
 */
export const ROLE_DEFAULT_UPGRADES: {
  version: number;
  add?: Record<string, string[]>;
  remove?: Record<string, string[]>;
  /** built-in roles that older schools do not have yet (added only if missing) */
  create?: { name: string; code: string; description: string; permissions: string[] }[];
}[] = [
  {
    version: 1,
    // students and parents see every part of the app that is about their own family (pages show only their own data)
    add: {
      student: ['dashboard:view', 'fee:view', 'timetable:view', 'subject:view', 'result:view', 'attendance:view', 'notification:view', 'event:view'],
      parent: ['dashboard:view', 'subject:view', 'timetable:view', 'student:view', 'result:view', 'attendance:view', 'fee:view', 'notification:view', 'event:view'],
    },
  },
  {
    version: 2,
    // achievements: families see their own, teachers add them, leaders can also remove them
    add: {
      school_admin: ['achievement:view', 'achievement:create', 'achievement:delete'],
      principal: ['achievement:view', 'achievement:create', 'achievement:delete'],
      vice_principal: ['achievement:view', 'achievement:create', 'achievement:delete'],
      class_teacher: ['achievement:view', 'achievement:create'],
      teacher: ['achievement:view', 'achievement:create'],
      subject_teacher: ['achievement:view'],
      student: ['achievement:view'],
      parent: ['achievement:view'],
    },
  },
  {
    version: 3,
    // teachers can set class tests for the classes and subjects they teach (school-wide exams stay with leaders)
    add: {
      class_teacher: ['exam:create_own'],
      teacher: ['exam:create_own'],
      subject_teacher: ['exam:create_own'],
    },
  },
  {
    version: 4,
    // attendance is marked by the principal/admin and by the class teacher of that section only
    add: {
      class_teacher: ['attendance:mark_own'],
      teacher: ['attendance:mark_own'],
      subject_teacher: ['attendance:mark_own'],
    },
    remove: {
      vice_principal: ['attendance:create', 'attendance:update'],
      class_teacher: ['attendance:create', 'attendance:update'],
      teacher: ['attendance:create', 'attendance:update'],
      subject_teacher: ['attendance:create', 'attendance:update'],
    },
  },
  {
    version: 5,
    // question papers and online tests
    add: {
      school_admin: ['test:create', 'test:manage'],
      principal: ['test:create', 'test:manage'],
      vice_principal: ['test:create', 'test:manage'],
      class_teacher: ['test:create'],
      teacher: ['test:create'],
      subject_teacher: ['test:create'],
      student: ['test:take'],
    },
  },
  {
    version: 6,
    // online tests are taken from the student's own sign-in, not the parent's
    add: { student: ['test:take'] },
    remove: { parent: ['test:take'] },
  },
  {
    version: 7,
    // class notes, and parents seeing their child's online tests
    add: {
      school_admin: ['note:create', 'note:manage', 'note:view'],
      principal: ['note:create', 'note:manage', 'note:view'],
      vice_principal: ['note:create', 'note:manage', 'note:view'],
      class_teacher: ['note:create', 'note:view'],
      teacher: ['note:create', 'note:view'],
      subject_teacher: ['note:create', 'note:view'],
      student: ['note:view'],
      parent: ['test:view', 'note:view'],
    },
  },
  {
    version: 8,
    // the principal is the school's top account: they can delete (records with history are kept by the server)
    add: { principal: ['user:delete', 'student:delete', 'teacher:delete', 'parent:delete', 'class:delete', 'subject:delete', 'exam:delete', 'timetable:delete', 'notification:delete'] },
  },
  {
    version: 9,
    // the principal can also remove a register, marks, a vehicle or a fee plan added by mistake (paid plans and history are protected)
    add: { principal: ['attendance:delete', 'result:delete', 'transport:delete', 'fee:delete'] },
  },
  {
    version: 10,
    // bus attendance: leaders can mark and see it; a ready-made Bus attendant role for the staff who ride the bus
    add: {
      school_admin: ['bus-attendance:mark', 'bus-attendance:view'],
      principal: ['bus-attendance:mark', 'bus-attendance:view'],
      vice_principal: ['bus-attendance:mark', 'bus-attendance:view'],
    },
    create: [{ name: 'Bus attendant', code: 'bus_attendant', description: 'Marks who gets on the school bus, morning and evening', permissions: BUS_ATTENDANT_PERMISSIONS }],
  },
];
