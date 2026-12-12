import { Schema, Types } from 'mongoose';

/** One settings document for the whole platform (home page text, trial, billing rules). */
export const PlatformSettingsSchema = new Schema(
  { key: { type: String, default: 'main', unique: true }, data: { type: Object, default: {} } },
  { timestamps: true, collection: 'platform_settings', minimize: false },
);

/** Admin's editable copy of each module: name, price, shown or not. */
export const PlatformModuleSchema = new Schema(
  {
    key: { type: String, required: true, unique: true },
    name: { type: String, required: true },
    description: String,
    icon: String,
    category: String,
    core: { type: Boolean, default: false },
    price: { type: Number, default: 0, min: 0 },
    priceType: { type: String, enum: ['flat', 'per_student'], default: 'flat' },
    highlights: { type: [String], default: [] },
    isActive: { type: Boolean, default: true },
    sort: { type: Number, default: 0 },
  },
  { timestamps: true, collection: 'platform_modules' },
);

export const PlatformPlanSchema = new Schema(
  {
    key: { type: String, required: true, unique: true },
    name: { type: String, required: true },
    tagline: String,
    description: String,
    modules: { type: [String], default: [] },
    monthlyPrice: { type: Number, default: 0, min: 0 },
    yearlyPrice: { type: Number, default: 0, min: 0 },
    /** 0 = no limit */
    maxStudents: { type: Number, default: 0, min: 0 },
    highlight: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true },
    sort: { type: Number, default: 0 },
  },
  { timestamps: true, collection: 'platform_plans' },
);

export const PlatformInvoiceSchema = new Schema(
  {
    number: { type: String, required: true, unique: true },
    school: { type: Types.ObjectId, ref: 'School', required: true, index: true },
    schoolName: String,
    schoolCode: String,
    periodStart: Date,
    periodEnd: Date,
    lines: { type: [Object], default: [] },
    subtotal: Number,
    discount: { type: Number, default: 0 },
    tax: { type: Number, default: 0 },
    total: Number,
    currency: String,
    status: { type: String, enum: ['due', 'paid', 'void'], default: 'due', index: true },
    dueDate: Date,
    paidAt: Date,
    paymentMethod: String,
    reference: String,
    notes: String,
  },
  { timestamps: true, collection: 'platform_invoices' },
);
PlatformInvoiceSchema.index({ school: 1, periodStart: 1 });
