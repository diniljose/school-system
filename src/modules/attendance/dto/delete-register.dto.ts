import { IsDateString, IsMongoId, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

/** removing a register that was saved by mistake (wrong class, wrong day, school was closed) */
export class DeleteRegisterDto {
  @IsMongoId({ message: 'Pick the class again from the list.' })
  classId: string;

  @IsOptional()
  @IsString()
  section?: string;

  @IsDateString({}, { message: 'Date must look like 2027-01-31.' })
  date: string;

  @IsString()
  @MinLength(3, { message: 'Give a short reason (at least 3 characters).' })
  @MaxLength(200)
  reason: string;
}
