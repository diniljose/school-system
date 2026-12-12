import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsIn, IsMongoId, IsNotEmpty, IsNumber, IsOptional,
  IsString, MaxLength, Min,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';

export class CreateFeeAdjustmentDto {
  @ApiPropertyOptional({ type: [String], description: 'Students to apply to' })
  @IsOptional() @IsArray() @ArrayMaxSize(5000) @IsMongoId({ each: true })
  studentIds?: string[];

  @ApiPropertyOptional({ description: 'Apply to every enrolled student of this class' })
  @IsOptional() @IsMongoId()
  classId?: string;

  @IsOptional() @IsString() @MaxLength(20)
  section?: string;

  @IsOptional() @IsBoolean()
  allStudentsInClass?: boolean;

  @ApiProperty() @IsMongoId()
  academicYear: string;

  @ApiProperty({ enum: ['waiver', 'discount', 'extra'] })
  @IsIn(['waiver', 'discount', 'extra'])
  kind: 'waiver' | 'discount' | 'extra';

  @IsOptional() @IsIn(['percent', 'amount'])
  valueType?: 'percent' | 'amount';

  @IsOptional() @Type(() => Number) @IsNumber() @Min(0)
  value?: number;

  @ApiPropertyOptional({ type: [String], description: 'Fee heads, e.g. ["Tuition"]; empty = all fees' })
  @IsOptional() @IsArray() @ArrayMaxSize(40) @IsString({ each: true })
  feeHeads?: string[];

  @ApiProperty({ example: 'Sibling discount' })
  @IsString() @IsNotEmpty() @MaxLength(80)
  label: string;

  @IsOptional() @IsIn(['every', 'once'])
  repeat?: 'every' | 'once';

  @IsOptional() @IsDateString()
  startDate?: string;

  @IsOptional() @Transform(({ value }) => (value === '' ? null : value)) @IsDateString()
  endDate?: string | null;

  @IsOptional() @IsString() @MaxLength(300)
  note?: string;

  @ApiPropertyOptional({ description: 'Also update unpaid bills of this year (default true)' })
  @IsOptional() @IsBoolean()
  applyToUnpaid?: boolean;
}

export class UpdateFeeAdjustmentDto extends PartialType(CreateFeeAdjustmentDto) {
  @IsOptional() @IsBoolean()
  isActive?: boolean;
}

export class QueryFeeAdjustmentDto {
  @IsOptional() @IsMongoId() academicYear?: string;
  @IsOptional() @IsMongoId() student?: string;
  @IsOptional() @IsMongoId() classId?: string;
  @IsOptional() @IsIn(['waiver', 'discount', 'extra']) kind?: string;
  @IsOptional() @IsIn(['active', 'stopped', 'all']) status?: 'active' | 'stopped' | 'all';
  @IsOptional() @IsString() @MaxLength(100) search?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(1) limit?: number;
}

/** One-off change on a single bill */
export class BillChangeDto {
  @ApiProperty() @Type(() => Number) @IsNumber() @Min(0)
  amount: number;

  @ApiPropertyOptional({ enum: ['amount', 'percent'] })
  @IsOptional() @IsIn(['amount', 'percent'])
  valueType?: 'amount' | 'percent';

  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(120)
  reason: string;
}
