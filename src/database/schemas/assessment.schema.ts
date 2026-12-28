import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

/**
 * Question papers and online tests.
 *
 * - BankQuestion: a reusable question in the school's bank (a template).
 * - TestPaper: a paper for one class + subject. Each question on it is a COPY (snapshot) of the bank question,
 *   so a paper can change marks, wording or options without touching the bank or other papers.
 * - TestAttempt: one student's online attempt, graded on the server.
 * - MediaFile: a picture used in a question; stored privately (S3 or disk) and only served through the app.
 */

export const QUESTION_TYPES = ['mcq', 'true_false', 'fill_blank', 'short', 'long'] as const;
export type QuestionType = typeof QUESTION_TYPES[number];
export const DIFFICULTIES = ['easy', 'medium', 'hard'] as const;

/** One answer option of a multiple-choice question. `id` stays the same when options are shuffled. */
@Schema({ _id: false })
export class QuestionOption {
  @Prop({ required: true }) id: string;
  @Prop({ default: '', maxlength: 1000 }) text: string;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'MediaFile' }) image?: Types.ObjectId;
  @Prop({ default: false }) correct: boolean;
}
export const QuestionOptionSchema = SchemaFactory.createForClass(QuestionOption);

/** The content of a question; shared by the bank and by paper items. */
@Schema({ _id: false })
export class QuestionBody {
  @Prop({ enum: QUESTION_TYPES, required: true }) type: string;
  /** the question; for fill_blank, "___" marks each blank */
  @Prop({ required: true, maxlength: 5000 }) text: string;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'MediaFile' }) image?: Types.ObjectId;
  /** mcq: several right answers allowed when multi is true */
  @Prop({ default: false }) multi: boolean;
  @Prop({ type: [QuestionOptionSchema], default: [] }) options: QuestionOption[];
  /** true_false: the right answer */
  @Prop() answerBool?: boolean;
  /** fill_blank / short: accepted answers (any one counts, case and extra spaces ignored) */
  @Prop({ type: [String], default: [] }) accepted: string[];
  /** short / long: model answer or marking guide shown to the marker only */
  @Prop({ maxlength: 5000 }) guide?: string;
  /** long: suggested answer length in words (shown to students) */
  @Prop() words?: number;
}
export const QuestionBodySchema = SchemaFactory.createForClass(QuestionBody);

@Schema({ timestamps: true, collection: 'bank_questions' })
export class BankQuestion {
  @Prop({ type: QuestionBodySchema, required: true }) body: QuestionBody;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Subject', required: true, index: true }) subject: Types.ObjectId;
  /** grade levels it suits (e.g. 5, 6); empty = any */
  @Prop({ type: [Number], default: [] }) grades: number[];
  @Prop({ trim: true, maxlength: 120 }) topic?: string;
  @Prop({ enum: DIFFICULTIES, default: 'medium' }) difficulty: string;
  @Prop({ default: 1, min: 0 }) marks: number;
  /** lower-case words for searching and suggestions */
  @Prop({ type: [String], default: [], index: true }) words: string[];
  /** 'school' = every teacher of the subject can find and use it; 'private' = only its author */
  @Prop({ enum: ['school', 'private'], default: 'school' }) visibility: string;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true }) createdBy: Types.ObjectId;
  @Prop() createdByName?: string;
  @Prop({ default: 0 }) usedCount: number;
  @Prop() lastUsedAt?: Date;
  @Prop({ default: false, index: true }) archived: boolean;
}
export type BankQuestionDocument = BankQuestion & Document;
export const BankQuestionSchema = SchemaFactory.createForClass(BankQuestion);
BankQuestionSchema.index({ subject: 1, archived: 1, visibility: 1, updatedAt: -1 });
BankQuestionSchema.index({ subject: 1, archived: 1, topic: 1 });
BankQuestionSchema.index({ 'body.text': 'text', topic: 'text' });

/** A question placed on a paper (its own copy). */
@Schema()
export class PaperItem {
  _id?: Types.ObjectId;
  @Prop({ type: QuestionBodySchema, required: true }) body: QuestionBody;
  @Prop({ required: true, min: 0, max: 1000 }) marks: number;
  /** mcq with several right answers: give part marks for each right pick */
  @Prop({ default: false }) partial: boolean;
  /** the bank question it came from, if any */
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'BankQuestion' }) source?: Types.ObjectId;
}
export const PaperItemSchema = SchemaFactory.createForClass(PaperItem);

@Schema()
export class PaperSection {
  _id?: Types.ObjectId;
  @Prop({ default: '', maxlength: 200 }) title: string;
  @Prop({ default: '', maxlength: 2000 }) instructions: string;
  @Prop({ type: [PaperItemSchema], default: [] }) items: PaperItem[];
}
export const PaperSectionSchema = SchemaFactory.createForClass(PaperSection);

@Schema({ _id: false })
export class TestSettings {
  /** minutes for an online attempt; 0 = no timer */
  @Prop({ default: 0, min: 0, max: 600 }) duration: number;
  @Prop() opensAt?: Date;
  @Prop() closesAt?: Date;
  @Prop({ default: true }) shuffleQuestions: boolean;
  @Prop({ default: true }) shuffleOptions: boolean;
  @Prop({ default: 1, min: 1, max: 5 }) attempts: number;
  /** when students see their marks: right after submitting, or when the teacher releases them */
  @Prop({ enum: ['on_submit', 'on_release'], default: 'on_release' }) showResult: string;
  /** show the right answers with the marks */
  @Prop({ default: false }) showAnswers: boolean;
  @Prop({ default: false }) fullscreen: boolean;
  /** leaving the test screen this many times submits the test; 0 = only record it */
  @Prop({ default: 0, min: 0, max: 20 }) leaveLimit: number;
}
export const TestSettingsSchema = SchemaFactory.createForClass(TestSettings);

