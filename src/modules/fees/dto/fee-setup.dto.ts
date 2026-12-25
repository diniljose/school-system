import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsMongoId,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { BillingCycle } from '../../../database/schemas/fee-structure.schema';
import { FeeComponentDto } from './fee-structure.dto';

/** Per-class amounts: { classId, amounts: { "Tuition": 2500, "Lab": 300 } } */
export class ClassAmountOverrideDto {
  @IsMongoId()
  classId: string;

  @IsObject()
  amounts: Record<string, number>;
}

export type IfExists = 'skip' | 'replace';
export type GenerateMode = 'auto' | 'none' | 'current' | 'all';

/**
 * Create one fee plan for many classes at once (or all classes).
 */
export class BulkCreateFeeStructuresDto {
  @IsMongoId()
  academicYear: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsMongoId({ each: true })
  classIds?: string[];

  /** Apply to every active class (ignores classIds). */
  @IsOptional()
  @IsBoolean()
  allClasses?: boolean;

  /** Plan name. "{class}" and "{year}" are replaced, e.g. "{class} fees {year}". */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

  @IsEnum(BillingCycle)
  billingCycle: BillingCycle;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => FeeComponentDto)
  components: FeeComponentDto[];

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(28)
  dueDay?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  lateFeePenalty?: number;

  @IsOptional()
  @IsIn(['percent', 'fixed'])
  lateFeeType?: 'percent' | 'fixed';

  @IsOptional()
  @IsIn(['once', 'monthly', 'daily'])
  lateFeeRepeat?: 'once' | 'monthly' | 'daily';

  @IsOptional()
  @IsNumber()
  @Min(0)
  lateFeeMax?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(60)
  gracePeriodDays?: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ClassAmountOverrideDto)
  classOverrides?: ClassAmountOverrideDto[];

  /** What to do when a class already has an active plan for this year. */
  @IsOptional()
  @IsIn(['skip', 'replace'])
  ifExists?: IfExists;

  /**
   * Billing is automatic: saving a plan adds the current period's fee to every student
   * and new periods are added on their own. 'none' only exists for API callers that
   * want to save without billing; 'current'/'all' are kept for older clients.
   */
  @IsOptional()
  @IsIn(['auto', 'none', 'current', 'all'])
  generate?: GenerateMode;

  /** Also bill the periods of this academic year that have already passed. */
  @IsOptional()
  @IsBoolean()
  billPast?: boolean;
}

/**
 * Generate fees for many plans in one click.
 */
export class BulkGenerateFeesDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(300)
  @IsMongoId({ each: true })
  structureIds?: string[];

  /** Use every active plan of this academic year (when structureIds is empty). */
  @IsOptional()
  @IsMongoId()
  academicYear?: string;

  /** current = this month/quarter/half/year; all = every period of the year; period = periodNumber */
  @IsIn(['current', 'all', 'period'])
  mode: 'current' | 'all' | 'period';

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(12)
  periodNumber?: number;

  @IsOptional()
  @IsInt()
  @Min(2000)
  @Max(2100)
  year?: number;
}

/**
 * Start a new academic year from last year's plans.
 */
export class CopyFeeYearDto {
  @IsMongoId()
  fromAcademicYear: string;

  @IsMongoId()
  toAcademicYear: string;

  /** e.g. 5 = +5% on every amount */
  @IsOptional()
  @IsNumber()
  @Min(-50)
  @Max(200)
  increasePercent?: number;

  /** Round new amounts to the nearest 1 / 10 / 50 / 100 */
  @IsOptional()
  @IsIn([1, 10, 50, 100])
  roundTo?: number;

  @IsOptional()
  @IsIn(['skip', 'replace'])
  ifExists?: IfExists;
}
