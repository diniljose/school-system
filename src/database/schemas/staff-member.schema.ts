import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

export type StaffMemberDocument = StaffMember & Document;

/** People who work at the school but are not teachers: management, office and support staff. */
export const STAFF_CATEGORIES = ['management', 'office', 'support'] as const;
export type StaffCategory = (typeof STAFF_CATEGORIES)[number];

@Schema({ timestamps: true, collection: 'staff_members' })
export class StaffMember {
  @Prop({ required: true, trim: true }) firstName: string;
  @Prop({ trim: true, default: '' }) lastName: string;
  @Prop({ trim: true }) phone?: string;
  @Prop({ trim: true, lowercase: true }) email?: string;
  @Prop() photo?: string;
  @Prop({ enum: ['male', 'female', 'other'] }) gender?: string;
  @Prop({ type: String, enum: STAFF_CATEGORIES, required: true, default: 'office' }) category: StaffCategory;
  /** Job title in the school's own words, e.g. "Accountant", "Bus driver", "Head of office" */
  @Prop({ trim: true }) designation?: string;
  @Prop({ trim: true }) department?: string;
  @Prop() joiningDate?: Date;
  @Prop({ trim: true }) notes?: string;
  /** App login, when this person has one */
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User' }) user?: Types.ObjectId;
  @Prop({ default: true }) isActive: boolean;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User' }) createdBy?: Types.ObjectId;
}

export const StaffMemberSchema = SchemaFactory.createForClass(StaffMember);
StaffMemberSchema.index({ isActive: 1, category: 1, firstName: 1 });
StaffMemberSchema.index({ user: 1 }, { sparse: true });
