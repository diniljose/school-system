import {
  ApiPropertyOptional,
  OmitType,
  PartialType,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsMongoId,
  IsOptional,
  ValidateNested,
} from 'class-validator';
import { CreateExamDto } from './create-exam.dto';
import { ExamScheduleDto } from './exam-schedule.dto';

class UpdateExamScheduleDto extends ExamScheduleDto {
  @ApiPropertyOptional({ description: 'Existing schedule item ID' })
  @IsOptional()
  @IsMongoId()
  _id?: string;
}

export class UpdateExamDto extends PartialType(
  OmitType(CreateExamDto, ['schedule'] as const),
) {
  @ApiPropertyOptional({ type: [UpdateExamScheduleDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => UpdateExamScheduleDto)
  schedule?: UpdateExamScheduleDto[];
}
