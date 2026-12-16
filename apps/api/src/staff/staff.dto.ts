import { ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsEnum, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { Role } from '../common/roles';

export class CreateStaffDto {
  @IsString() @MinLength(1) @MaxLength(200) name: string;
  /** Sign-in name: the SynergyOne ID username, or the PharmTrack username for a password sign-in. Give this, the employee number, or both. */
  @IsOptional() @IsString() @MaxLength(200) username?: string;
  /** PeopleTrack employee number (the employee_number claim). */
  @IsOptional() @IsString() @MaxLength(100) employeeNumber?: string;
  @IsArray() @ArrayUnique() @IsEnum(Role, { each: true }) roles: Role[];
  /** Facilities the person may work at; empty or left out = any. A password sign-in has exactly one. */
  @IsOptional() @IsArray() @ArrayUnique() @ArrayMaxSize(50) @IsString({ each: true }) @Matches(/^\S+$/, { each: true }) facilityIds?: string[];
  /** The pharmacy (store) the person works in. */
  @IsOptional() @IsString() @MaxLength(64) storeId?: string;
  /** Sets a PharmTrack password (AUTH_MODE=local): 10+ characters with a letter and a digit. */
  @IsOptional() @IsString() @MaxLength(200) password?: string;
  @IsOptional() @IsBoolean() active?: boolean;
}

export class UpdateStaffDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(200) name?: string;
  /** Empty string clears it. */
  @IsOptional() @IsString() @MaxLength(200) username?: string;
  /** Empty string clears it. */
  @IsOptional() @IsString() @MaxLength(100) employeeNumber?: string;
  @IsOptional() @IsArray() @ArrayUnique() @IsEnum(Role, { each: true }) roles?: Role[];
  @IsOptional() @IsArray() @ArrayUnique() @ArrayMaxSize(50) @IsString({ each: true }) @Matches(/^\S+$/, { each: true }) facilityIds?: string[];
  /** Empty string clears it. */
  @IsOptional() @IsString() @MaxLength(64) storeId?: string;
  /** Sets a new PharmTrack password; the person's other sign-ins end. */
  @IsOptional() @IsString() @MaxLength(200) password?: string;
  @IsOptional() @IsBoolean() active?: boolean;
  /** Forget the SynergyOne ID account matched at the first sign-in, so the next sign-in matches again. */
  @IsOptional() @IsBoolean() unlink?: boolean;
}

export class LoginDto {
  @IsString() @MinLength(1) @MaxLength(200) username: string;
  @IsString() @MinLength(1) @MaxLength(200) password: string;
}

export class ChangePasswordDto {
  @IsString() @MinLength(1) @MaxLength(200) currentPassword: string;
  @IsString() @MinLength(1) @MaxLength(200) newPassword: string;
}
