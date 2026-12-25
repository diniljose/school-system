import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

export type TeachingHistoryDocument = TeachingHistory & Document;

/**
 * Who taught a subject in a class section, and from when to when.
 * Lets the teacher analysis compare students' results before and after a teacher took over.
 * `to` is empty while the teacher still teaches it.
 */
@Schema({ timestamps: true, collection: 'teaching_history' })
export class TeachingHistory {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Teacher', required: true }) teacher: Types.ObjectId;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Class', required: true }) class: Types.ObjectId;
  @Prop({ default: '' }) section: string;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Subject', required: true }) subject: Types.ObjectId;
  @Prop({ required: true }) from: Date;
  @Prop({ type: Date, default: null }) to: Date | null;
}

export const TeachingHistorySchema = SchemaFactory.createForClass(TeachingHistory);
TeachingHistorySchema.index({ teacher: 1, from: 1 });
TeachingHistorySchema.index({ class: 1, section: 1, subject: 1, from: 1 });
