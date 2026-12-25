import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';
import { StudentStatus } from '../../common/enums/student-status.enum';
import { addEnrollmentHooks } from '../enrollment-sync';

export type StudentDocument = Student & Document;

@Schema({ timestamps: true })
export class Student {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'School', required: true })
  school: Types.ObjectId;

  @Prop({ required: true })
  admissionNumber: string; // Unique per school

  @Prop({ required: true })
  firstName: string;

  @Prop({ required: true })
  lastName: string;

  @Prop()
  guardianName: string;

  @Prop()
  guardianRelation: string;

  @Prop()
  guardianPhone: string;

  @Prop()
  middleName: string;

  @Prop()
  dateOfBirth: Date;

  @Prop()
  gender: string;

  @Prop()
  bloodGroup: string;

  @Prop()
  nationality: string;

  @Prop()
  religion: string;

  @Prop()
  category: string;

  @Prop()
  photo: string;

  @Prop({ type: Object })
  address: {
    street: string;
    city: string;
    state: string;
    country: string;
    zipCode: string;
  };

  @Prop({ type: Object })
  contact: {
    email: string;
    phone: string;
    emergencyContact: string;
  };

  @Prop({ type: Object, default: () => ({ usesTransport: false }) })
  transportInfo: {
    usesTransport: boolean;
    distanceKm?: number;
  };

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'AcademicYear' })
  currentAcademicYear: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Class' })
  currentClass: Types.ObjectId;

  @Prop({ type: String })
  currentSection: string;

  @Prop()
  rollNumber: string;

  @Prop()
  admissionDate: Date;

  @Prop({ type: String, enum: StudentStatus, default: StudentStatus.ACTIVE })
  status: StudentStatus;

  @Prop({ type: [{ type: MongooseSchema.Types.ObjectId, ref: 'Parent' }] })
  parents: Types.ObjectId[];

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User' })
  user: Types.ObjectId; // Associated login

  // Academic History - tracks all class enrollments
  @Prop({ type: [Object], default: [] })
  academicHistory: {
    academicYear: Types.ObjectId;
    class: Types.ObjectId;
    section: string;
    rollNumber: string;
    result: string; // pass, fail, promoted, retained
    percentage: number;
    rank: number;
    remarks: string;
  }[];

  // Transfer History
  @Prop({ type: [Object], default: [] })
  transferHistory: {
    type: string; // in, out
    date: Date;
    fromSchool: string;
    toSchool: string;
    reason: string;
    transferCertificateNumber: string;
    remarks: string;
  }[];

  @Prop()
  previousSchool: string;

  @Prop()
  previousSchoolTC: string; // Transfer certificate number

  @Prop({ type: Object })
  healthInfo: {
    allergies: string[];
    medicalConditions: string[];
    medications: string[];
    doctorName: string;
    doctorPhone: string;
  };

  @Prop({ type: Object })
  metadata: Record<string, any>;
}

export const StudentSchema = SchemaFactory.createForClass(Student);
// keep one enrollment per student per academic year in step with currentClass / currentSection / currentAcademicYear
addEnrollmentHooks(StudentSchema);

// Compound unique index for admission number per school
StudentSchema.index({ school: 1, admissionNumber: 1 }, { unique: true });
StudentSchema.index({ school: 1, currentClass: 1 });
StudentSchema.index({ school: 1, status: 1 });
StudentSchema.index({ currentClass: 1, status: 1, currentSection: 1 });
// Scale indexes: fast name lookups, newest-first listings and guardian search
StudentSchema.index({ school: 1, lastName: 1, firstName: 1 });
StudentSchema.index({ school: 1, status: 1, createdAt: -1 });
StudentSchema.index({ school: 1, guardianPhone: 1 });
// per-school database: newest students first, filtered by status
StudentSchema.index({ status: 1, createdAt: -1 });
