import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsMongoId, IsOptional, IsString, ValidateNested } from 'class-validator';

export const AUDIENCE_GROUPS = ['students', 'parents', 'teachers', 'staff'] as const;
export const CLASS_GROUPS = ['students', 'parents', 'teachers'] as const;
export const SMART_LISTS = ['fee_late', 'fee_due'] as const;
export type AudienceGroup = typeof AUDIENCE_GROUPS[number];

export class AudienceClassDto {
  @IsMongoId() classId: string;
  /** Empty = every section of the class. */
  @IsOptional() @IsArray() @IsString({ each: true }) @ArrayMaxSize(30) sections?: string[];
}

export class AudiencePeopleDto {
  @IsOptional() @IsArray() @IsMongoId({ each: true }) @ArrayMaxSize(2000) students?: string[];
  @IsOptional() @IsArray() @IsMongoId({ each: true }) @ArrayMaxSize(2000) parents?: string[];
  @IsOptional() @IsArray() @IsMongoId({ each: true }) @ArrayMaxSize(2000) teachers?: string[];
  /** Office staff: these are login (User) ids. */
  @IsOptional() @IsArray() @IsMongoId({ each: true }) @ArrayMaxSize(2000) staff?: string[];
  /** Any logins (User ids), e.g. "everyone who hasn't read it yet". */
  @IsOptional() @IsArray() @IsMongoId({ each: true }) @ArrayMaxSize(20000) users?: string[];
}

/**
 * Who a notification is for. Any mix is allowed; everyone it matches gets it once.
 *  - everyone: the whole school
 *  - groups: whole-school groups (all parents, all teachers …)
 *  - classes + classGroups: e.g. parents and students of Class 5 A
 *  - people: hand-picked students / parents / teachers / staff
 *  - smart: e.g. students whose fees are late (+ smartGroups: who in their family gets it)
 */
export class AudienceDto {
  @ApiPropertyOptional() @IsOptional() @IsBoolean() everyone?: boolean;

  @ApiPropertyOptional({ enum: AUDIENCE_GROUPS, isArray: true })
  @IsOptional() @IsArray() @IsIn(AUDIENCE_GROUPS as any, { each: true }) groups?: AudienceGroup[];

  @ApiPropertyOptional({ type: [AudienceClassDto] })
  @IsOptional() @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => AudienceClassDto) classes?: AudienceClassDto[];

  @ApiPropertyOptional({ enum: CLASS_GROUPS, isArray: true, description: 'Who in the chosen classes (default: students and parents)' })
  @IsOptional() @IsArray() @IsIn(CLASS_GROUPS as any, { each: true }) classGroups?: ('students' | 'parents' | 'teachers')[];

  @ApiPropertyOptional({ type: AudiencePeopleDto })
  @IsOptional() @ValidateNested() @Type(() => AudiencePeopleDto) people?: AudiencePeopleDto;

  @ApiPropertyOptional({ description: 'Also send to the parents of hand-picked students', default: false })
  @IsOptional() @IsBoolean() includeParents?: boolean;

  @ApiPropertyOptional({ enum: SMART_LISTS })
  @IsOptional() @IsIn(SMART_LISTS as any) smart?: typeof SMART_LISTS[number];

  @ApiPropertyOptional({ enum: ['students', 'parents'], isArray: true, description: 'Who gets a smart-list message (default: parents)' })
  @IsOptional() @IsArray() @IsIn(['students', 'parents'], { each: true }) smartGroups?: ('students' | 'parents')[];
}

export class PreviewAudienceDto {
  @ValidateNested() @Type(() => AudienceDto) audience: AudienceDto;
}
