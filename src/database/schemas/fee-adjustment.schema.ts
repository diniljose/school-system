import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

export type FeeAdjustmentDocument = FeeAdjustment & Document;

export enum FeeAdjustmentKind {
  WAIVER = 'waiver',     // 100% off the chosen fees
  DISCOUNT = 'discount', // % or fixed amount off
  EXTRA = 'extra',       // an additional charge (hostel, lunch, extra class…)
}

/**
 * A standing rule for one student, applied to every bill created for them
 * (or only the next one). Lets a school give a sibling discount, staff-child
 * waiver, scholarship or an extra charge once, instead of editing every bill.
 */
@Schema({ timestamps: true, collection: 'fee_adjustments' })
export class FeeAdjustment {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Student', required: true, index: true })
  student: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'AcademicYear', required: true })
  academicYear: Types.ObjectId;

  @Prop({ type: String, enum: FeeAdjustmentKind, required: true })
  kind: FeeAdjustmentKind;

  /** 'percent' or 'amount' (ignored for waivers) */
  @Prop({ type: String, enum: ['percent', 'amount'], default: 'percent' })
  valueType: 'percent' | 'amount';

  @Prop({ default: 0, min: 0 })
  value: number;

  /** Fee heads it applies to (e.g. ["Tuition"]); empty = all fees */
  @Prop({ type: [String], default: [] })
  feeHeads: string[];

  /** Shown on the bill and receipt, e.g. "Sibling discount" */
  @Prop({ required: true, trim: true })
  label: string;

  /** 'every' = every bill in the period; 'once' = the next bill only */
  @Prop({ type: String, enum: ['every', 'once'], default: 'every' })
  repeat: 'every' | 'once';

  @Prop({ type: Date, required: true })
  startDate: Date;

  @Prop({ type: Date })
  endDate?: Date;

  /** For 'once': the bill it was used on */
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Fee' })
  usedOnFee?: Types.ObjectId;

  @Prop({ default: true })
  isActive: boolean;

  /** Same id for rules created together for many students */
  @Prop()
  groupId?: string;

  @Prop()
  note?: string;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User' })
  createdBy?: Types.ObjectId;
}

export const FeeAdjustmentSchema = SchemaFactory.createForClass(FeeAdjustment);
FeeAdjustmentSchema.index({ student: 1, academicYear: 1, isActive: 1 });
FeeAdjustmentSchema.index({ academicYear: 1, isActive: 1, kind: 1 });
