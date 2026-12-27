import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

/** A goal a family sets for one subject in one academic year (e.g. 80%). */
@Schema({ timestamps: true, collection: 'student_goals' })
export class StudentGoal {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Student', required: true }) student: Types.ObjectId;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'AcademicYear', required: true }) academicYear: Types.ObjectId;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Subject', required: true }) subject: Types.ObjectId;
  /** target percentage for the year, 1–100 */
  @Prop({ required: true, min: 1, max: 100 }) target: number;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User' }) setBy?: Types.ObjectId;
}
export type StudentGoalDocument = StudentGoal & Document;
export const StudentGoalSchema = SchemaFactory.createForClass(StudentGoal);
StudentGoalSchema.index({ student: 1, academicYear: 1, subject: 1 }, { unique: true });

/** Which revision sessions a student has ticked off for an exam (the plan itself is worked out each time). */
@Schema({ timestamps: true, collection: 'revision_progress' })
export class RevisionProgress {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Student', required: true }) student: Types.ObjectId;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Exam', required: true }) exam: Types.ObjectId;
  /** session keys "YYYY-MM-DD|subjectId" that are done */
  @Prop({ type: [String], default: [] }) done: string[];
}
export type RevisionProgressDocument = RevisionProgress & Document;
export const RevisionProgressSchema = SchemaFactory.createForClass(RevisionProgress);
RevisionProgressSchema.index({ student: 1, exam: 1 }, { unique: true });

export const ACHIEVEMENT_CATEGORIES = ['academic', 'competition', 'sports', 'arts', 'leadership', 'service', 'other'] as const;
export const ACHIEVEMENT_LEVELS = ['class', 'school', 'inter_school', 'district', 'state', 'national', 'international'] as const;

/** An achievement a teacher or the office adds for a student (prizes, certificates, competitions …). */
@Schema({ timestamps: true, collection: 'achievements' })
export class Achievement {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Student', required: true, index: true }) student: Types.ObjectId;
  @Prop({ required: true, trim: true, maxlength: 120 }) title: string;
  @Prop({ enum: ACHIEVEMENT_CATEGORIES, default: 'other' }) category: string;
  @Prop({ enum: ACHIEVEMENT_LEVELS, default: 'school' }) level: string;
  /** e.g. "1st place", "Gold", "Participant" */
  @Prop({ trim: true, maxlength: 60, default: '' }) position: string;
  @Prop({ required: true }) date: Date;
  @Prop({ trim: true, maxlength: 600, default: '' }) description: string;
  /** optional certificate: a link or an uploaded file's address */
  @Prop({ trim: true, maxlength: 500, default: '' }) certificateUrl: string;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'AcademicYear' }) academicYear?: Types.ObjectId;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User' }) addedBy?: Types.ObjectId;
  @Prop({ default: '' }) addedByName: string;
}
export type AchievementDocument = Achievement & Document;
export const AchievementSchema = SchemaFactory.createForClass(Achievement);
AchievementSchema.index({ student: 1, date: -1 });
