import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

export type TransferDocument = Transfer & Document;

@Schema({ timestamps: true })
export class Transfer {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Student', required: true })
  student: Types.ObjectId;

  @Prop({ required: true })
  transferType: string; // 'in' or 'out'

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'School' })
  fromSchool: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'School' })
  toSchool: Types.ObjectId;

  @Prop()
  externalSchoolName: string; // For schools not in system

  @Prop()
  externalSchoolAddress: string;

  @Prop({ required: true })
  transferDate: Date;

  @Prop()
  effectiveDate: Date;

  @Prop()
  reason: string;

  @Prop()
  transferCertificateNumber: string;

  @Prop()
  transferCertificateDate: Date;

  @Prop()
  lastClassAttended: string;

  @Prop()
  lastAttendanceDate: Date;

  @Prop()
  conductCertificate: string;

  @Prop({ type: Object })
  documents: {
    transferCertificate: string;
    marksheet: string;
    characterCertificate: string;
    otherDocuments: string[];
  };

  @Prop()
  remarks: string;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User' })
  processedBy: Types.ObjectId;

  @Prop()
  status: string; // pending, completed, cancelled

  /** Where the student was when the transfer was started */
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'AcademicYear' })
  academicYear: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Class' })
  class: Types.ObjectId;

  @Prop()
  section: string;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User' })
  completedBy: Types.ObjectId;

  @Prop()
  completedAt: Date;

  /** Unpaid bills due after the leaving date that were removed on completion */
  @Prop({ default: 0 })
  removedBills: number;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User' })
  cancelledBy: Types.ObjectId;

  @Prop()
  cancelledAt: Date;

  @Prop()
  cancelReason: string;
}

export const TransferSchema = SchemaFactory.createForClass(Transfer);
TransferSchema.index({ transferCertificateNumber: 1 }, { unique: true, partialFilterExpression: { transferCertificateNumber: { $type: 'string' } } });
TransferSchema.index({ student: 1, status: 1 });
TransferSchema.index({ status: 1, createdAt: -1 });
