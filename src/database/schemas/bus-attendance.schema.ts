import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

/**
 * Bus attendance: one record per student, per trip (morning or evening), per day.
 *  on      = got on the bus (marked by staff)
 *  absent  = not on the bus (marked by staff, or when staff finished the trip without them)
 *  parent  = the family takes them this time (said by the parent, or by staff)
 * When a child is marked absent, the parent can answer: ok = "I know", missing = "they should be on the bus".
 */
export type BusMarkDocument = BusMark & Document;

@Schema({ timestamps: true, collection: 'bus_marks' })
export class BusMark {
  @Prop({ type: MongooseSchema.Types.ObjectId, required: true, index: true }) bus: Types.ObjectId;
  @Prop({ required: true }) date: string; // YYYY-MM-DD in the school's own time zone
  @Prop({ required: true, enum: ['morning', 'evening'] }) trip: string;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Student', required: true }) student: Types.ObjectId;
  @Prop({ required: true, enum: ['on', 'absent', 'parent'] }) status: string;
  @Prop({ type: MongooseSchema.Types.ObjectId }) by?: Types.ObjectId;
  @Prop() byName?: string;
  @Prop({ enum: ['staff', 'parent', 'auto'] }) byKind?: string;
  @Prop() at?: Date;
  /** the parent's answer to an absent mark */
  @Prop({ enum: ['ok', 'missing'] }) reply?: string;
  @Prop() replyAt?: Date;
  @Prop() replyBy?: string;
  /** a parent was told this child got on (so they are told only once per trip) */
  @Prop() toldOnAt?: Date;
  @Prop() toldAbsentAt?: Date;
}
export const BusMarkSchema = SchemaFactory.createForClass(BusMark);
BusMarkSchema.index({ date: 1, trip: 1, student: 1 }, { unique: true });
BusMarkSchema.index({ bus: 1, date: 1, trip: 1 });

/** One bus trip on one day: when staff finished it, and whether the "not marked" reminder went out. */
export type BusTripDocument = BusTrip & Document;

@Schema({ timestamps: true, collection: 'bus_trips' })
export class BusTrip {
  @Prop({ type: MongooseSchema.Types.ObjectId, required: true }) bus: Types.ObjectId;
  @Prop({ required: true }) date: string;
  @Prop({ required: true, enum: ['morning', 'evening'] }) trip: string;
  @Prop() doneAt?: Date;
  @Prop({ type: MongooseSchema.Types.ObjectId }) doneBy?: Types.ObjectId;
  @Prop() doneByName?: string;
  @Prop() remindedAt?: Date;
}
export const BusTripSchema = SchemaFactory.createForClass(BusTrip);
BusTripSchema.index({ bus: 1, date: 1, trip: 1 }, { unique: true });
