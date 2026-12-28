import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

/** A file attached to a class note (stored privately, shown through short-lived links). */
@Schema({ _id: false })
export class NoteFile {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'MediaFile', required: true }) media: Types.ObjectId;
  @Prop() name?: string;
  /** 'pdf' or 'image' */
  @Prop() kind?: string;
  @Prop() size?: number;
  @Prop() pages?: number;
}
export const NoteFileSchema = SchemaFactory.createForClass(NoteFile);

/**
 * Class notes: what a teacher shares after a lesson (a PDF, photos of the board or a typed summary).
 * Students and parents of that class see them under "Class notes". The words in the files are read
 * once, on this server, so the teacher can turn the notes into questions later.
 */
@Schema({ timestamps: true, collection: 'class_notes' })
export class ClassNote {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'AcademicYear', index: true }) academicYear?: Types.ObjectId;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Class', required: true, index: true }) class: Types.ObjectId;
  /** sections that see it; empty = the whole class */
  @Prop({ type: [String], default: [] }) sections: string[];
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Subject', required: true, index: true }) subject: Types.ObjectId;
  @Prop({ required: true, trim: true, maxlength: 200 }) title: string;
  /** the day of the lesson */
  @Prop({ required: true }) date: Date;
  @Prop({ trim: true, maxlength: 5000, default: '' }) description: string;
  @Prop({ type: [NoteFileSchema], default: [] }) files: NoteFile[];
  /** words read from the files (for making questions); not shown to students */
  @Prop({ default: '' }) text: string;
  @Prop({ enum: ['none', 'reading', 'ready', 'failed'], default: 'none' }) textStatus: string;
  @Prop() textPages?: number;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true }) createdBy: Types.ObjectId;
  @Prop() createdByName?: string;
}
export type ClassNoteDocument = ClassNote & Document;
export const ClassNoteSchema = SchemaFactory.createForClass(ClassNote);
ClassNoteSchema.index({ class: 1, subject: 1, date: -1 });
ClassNoteSchema.index({ createdBy: 1, date: -1 });
