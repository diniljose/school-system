import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsString, IsOptional, IsMongoId } from 'class-validator';

export class AssignClassDto {
  @ApiProperty()
  @IsNotEmpty()
  @IsMongoId()
  classId: string;

  @ApiProperty()
  @IsNotEmpty()
  @IsString()
  section: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  rollNumber?: string;

  @ApiProperty()
  @IsNotEmpty()
  @IsMongoId()
  academicYearId: string;
}
