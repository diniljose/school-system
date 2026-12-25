import { IsString, IsNotEmpty, IsMongoId, IsEnum, IsNumber, IsArray, IsBoolean, IsOptional, ValidateNested, Min, ArrayMinSize, IsIn } from 'class-validator';
import { Type } from 'class-transformer';
import {
  BillingCycle,
  FeeComponentApplicability,
  FeeComponentPricingType,
  SplitOption,
} from '../../../database/schemas/fee-structure.schema';

export class FeeDistanceTierDto {
  @IsOptional()
  @IsNumber()
  @Min(0.01)
  maxDistanceKm: number | null;

  @IsNumber()
  @Min(0)
  amount: number;
}

export class FeeComponentDto {
  @IsString()
  @IsNotEmpty()
  name: string;

  @IsNumber()
  @IsOptional()
  @Min(0)
  amount?: number;

  @IsBoolean()
  @IsOptional()
  isOptional?: boolean = false;

  @IsString()
  @IsOptional()
  description?: string;

  @IsEnum(FeeComponentPricingType)
  @IsOptional()
  pricingType?: FeeComponentPricingType = FeeComponentPricingType.FIXED;

  @IsEnum(FeeComponentApplicability)
  @IsOptional()
  appliesTo?: FeeComponentApplicability = FeeComponentApplicability.ALL_STUDENTS;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => FeeDistanceTierDto)
  @IsOptional()
  distanceTiers?: FeeDistanceTierDto[];
}

export class CreateFeeStructureDto {
  @IsMongoId()
  academicYear: string;

  @IsMongoId()
  class: string;

  @IsString()
  @IsOptional()
  section?: string;

  @IsString()
  @IsNotEmpty()
  name: string;

  @IsEnum(BillingCycle)
  billingCycle: BillingCycle;

  @IsEnum(SplitOption)
  @IsOptional()
  splitOption?: SplitOption = SplitOption.NO_SPLIT;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => FeeComponentDto)
  components: FeeComponentDto[];

  @IsArray()
  @IsOptional()
  dueDays?: number[] = [10];  // Default: 10th of month

  @IsNumber()
  @IsOptional()
  @Min(0)
  lateFeePenalty?: number = 0;

  @IsOptional()
  @IsIn(['percent', 'fixed'])
  lateFeeType?: 'percent' | 'fixed';

  @IsOptional()
  @IsIn(['once', 'monthly', 'daily'])
  lateFeeRepeat?: 'once' | 'monthly' | 'daily';

  @IsNumber()
  @IsOptional()
  @Min(0)
  lateFeeMax?: number;

  @IsNumber()
  @IsOptional()
  @Min(0)
  gracePeriodDays?: number = 5;

  @IsString()
  @IsOptional()
  description?: string;
}

export class UpdateFeeStructureDto {
  @IsString()
  @IsOptional()
  name?: string;

  @IsEnum(BillingCycle)
  @IsOptional()
  billingCycle?: BillingCycle;

  @IsEnum(SplitOption)
  @IsOptional()
  splitOption?: SplitOption;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => FeeComponentDto)
  @IsOptional()
  components?: FeeComponentDto[];

  @IsArray()
  @IsOptional()
  dueDays?: number[];

  @IsNumber()
  @IsOptional()
  @Min(0)
  lateFeePenalty?: number;

  @IsOptional()
  @IsIn(['percent', 'fixed'])
  lateFeeType?: 'percent' | 'fixed';

  @IsOptional()
  @IsIn(['once', 'monthly', 'daily'])
  lateFeeRepeat?: 'once' | 'monthly' | 'daily';

  @IsNumber()
  @IsOptional()
  @Min(0)
  lateFeeMax?: number;

  @IsNumber()
  @IsOptional()
  @Min(0)
  gracePeriodDays?: number;

  @IsBoolean()
  @IsOptional()
  isActive?: boolean;

  @IsString()
  @IsOptional()
  description?: string;
}
