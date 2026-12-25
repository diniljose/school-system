import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

export type SubjectDocument = Subject & Document;

export enum SubjectType {
  CORE = 'core',
  ELECTIVE = 'elective',
  LANGUAGE = 'language',
  PRACTICAL = 'practical',
  THEORY = 'theory',
  LAB = 'lab',
  ACTIVITY = 'activity',
  SPORTS = 'sports',
}

export enum AssessmentComponentCategory {
  THEORY = 'theory',
  ASSIGNMENT = 'assignment',
  LAB = 'lab',
  INTERNAL = 'internal',
  EXTERNAL = 'external',
  OTHER = 'other',
}

@Schema({ _id: false })
export class AssessmentComponent {
  @Prop({ required: true, trim: true })
  name: string;

  @Prop({
    type: String,
    enum: AssessmentComponentCategory,
    default: AssessmentComponentCategory.OTHER,
  })
  category: AssessmentComponentCategory;

  @Prop({ required: true, min: 0 })
  maxMarks: number;
}

export const AssessmentComponentSchema =
  SchemaFactory.createForClass(AssessmentComponent);

@Schema({ _id: false })
export class ClassAssessmentScheme {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Class', required: true })
  class: Types.ObjectId;

  @Prop({ type: [AssessmentComponentSchema], required: true })
  components: AssessmentComponent[];

  @Prop({ required: true, min: 0 })
  passingMarks: number;
}

export const ClassAssessmentSchemeSchema =
  SchemaFactory.createForClass(ClassAssessmentScheme);

@Schema({ _id: false })
export class AssessmentScheme {
  @Prop({ type: [AssessmentComponentSchema], required: true })
  components: AssessmentComponent[];

  @Prop({ required: true, min: 0 })
  passingMarks: number;
}

export const AssessmentSchemeSchema =
  SchemaFactory.createForClass(AssessmentScheme);

@Schema({ timestamps: true })
export class Subject {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'School', required: true })
  school: Types.ObjectId;

  @Prop({ required: true })
  name: string;

  @Prop({ required: true })
  code: string;

  @Prop()
  description: string;

  @Prop({ type: String, enum: SubjectType, required: true })
  type: SubjectType;

  @Prop({ type: [{ type: MongooseSchema.Types.ObjectId, ref: 'Class' }] })
  classes: Types.ObjectId[];

  @Prop({ type: [{ type: MongooseSchema.Types.ObjectId, ref: 'Teacher' }] })
  teachers: Types.ObjectId[];

  @Prop({ default: 0 })
  credits: number;

  @Prop({ default: 0 })
  passingMarks: number;

  @Prop({ default: 100 })
  maxMarks: number;

  @Prop({ default: 0 })
  theoryMarks: number;

  @Prop({ default: 0 })
  practicalMarks: number;

  @Prop({ default: 0 })
  internalMarks: number;

  @Prop({ default: 0 })
  externalMarks: number;

  @Prop({ type: AssessmentSchemeSchema })
  assessmentScheme?: AssessmentScheme;

  @Prop({ type: [ClassAssessmentSchemeSchema], default: [] })
  classAssessmentSchemes: ClassAssessmentScheme[];

  @Prop({ type: Object })
  gradingScheme: {
    A: { min: number; max: number; gpa: number };
    B: { min: number; max: number; gpa: number };
    C: { min: number; max: number; gpa: number };
    D: { min: number; max: number; gpa: number };
    F: { min: number; max: number; gpa: number };
  };

  @Prop()
  syllabus: string;

  @Prop({ type: [String], default: [] })
  resources: string[];

  @Prop({ default: 0 })
  hoursPerWeek: number;

  @Prop({ default: true })
  isMandatory: boolean;

  @Prop({ default: true })
  hasAttendance: boolean;

  @Prop({ default: true })
  hasExam: boolean;

  @Prop({ default: false })
  hasLab: boolean;

  @Prop({ default: true })
  isActive: boolean;

  @Prop({ type: Object })
  metadata: Record<string, any>;
}

export const SubjectSchema = SchemaFactory.createForClass(Subject);

SubjectSchema.index({ 'classAssessmentSchemes.class': 1 });
SubjectSchema.index({ school: 1, code: 1 }, { unique: true });
SubjectSchema.index({ school: 1, name: 1 });
SubjectSchema.index({ school: 1, type: 1 });
SubjectSchema.index({ school: 1, isActive: 1 });
