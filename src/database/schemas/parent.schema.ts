import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

export type ParentDocument = Parent & Document;

@Schema({ timestamps: true })
export class Parent {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'School', required: true })
  school: Types.ObjectId;

  @Prop({ required: true })
  firstName: string;

  @Prop({ default: '' })
  lastName: string;

  @Prop({ required: true })
  relationship: string; // father, mother, guardian

  @Prop({ trim: true, lowercase: true })
  email?: string;

  @Prop({ required: true })
  phone: string;

  @Prop()
  alternatePhone: string;

  @Prop()
  occupation: string;

  @Prop()
  workplace: string;

  @Prop({ type: Object })
  address: {
    street: string;
    city: string;
    state: string;
    country: string;
    zipCode: string;
  };

  @Prop({ type: [{ type: MongooseSchema.Types.ObjectId, ref: 'Student' }] })
  children: Types.ObjectId[];

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User' })
  user: Types.ObjectId;

  @Prop({ default: true })
  isActive: boolean;

  @Prop({ default: false })
  isPrimary: boolean; // Primary contact
}

export const ParentSchema = SchemaFactory.createForClass(Parent);

// Scale indexes for parent lookups
ParentSchema.index({ school: 1, phone: 1 });
ParentSchema.index({ children: 1 });
ParentSchema.index({ school: 1, email: 1 });
ParentSchema.index({ school: 1, lastName: 1, firstName: 1 });