export const PAPER_STATUSES = ['draft', 'ready', 'live', 'closed'] as const;

@Schema({ timestamps: true, collection: 'test_papers' })
export class TestPaper {
  @Prop({ required: true, trim: true, maxlength: 200 }) title: string;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'AcademicYear', index: true }) academicYear?: Types.ObjectId;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Class', required: true, index: true }) class: Types.ObjectId;
  /** sections taking it; empty = whole class */
  @Prop({ type: [String], default: [] }) sections: string[];
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Subject', required: true, index: true }) subject: Types.ObjectId;
  /** the exam paper it belongs to (header details come from there) */
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Exam', index: true }) exam?: Types.ObjectId;
  @Prop() examName?: string;
  @Prop() date?: Date;
  @Prop() startTime?: string;
  @Prop() endTime?: string;
  /** the exam's maximum marks for this subject (the paper should add up to this) */
  @Prop() maxMarks?: number;
  @Prop() passingMarks?: number;
  @Prop({ default: '', maxlength: 3000 }) instructions: string;
  @Prop({ type: [PaperSectionSchema], default: [] }) parts: PaperSection[];
  /** online: students take it in the app; offline: printed; both */
  @Prop({ enum: ['offline', 'online', 'both'], default: 'offline' }) mode: string;
  @Prop({ type: TestSettingsSchema, default: () => ({}) }) settings: TestSettings;
  @Prop({ enum: PAPER_STATUSES, default: 'draft', index: true }) status: string;
  /** marks released to students (online) */
  @Prop({ default: false }) released: boolean;
  /** marks copied into the exam results */
  @Prop() sentToResultsAt?: Date;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true, index: true }) createdBy: Types.ObjectId;
  @Prop() createdByName?: string;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User' }) updatedBy?: Types.ObjectId;
  /** bumps on every save so two open editors cannot overwrite each other */
  @Prop({ default: 1 }) rev: number;
  /** who printed it and when (leak tracing) */
  @Prop({ type: [{ by: String, byName: String, at: Date, copies: Number, withAnswers: Boolean }], default: [] })
  prints: { by: string; byName: string; at: Date; copies: number; withAnswers: boolean }[];
}
export type TestPaperDocument = TestPaper & Document;
export const TestPaperSchema = SchemaFactory.createForClass(TestPaper);
TestPaperSchema.index({ class: 1, subject: 1, status: 1 });
TestPaperSchema.index({ createdBy: 1, updatedAt: -1 });

@Schema({ _id: false })
export class AttemptAnswer {
  @Prop({ required: true }) item: string;
  /** mcq: chosen option ids */
  @Prop({ type: [String], default: undefined }) choice?: string[];
  @Prop() bool?: boolean;
  /** fill_blank: one entry per blank; short/long: a single entry */
  @Prop({ type: [String], default: undefined }) text?: string[];
  /** marks given (auto or by the marker) */
  @Prop() marks?: number;
  @Prop() auto?: boolean;
  @Prop({ maxlength: 1000 }) feedback?: string;
}
export const AttemptAnswerSchema = SchemaFactory.createForClass(AttemptAnswer);

@Schema({ timestamps: true, collection: 'test_attempts' })
export class TestAttempt {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'TestPaper', required: true, index: true }) paper: Types.ObjectId;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Student', required: true, index: true }) student: Types.ObjectId;
  @Prop({ default: 1 }) number: number;
  @Prop({ required: true }) startedAt: Date;
  /** server-side end time; answers after it are not accepted */
  @Prop() deadline?: Date;
  @Prop() submittedAt?: Date;
  @Prop({ default: false }) autoSubmitted: boolean;
  /** this student's order of item ids, and option order per item */
  @Prop({ type: [String], default: [] }) order: string[];
  @Prop({ type: MongooseSchema.Types.Mixed, default: {} }) optionOrder: Record<string, string[]>;
  @Prop({ type: [AttemptAnswerSchema], default: [] }) answers: AttemptAnswer[];
  @Prop({ enum: ['in_progress', 'submitted', 'marked'], default: 'in_progress', index: true }) status: string;
  @Prop() score?: number;
  @Prop() maxScore?: number;
  /** items still waiting for a person to mark */
  @Prop({ default: 0 }) pending: number;
  @Prop({ default: 0 }) leaves: number;
  @Prop({ type: [{ at: Date, kind: String }], default: [] }) events: { at: Date; kind: string }[];
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User' }) markedBy?: Types.ObjectId;
}
export type TestAttemptDocument = TestAttempt & Document;
export const TestAttemptSchema = SchemaFactory.createForClass(TestAttempt);
TestAttemptSchema.index({ paper: 1, student: 1, number: 1 }, { unique: true });

@Schema({ timestamps: true, collection: 'media_files' })
export class MediaFile {
  /** 's3' or 'disk' */
  @Prop({ required: true }) store: string;
  @Prop({ required: true }) key: string;
  @Prop({ required: true }) mime: string;
  @Prop({ required: true }) size: number;
  @Prop() width?: number;
  @Prop() height?: number;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true }) uploadedBy: Types.ObjectId;
  @Prop() name?: string;
  /** 'image' or 'pdf' */
  @Prop({ default: 'image' }) kind: string;
  @Prop() pages?: number;
}
export type MediaFileDocument = MediaFile & Document;
export const MediaFileSchema = SchemaFactory.createForClass(MediaFile);
