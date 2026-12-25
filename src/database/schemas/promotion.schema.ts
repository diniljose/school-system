import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';
import { PromotionStatus } from '../../common/enums/student-status.enum';

export type PromotionDocument = Promotion & Document;

@Schema({ timestamps: true })
export class Promotion {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'School', required: true })
  school: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'AcademicYear', required: true })
  fromAcademicYear: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'AcademicYear', required: true })
  toAcademicYear: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Student', required: true })
  student: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Class', required: true })
  fromClass: Types.ObjectId;

  /** Empty for graduates (they leave after the last class) */
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Class' })
  toClass: Types.ObjectId;

  /** Empty for classes without sections */
  @Prop({ default: '' })
  fromSection: string;

  @Prop({ default: '' })
  toSection: string;

  @Prop({
    type: String,
    enum: PromotionStatus,
    default: PromotionStatus.PENDING,
  })
  status: PromotionStatus;

  @Prop()
  previousPercentage: number;

  @Prop()
  previousAttendance: number;

  @Prop()
  remarks: string;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User' })
  promotedBy: Types.ObjectId;

  @Prop()
  promotedAt: Date;
}

export const PromotionSchema = SchemaFactory.createForClass(Promotion);
