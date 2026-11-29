import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, Matches, MaxLength, MinLength } from 'class-validator';

export class QuickCreateAcademicYearDto {
  @ApiProperty({ description: 'Academic year label, for example 2024-25' })
  @IsNotEmpty()
  @IsString()
  @MinLength(6)
  @MaxLength(15)
  @Matches(/^\d{4}\s*[-/]\s*(\d{2}|\d{4})$/, {
    message: 'Enter the year as YYYY-YY or YYYY-YYYY',
  })
  name: string;
}
