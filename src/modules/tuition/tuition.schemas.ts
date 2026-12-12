import { Schema, Types } from 'mongoose';

/**
 * Tuition marketplace data. Lives in the main database in its own
 * `tuition_*` collections, separate from schools, so this product can later
 * move to its own service without touching school data.
 */

export const TuitionAccountSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true, select: false },
    name: { type: String, required: true, trim: true },
    phone: String,
    role: { type: String, enum: ['tutor', 'learner'], required: true, index: true },
    /** tutors: pending → approved / rejected / suspended. learners: active / suspended */
    status: { type: String, enum: ['pending', 'approved', 'rejected', 'suspended', 'active'], required: true, index: true },
    rejectionReason: String,
    city: String,
    // learner
    learnerType: { type: String, enum: ['student', 'parent'] },
    childName: String,
    grade: String,
    // tutor
    headline: String,
    bio: String,
    subjects: { type: [String], default: [] },
    levels: { type: [String], default: [] },
    mode: { type: String, enum: ['online', 'in_person', 'both'] },
    languages: { type: [String], default: [] },
    experienceYears: Number,
    hourlyRate: Number,
    ratingAvg: { type: Number, default: 0 },
    ratingCount: { type: Number, default: 0 },
    studentsCount: { type: Number, default: 0 },
    lastLoginAt: Date,
  },
  { timestamps: true, collection: 'tuition_accounts' },
);
TuitionAccountSchema.index({ role: 1, status: 1, ratingAvg: -1 });

export const TuitionCourseSchema = new Schema(
  {
    tutor: { type: Types.ObjectId, ref: 'TuitionAccount', required: true, index: true },
    title: { type: String, required: true },
    subject: { type: String, required: true, index: true },
    level: String,
    description: String,
    outcomes: { type: [String], default: [] },
    tags: { type: [String], default: [] },
    mode: { type: String, enum: ['online', 'in_person', 'both'], default: 'online' },
    city: String,
    price: { type: Number, default: 0, min: 0 },
    priceUnit: { type: String, enum: ['month', 'course', 'hour', 'session'], default: 'month' },
    currency: String,
    schedule: String,
    startDate: Date,
    durationWeeks: Number,
    /** 0 = no limit */
    seats: { type: Number, default: 0, min: 0 },
    status: { type: String, enum: ['draft', 'published'], default: 'draft', index: true },
    hiddenByAdmin: { type: Boolean, default: false, index: true },
    hiddenReason: String,
    enrolledCount: { type: Number, default: 0 },
    ratingAvg: { type: Number, default: 0 },
    ratingCount: { type: Number, default: 0 },
  },
  { timestamps: true, collection: 'tuition_courses' },
);
TuitionCourseSchema.index({ title: 'text', subject: 'text', tags: 'text', description: 'text' });

export const TuitionEnrollmentSchema = new Schema(
  {
    course: { type: Types.ObjectId, ref: 'TuitionCourse', required: true, index: true },
    tutor: { type: Types.ObjectId, ref: 'TuitionAccount', required: true, index: true },
    learner: { type: Types.ObjectId, ref: 'TuitionAccount', required: true, index: true },
    learnerName: String,
    childName: String,
    message: String,
    status: { type: String, enum: ['requested', 'active', 'declined', 'cancelled', 'completed'], default: 'requested', index: true },
    decidedAt: Date,
    note: String,
  },
  { timestamps: true, collection: 'tuition_enrollments' },
);

export const TuitionReviewSchema = new Schema(
  {
    course: { type: Types.ObjectId, ref: 'TuitionCourse', required: true, index: true },
    tutor: { type: Types.ObjectId, ref: 'TuitionAccount', required: true, index: true },
    learner: { type: Types.ObjectId, ref: 'TuitionAccount', required: true },
    learnerName: String,
    rating: { type: Number, min: 1, max: 5, required: true },
    comment: String,
    tutorReply: String,
    hidden: { type: Boolean, default: false, index: true },
    hiddenReason: String,
  },
  { timestamps: true, collection: 'tuition_reviews' },
);
TuitionReviewSchema.index({ course: 1, learner: 1 }, { unique: true });
