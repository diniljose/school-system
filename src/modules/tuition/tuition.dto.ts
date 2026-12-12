import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsDateString, IsEmail, IsIn, IsInt, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength,
} from 'class-validator';

const MODES = ['online', 'in_person', 'both'];

export class TuitionRegisterDto {
  @IsIn(['tutor', 'learner']) role: 'tutor' | 'learner';
  @IsString() @MinLength(2) @MaxLength(80) name: string;
  @IsEmail() @MaxLength(120) email: string;
  @IsString() @MinLength(8) @MaxLength(100)
  @Matches(/^(?=.*[A-Za-z])(?=.*\d).+$/, { message: 'Password needs at least one letter and one number' })
  password: string;
  @IsOptional() @IsString() @MaxLength(30) phone?: string;
  @IsOptional() @IsString() @MaxLength(60) city?: string;
  // learner
  @IsOptional() @IsIn(['student', 'parent']) learnerType?: 'student' | 'parent';
  @IsOptional() @IsString() @MaxLength(80) childName?: string;
  @IsOptional() @IsString() @MaxLength(40) grade?: string;
  // tutor
  @IsOptional() @IsString() @MaxLength(120) headline?: string;
  @IsOptional() @IsString() @MaxLength(3000) bio?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) @ArrayMaxSize(15) subjects?: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) @ArrayMaxSize(15) levels?: string[];
  @IsOptional() @IsIn(MODES) mode?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) @ArrayMaxSize(10) languages?: string[];
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(70) experienceYears?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(100000) hourlyRate?: number;
}

export class TuitionLoginDto {
  @IsEmail() email: string;
  @IsString() @MinLength(1) @MaxLength(100) password: string;
}

export class TuitionProfileDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(80) name?: string;
  @IsOptional() @IsString() @MaxLength(30) phone?: string;
  @IsOptional() @IsString() @MaxLength(60) city?: string;
  @IsOptional() @IsIn(['student', 'parent']) learnerType?: 'student' | 'parent';
  @IsOptional() @IsString() @MaxLength(80) childName?: string;
  @IsOptional() @IsString() @MaxLength(40) grade?: string;
  @IsOptional() @IsString() @MaxLength(120) headline?: string;
  @IsOptional() @IsString() @MaxLength(3000) bio?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) @ArrayMaxSize(15) subjects?: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) @ArrayMaxSize(15) levels?: string[];
  @IsOptional() @IsIn(MODES) mode?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) @ArrayMaxSize(10) languages?: string[];
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(70) experienceYears?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(100000) hourlyRate?: number;
}

export class TuitionCourseDto {
  @IsOptional() @IsString() @MinLength(4) @MaxLength(120) title?: string;
  @IsOptional() @IsString() @MinLength(2) @MaxLength(60) subject?: string;
  @IsOptional() @IsString() @MaxLength(60) level?: string;
  @IsOptional() @IsString() @MaxLength(5000) description?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) @ArrayMaxSize(12) outcomes?: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) @ArrayMaxSize(12) tags?: string[];
  @IsOptional() @IsIn(MODES) mode?: string;
  @IsOptional() @IsString() @MaxLength(60) city?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(1000000) price?: number;
  @IsOptional() @IsIn(['month', 'course', 'hour', 'session']) priceUnit?: string;
  @IsOptional() @IsString() @MaxLength(200) schedule?: string;
  @IsOptional() @IsDateString() startDate?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(260) durationWeeks?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(10000) seats?: number;
  @IsOptional() @IsIn(['draft', 'published']) status?: 'draft' | 'published';
}

export class TuitionEnrollDto {
  @IsOptional() @IsString() @MaxLength(1000) message?: string;
  @IsOptional() @IsString() @MaxLength(80) childName?: string;
}

export class TuitionReviewDto {
  @Type(() => Number) @IsInt() @Min(1) @Max(5) rating: number;
  @IsOptional() @IsString() @MaxLength(2000) comment?: string;
}

export class TuitionReplyDto {
  @IsString() @MaxLength(1000) reply: string;
}

export class TuitionSearchDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) q?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60) subject?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60) level?: string;
  @ApiPropertyOptional() @IsOptional() @IsIn(MODES) mode?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60) city?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsNumber() @Min(0) maxPrice?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(5) minRating?: number;
  @ApiPropertyOptional() @IsOptional() @IsIn(['best', 'rating', 'newest', 'price_asc', 'price_desc', 'popular']) sort?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) limit?: number;
}
