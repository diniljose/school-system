import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, IsNotEmpty, IsNumber, IsOptional, IsMongoId, Min, Max, IsDate } from 'class-validator';

export class GenerateFeesDto {
  @ApiProperty()
  @IsNotEmpty()
  @IsMongoId()
  classId: string;

  @ApiProperty({ minimum: 1, maximum: 12 })
  @IsNotEmpty()
  @IsNumber()
  @Min(1)
  @Max(12)
  month: number;

  @ApiProperty()
  @IsNotEmpty()
  @IsNumber()
  @Min(2000)
  year: number;

  @ApiProperty()
  @IsNotEmpty()
  @Type(() => Date)
  @IsDate()
  dueDate: Date;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  remarks?: string;
}
