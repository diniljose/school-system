import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsNotEmpty,
  IsString,
  IsDateString,
  IsArray,
  ValidateNested,
  IsEnum,
  IsOptional,
  IsMongoId,
  IsInt,
  MaxLength,
  Min,
  IsBoolean,
} from 'class-validator';
import { Type } from 'class-transformer';
import { AttendanceStatus } from '../../../common/enums/student-status.enum';

class StudentAttendanceRecordDto {
  @ApiPropertyOptional({ description: 'Student ID (alias: studentId)' })
  @IsOptional()
  @IsMongoId()
  student?: string;

  @ApiPropertyOptional({ description: 'Student ID (alias for student)' })
  @IsOptional()
  @IsMongoId()
  studentId?: string;

  @ApiPropertyOptional({ description: 'Student name (for display, ignored by backend)' })
  @IsOptional()
  @IsString()
  studentName?: string;

  @ApiProperty({ description: 'Attendance status', enum: AttendanceStatus })
  @IsNotEmpty()
  @IsEnum(AttendanceStatus)
  status: AttendanceStatus;

  @ApiPropertyOptional({ description: 'In time (HH:mm format)' })
  @IsOptional()
  @IsString()
  inTime?: string;

  @ApiPropertyOptional({ description: 'Out time (HH:mm format)' })
  @IsOptional()
  @IsString()
  outTime?: string;

  @ApiPropertyOptional({ description: 'Remarks for attendance' })
  @IsOptional()
  @IsString()
  remarks?: string;

  @ApiPropertyOptional({ description: 'Note (alias for remarks)' })
  @IsOptional()
  @IsString()
  note?: string;
}

export class MarkAttendanceDto {
  @ApiProperty({ description: 'Class ID' })
  @IsNotEmpty()
  @IsMongoId()
  classId: string;

  @ApiPropertyOptional({ description: 'Section name (e.g., A, B, C)' })
  @IsOptional()
  @IsString()
  section?: string;

  @ApiProperty({ description: 'Attendance date (YYYY-MM-DD)' })
  @IsNotEmpty()
  @IsDateString()
  date: string;

  @ApiPropertyOptional({
    description:
      'When set, apply this status to every active student in the selected class and section, then apply records as overrides',
    enum: AttendanceStatus,
  })
  @IsOptional()
  @IsEnum(AttendanceStatus)
  defaultStatus?: AttendanceStatus;

  @ApiPropertyOptional({
    description: 'Roster size the client loaded; prevents saving against a stale class list',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedStudentCount?: number;

  @ApiPropertyOptional({
    description: 'Student-specific attendance overrides or full records',
    type: [StudentAttendanceRecordDto],
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => StudentAttendanceRecordDto)
  records?: StudentAttendanceRecordDto[];

  @ApiPropertyOptional({ description: 'Subject ID for subject-wise attendance' })
  @IsOptional()
  @IsString()
  subjectId?: string;

  @ApiPropertyOptional({ description: 'Period number for period-wise attendance' })
  @IsOptional()
  @IsString()
  period?: string;

  @ApiPropertyOptional({ description: 'Why the register was changed after it was taken (shown to families when they are told)' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  changeReason?: string;

  @ApiPropertyOptional({ description: 'The teacher confirms the school was open on a weekly off day or holiday' })
  @IsOptional()
  @IsBoolean()
  schoolWasOpen?: boolean;
}
