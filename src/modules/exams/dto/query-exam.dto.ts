import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsOptional,
  IsMongoId,
  IsNumber,
  IsEnum,
  Min,
  IsDateString,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ExamType } from './create-exam.dto';

export class QueryExamDto {
  @ApiPropertyOptional({
    description: 'Filter by exam type',
    enum: ExamType,
  })
  @IsOptional()
  @IsEnum(ExamType)
  examType?: ExamType;

  @ApiPropertyOptional({ description: 'Filter by academic year ID' })
  @IsOptional()
  @IsMongoId()
  academicYear?: string;

  @ApiPropertyOptional({ description: 'Same as academicYear (the phone app sends this name)' })
  @IsOptional()
  @IsMongoId()
  academicYearId?: string;

  @ApiPropertyOptional({
    description: 'By dates, as the website shows them: scheduled = starts later, ongoing = running today, completed = ended',
    enum: ['scheduled', 'ongoing', 'completed'],
  })
  @IsOptional()
  @IsIn(['scheduled', 'ongoing', 'completed'])
  status?: 'scheduled' | 'ongoing' | 'completed';

  @ApiPropertyOptional({ description: 'Filter by class ID' })
  @IsOptional()
  @IsMongoId()
  classId?: string;

  @ApiPropertyOptional({ description: 'Start date (YYYY-MM-DD)' })
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional({ description: 'End date (YYYY-MM-DD)' })
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional({
    description: 'Page number for pagination',
    default: 1,
  })
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Type(() => Number)
  page?: number;

  @ApiPropertyOptional({
    description: 'Items per page for pagination',
    default: 20,
  })
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Type(() => Number)
  limit?: number;
}
