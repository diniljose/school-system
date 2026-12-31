import { applyDecorators } from '@nestjs/common';
import { IsOptional, IsString, Matches, MaxLength, ValidateIf } from 'class-validator';

/** An optional phone number: empty is fine; otherwise 6 to 15 digits, with only + - ( ) and spaces around them. */
export function IsOptionalPhone() {
  return applyDecorators(
    IsOptional(),
    ValidateIf((_o, v) => v !== '' && v !== null && v !== undefined),
    IsString(),
    MaxLength(25),
    Matches(/^\+?[\d\s\-().]*$/, { message: 'Phone can only have digits, spaces and + - ( ).' }),
    Matches(/^(\D*\d){6,15}\D*$/, { message: 'Phone needs 6 to 15 digits.' }),
  );
}
