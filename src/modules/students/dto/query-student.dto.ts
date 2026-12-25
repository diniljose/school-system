import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, IsEnum, IsNumber, Min, Max, IsIn, MaxLength } from 'class-validator';
import { Type } from 'class-transformer';
import { StudentStatus } from '../../../common/enums/student-status.enum';

export class QueryStudentDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  classId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  section?: string;

  @ApiPropertyOptional({ enum: StudentStatus })
  @IsOptional()
  @IsEnum(StudentStatus)
  status?: StudentStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  academicYearId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  search?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(500)
  limit?: number;

  @ApiPropertyOptional({ enum: ['male', 'female', 'other'] })
  @IsOptional()
  @IsIn(['male', 'female', 'other'])
  gender?: string;

  @ApiPropertyOptional({ description: 'yes = uses school transport, no = does not' })
  @IsOptional()
  @IsIn(['yes', 'no'])
  transport?: string;

  @ApiPropertyOptional({ description: 'yes = only students without a class' })
  @IsOptional()
  @IsIn(['yes'])
  noClass?: string;

  @ApiPropertyOptional({ description: 'With noClass: new = never placed, earlier = not moved up from an earlier year, later = placed only for a later year' })
  @IsOptional()
  @IsIn(['new', 'earlier', 'later'])
  notPlacedKind?: string;

  @ApiPropertyOptional({ enum: ['name', 'firstName', 'lastName', 'admissionNumber', 'rollNumber', 'class', 'createdAt'] })
  @IsOptional()
  @IsIn(['name', 'firstName', 'lastName', 'admissionNumber', 'rollNumber', 'class', 'createdAt', 'currentClass', 'status'])
  sortBy?: string;

  @ApiPropertyOptional({ enum: ['asc', 'desc'] })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder?: string;
}
