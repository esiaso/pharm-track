import { ArrayUnique, IsArray, IsBoolean, IsEnum, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { Role } from '../common/roles';

export class CreateStaffDto {
  @IsString() @MinLength(1) @MaxLength(200) name: string;
  /** SynergyOne ID username. Give this, the employee number, or both. */
  @IsOptional() @IsString() @MaxLength(200) username?: string;
  /** PeopleTrack employee number (the employee_number claim). */
  @IsOptional() @IsString() @MaxLength(100) employeeNumber?: string;
  @IsArray() @ArrayUnique() @IsEnum(Role, { each: true }) roles: Role[];
  /** Facilities the person may work at; empty or left out = any. */
  @IsOptional() @IsArray() @ArrayUnique() @IsString({ each: true }) @Matches(/^\S+$/, { each: true }) facilityIds?: string[];
  @IsOptional() @IsBoolean() active?: boolean;
}

export class UpdateStaffDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(200) name?: string;
  /** Empty string clears it. */
  @IsOptional() @IsString() @MaxLength(200) username?: string;
  /** Empty string clears it. */
  @IsOptional() @IsString() @MaxLength(100) employeeNumber?: string;
  @IsOptional() @IsArray() @ArrayUnique() @IsEnum(Role, { each: true }) roles?: Role[];
  @IsOptional() @IsArray() @ArrayUnique() @IsString({ each: true }) @Matches(/^\S+$/, { each: true }) facilityIds?: string[];
  @IsOptional() @IsBoolean() active?: boolean;
  /** Forget the SynergyOne ID account matched at the first sign-in, so the next sign-in matches again. */
  @IsOptional() @IsBoolean() unlink?: boolean;
}
