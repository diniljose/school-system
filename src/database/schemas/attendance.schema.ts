import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';
import { AttendanceStatus } from '../../common/enums/student-status.enum';

export type AttendanceDocument = Attendance & Document;

@Schema({ timestamps: true })
export class Attendance {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'School' })
  school: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'AcademicYear', required: true })
  academicYear: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Class', required: true })
  class: Types.ObjectId;

  @Prop({ required: true })
  section: string;

  @Prop({ required: true })
  date: Date;

  @Prop({ type: [Object], required: true })
  records: {
    student: Types.ObjectId;
    status: AttendanceStatus;
    inTime: string;
    outTime: string;
    remarks: string;
  }[];

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User' })
  markedBy: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Subject' })
  subject: Types.ObjectId; // For subject-wise attendance

  @Prop()
  period: number; // Period number if period-wise

  /** Who last changed the register after it was first taken (markedBy stays the first person) */
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User' })
  lastChangedBy: Types.ObjectId;

  @Prop()
  lastChangedAt: Date;

  /** Every change after the first save: who, when, why, and which students moved from what to what (newest last, last 30 kept) */
  @Prop({ type: [Object], default: [] })
  changes: {
    at: Date;
    by: Types.ObjectId;
    byName: string;
    reason: string;
    late: boolean;
    notified: number;
    items: { student: Types.ObjectId; name: string; from: string; to: string }[];
  }[];
}

export const AttendanceSchema = SchemaFactory.createForClass(Attendance);

// Create two unique indexes - one for multi-tenant (with school), one for single-tenant (without school)
// This allows both deployment modes to work correctly
AttendanceSchema.index(
  { school: 1, class: 1, section: 1, date: 1, subject: 1 },
  { unique: true, sparse: true }, // sparse: true allows null values
);
AttendanceSchema.index(
  { class: 1, section: 1, date: 1, subject: 1 },
  { unique: true, sparse: true },
);
// one student's days (profile, analysis) and one day across the school (dashboard)
AttendanceSchema.index({ 'records.student': 1, date: -1 });
AttendanceSchema.index({ date: -1 });
