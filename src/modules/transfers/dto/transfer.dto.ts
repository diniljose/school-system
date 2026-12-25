import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsMongoId,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

const trim = ({ value }: { value: any }) => (typeof value === 'string' ? value.trim() : value);
// an empty box means "clear it" (null), which @IsOptional lets through
const blankToUndefined = ({ value }: { value: any }) => (typeof value === 'string' ? value.trim() || null : value);

export const CONDUCT = ['Excellent', 'Very good', 'Good', 'Satisfactory', 'Needs improvement'] as const;
export const TRANSFER_STATUS = ['pending', 'completed', 'cancelled'] as const;

/** Start a transfer: a student is leaving for another school. */
export class CreateTransferDto {
  @ApiProperty({ description: 'Student who is leaving' })
  @IsMongoId({ message: 'Choose a student' })
  studentId: string;

  @ApiProperty({ example: 'Al Noor International School' })
  @Transform(trim)
  @IsString()
  @Length(2, 150, { message: 'New school name must be 2 to 150 characters' })
  toSchool: string;

  @ApiPropertyOptional()
  @Transform(blankToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(250, { message: 'New school address can be at most 250 characters' })
  toSchoolAddress?: string;

  @ApiProperty({ example: 'Family moving to Jeddah' })
  @Transform(trim)
  @IsString()
  @Length(3, 300, { message: 'Reason must be 3 to 300 characters' })
  reason: string;

  @ApiProperty({ description: 'Last day at this school (YYYY-MM-DD)' })
  @IsDateString({}, { message: 'Leaving date must be a valid date' })
  transferDate: string;

  @ApiPropertyOptional({ description: 'Last day the student attended class' })
  @Transform(blankToUndefined)
  @IsOptional()
  @IsDateString({}, { message: 'Last attendance date must be a valid date' })
  lastAttendanceDate?: string;

  @ApiPropertyOptional({ enum: CONDUCT })
  @Transform(blankToUndefined)
  @IsOptional()
  @IsIn(CONDUCT as unknown as string[], { message: `Conduct must be one of: ${CONDUCT.join(', ')}` })
  conduct?: string;

  @ApiPropertyOptional()
  @Transform(blankToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(500, { message: 'Remarks can be at most 500 characters' })
  remarks?: string;
}

/** Finish a transfer: the student leaves and the certificate number is issued. */
export class CompleteTransferDto {
  @ApiPropertyOptional()
  @Transform(blankToUndefined)
  @IsOptional()
  @IsDateString({}, { message: 'Last attendance date must be a valid date' })
  lastAttendanceDate?: string;

  @ApiPropertyOptional({ enum: CONDUCT })
  @Transform(blankToUndefined)
  @IsOptional()
  @IsIn(CONDUCT as unknown as string[], { message: `Conduct must be one of: ${CONDUCT.join(', ')}` })
  conduct?: string;

  @ApiPropertyOptional()
  @Transform(blankToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(500, { message: 'Remarks can be at most 500 characters' })
  remarks?: string;

  @ApiPropertyOptional({ description: 'Remove unpaid bills that fall due after the leaving date', default: true })
  @IsOptional()
  @IsBoolean()
  removeLaterBills?: boolean;
}

export class CancelTransferDto {
  @ApiProperty({ example: 'Family decided to stay' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Give a reason for cancelling' })
  @Length(3, 200, { message: 'Reason must be 3 to 200 characters' })
  reason: string;
}

export class QueryTransfersDto {
  @IsOptional()
  @IsIn(TRANSFER_STATUS as unknown as string[])
  status?: string;

  @Transform(blankToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @IsMongoId()
  studentId?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}
