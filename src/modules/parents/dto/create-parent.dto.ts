import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsString,
  IsNotEmpty,
  IsEmail,
  IsOptional,
  IsBoolean,
  ValidateNested,
  MinLength,
  MaxLength,
  Matches,
  IsIn,
  IsArray,
  ArrayMaxSize,
  IsMongoId,
} from 'class-validator';
import { Type } from 'class-transformer';
import { NewFamilyLoginDto } from '../../app-access/app-access.dto';

class AddressDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  street?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  city?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  state?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  country?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  zipCode?: string;
}

export class CreateParentDto {
  @ApiPropertyOptional({ type: NewFamilyLoginDto, description: 'Give app access straight away (email defaults to their contact email)' })
  @IsOptional()
  @ValidateNested()
  @Type(() => NewFamilyLoginDto)
  login?: NewFamilyLoginDto;

  @ApiProperty()
  @IsNotEmpty()
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  firstName: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  lastName?: string;

  @ApiProperty({ enum: ['father', 'mother', 'guardian', 'other'] })
  @IsNotEmpty()
  @IsIn(['father', 'mother', 'guardian', 'other'])
  relationship: string;

  @ApiPropertyOptional({ description: 'Optional: many parents have no email' })
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiProperty()
  @IsNotEmpty()
  @IsString()
  @MaxLength(25)
  @Matches(/^\+?[\d\s\-().]*$/, { message: 'Phone can only have digits, spaces, + - ( )' })
  @Matches(/^(\D*\d){6,15}\D*$/, { message: 'Phone needs 6 to 15 digits' })
  phone: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  alternatePhone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  occupation?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  workplace?: string;

  @ApiPropertyOptional({ type: AddressDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => AddressDto)
  address?: AddressDto;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isPrimary?: boolean;

  @ApiPropertyOptional({ type: [String], description: 'Students to link this parent to straight away' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsMongoId({ each: true })
  studentIds?: string[];
}
