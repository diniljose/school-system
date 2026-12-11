import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsArray,
  IsMongoId,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';

export class StudentTransportAssignmentDto {
  @ApiProperty()
  @IsMongoId()
  studentId: string;

  @ApiPropertyOptional({ minimum: 0, description: 'Distance from school in kilometers' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  distanceKm?: number;

  @ApiPropertyOptional({ description: 'Pickup stop name on this route' })
  @IsOptional()
  @IsString()
  stop?: string;
}

export class AssignStudentsDto {
  @ApiPropertyOptional({
    description: 'Student transport details. Distance is needed for distance-based bus fees.',
    type: [StudentTransportAssignmentDto],
  })
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @ValidateNested({ each: true })
  @Type(() => StudentTransportAssignmentDto)
  students?: StudentTransportAssignmentDto[];

  @ApiPropertyOptional({
    description: 'Legacy form of assignment; new clients should provide students with their distance.',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @IsMongoId({ each: true })
  studentIds?: string[];
}
