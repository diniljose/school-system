import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

export type SchoolDocument = School & Document;

/**
 * School status for approval workflow
 */
export enum SchoolStatus {
  PENDING_APPROVAL = 'pending_approval',
  ACTIVE = 'active',
  REJECTED = 'rejected',
  SUSPENDED = 'suspended',
}

@Schema({ timestamps: true })
export class School {
  @Prop({ required: true })
  name: string;

  @Prop({ required: true, unique: true })
  code: string; // Unique school code

  @Prop({ required: true, unique: true })
  slug: string; // URL-friendly identifier

  @Prop()
  logo: string;

  @Prop()
  address: string;

  @Prop()
  city: string;

  @Prop()
  state: string;

  @Prop()
  country: string;

  @Prop()
  zipCode: string;

  @Prop()
  phone: string;

  @Prop()
  email: string;

  @Prop()
  website: string;

  @Prop({ type: Object })
  settings: {
    academicYearStart: number; // Month (1-12)
    academicYearEnd: number;
    gradingSystem: string;
    attendanceType: string;
    feeStructure: string;
    currency: string;
    timezone: string;
    dateFormat: string;
    workingDays: string[];
  };

  @Prop({ type: Object })
  features: {
    attendance: boolean;
    fees: boolean;
    exams: boolean;
    library: boolean;
    transport: boolean;
    hostel: boolean;
    canteen: boolean;
    notifications: boolean;
    parentPortal: boolean;
    studentPortal: boolean;
    onlinePayment: boolean;
  };

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Subscription' })
  subscription: Types.ObjectId;

  @Prop({ default: true })
  isActive: boolean;

  /**
   * School approval status (required for approval workflow)
   */
  @Prop({
    type: String,
    enum: SchoolStatus,
    default: SchoolStatus.PENDING_APPROVAL,
  })
  status: SchoolStatus;

  /**
   * Name of the tenant database for this school
   */
  @Prop()
  dbName: string;

  /**
   * Admin user who registered the school (stored before tenant DB creation)
   */
  @Prop({ type: Object })
  pendingAdmin: {
    firstName: string;
    lastName: string;
    email: string;
    passwordHash: string;
    phone?: string;
  };

  /**
   * Rejection reason (if status = REJECTED)
   */
  @Prop()
  rejectionReason: string;

  /**
   * Approval timestamp
   */
  @Prop()
  approvedAt: Date;

  /**
   * Super Admin who approved/rejected
   */
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User' })
  approvedBy: Types.ObjectId;

  /**
   * Per-school branding & experience configuration (colors, fonts, layout,
   * report letterhead, quick actions, module visibility). Stored on the master
   * school document so it can be served publicly (login page) by school code.
   */
  @Prop({ type: Object, default: null })
  branding: Record<string, any>;

  @Prop({ type: Object })
  metadata: Record<string, any>;

  /** Plan, modules, trial and billing period (managed by the platform admin). */
  @Prop({ type: Object, default: undefined })
  plan: Record<string, any>;
}

export const SchoolSchema = SchemaFactory.createForClass(School);

// Indexes for better query performance
// code & slug are already indexed via `unique: true` on their @Prop.
SchoolSchema.index({ isActive: 1 });
SchoolSchema.index({ status: 1, createdAt: -1 });
