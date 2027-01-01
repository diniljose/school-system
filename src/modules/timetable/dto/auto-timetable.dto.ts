import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsMongoId, IsObject, IsOptional, IsString, Max, Min, ValidateNested } from 'class-validator';
import { TimeSlotDto } from './create-timetable.dto';

const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

/** fill a week for one or more sections of a class from its subjects and their assigned teachers */
export class AutoTimetableDto {
  @IsMongoId({ message: 'Pick the class again from the list.' })
  classId: string;

  @IsMongoId({ message: 'Pick the academic year again from the list.' })
  academicYearId: string;

  /** sections to fill; empty means every section of the class (or the whole class when it has none) */
  @IsOptional() @IsArray() @ArrayMaxSize(30) @IsString({ each: true })
  sections?: string[];

  @IsArray() @ArrayMinSize(1, { message: 'Pick at least one school day.' }) @ArrayMaxSize(7)
  @IsIn(DAYS, { each: true, message: 'One of the days is not valid.' })
  workingDays: string[];

  /** the rows of the school day (periods and breaks) */
  @IsArray() @ArrayMinSize(1, { message: 'The school day needs at least one period.' }) @ArrayMaxSize(20)
  @ValidateNested({ each: true }) @Type(() => TimeSlotDto)
  timeSlots: TimeSlotDto[];

  /** periods a week for each subject id; subjects left out share the free periods evenly */
  @IsOptional() @IsObject()
  periodsPerSubject?: Record<string, number>;

  /** keep periods already placed and fill only the empty ones */
  @IsOptional() @IsBoolean()
  keepExisting?: boolean;

  /** false = only show the suggestion */
  @IsOptional() @IsBoolean()
  save?: boolean;

  /** the class teacher takes the first period on this many days (0 = no rule) */
  @IsOptional() @IsInt() @Min(0) @Max(7)
  classTeacherFirstDays?: number;

  /** at most this many periods of one subject on one day (default 2) */
  @IsOptional() @IsInt() @Min(1) @Max(8)
  maxPerDay?: number;
}
