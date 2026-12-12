import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsDateString, IsEnum, IsMongoId, IsNumber, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { PaymentMethod } from './record-payment.dto';

/** Take one payment from a student; it pays their oldest unpaid bills first. */
export class CollectPaymentDto {
  @ApiProperty() @IsMongoId()
  studentId: string;

  @ApiProperty() @Type(() => Number) @IsNumber() @Min(0.01)
  amount: number;

  @ApiProperty({ enum: PaymentMethod }) @IsEnum(PaymentMethod)
  method: PaymentMethod;

  @ApiPropertyOptional({ type: [String], description: 'Only these bills (default: all unpaid, oldest first)' })
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsMongoId({ each: true })
  feeIds?: string[];

  @IsOptional() @IsString() @MaxLength(100)
  transactionId?: string;

  @IsOptional() @IsString() @MaxLength(300)
  remarks?: string;

  @IsOptional() @IsDateString()
  date?: string;
}

export class StudentsWithDuesQueryDto {
  @IsOptional() @IsMongoId() classId?: string;
  @IsOptional() @IsMongoId() academicYear?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(1) limit?: number;
}
