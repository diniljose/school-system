import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

export type FeeActivityDocument = FeeActivity & Document;

/**
 * One line in the Fees "Recent activity" list: who did what, for which student,
 * and how to undo it.
 */
@Schema({ timestamps: true, collection: 'fee_activities' })
export class FeeActivity {
  /** payment | discount | fine | waive | adj_create | adj_update | adj_stop | plan_create | plan_update | plan_active | copy_year | undo */
  @Prop({ required: true, index: true })
  type: string;

  /** Plain sentence, e.g. "Received ₹1,000 by UPI" */
  @Prop({ required: true })
  title: string;

  @Prop()
  detail?: string;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Student', index: true })
  student?: Types.ObjectId;

  @Prop() studentName?: string;
  @Prop() className?: string;
  @Prop() admissionNumber?: string;

  @Prop({ type: [MongooseSchema.Types.ObjectId], default: [] })
  feeIds: Types.ObjectId[];

  @Prop({ default: 0 })
  amount: number;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User' })
  by?: Types.ObjectId;

  @Prop() byName?: string;

  /** What Undo needs; empty = cannot be undone */
  @Prop({ type: Object })
  undo?: Record<string, any> | null;

  @Prop() undoneAt?: Date;
  @Prop() undoneByName?: string;
}

export const FeeActivitySchema = SchemaFactory.createForClass(FeeActivity);
FeeActivitySchema.index({ createdAt: -1 });
