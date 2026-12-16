import { HmisConnector } from '@prisma/client';
import { IsBoolean, IsEnum, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ID_MSG = 'Use letters, digits, ".", "_" or "-" (no spaces), up to 64 characters.';

export class CreateFacilityDto {
  /** PharmTrack facility id, e.g. FAC-2. Cannot be changed later. */
  @IsString() @Matches(ID, { message: `id: ${ID_MSG}` }) id: string;
  @IsString() @MinLength(1) @MaxLength(200) name: string;
  /** Kenya Master Facility List code. */
  @IsOptional() @IsString() @Matches(/^\d{4,10}$/, { message: 'mflCode: the MFL code is 4 to 10 digits.' }) mflCode?: string;
  @IsEnum(HmisConnector) hmisConnector: HmisConnector;
  /** The facility's code in the HMIS (e.g. CliniTrack's DEMO). Needed for a CliniTrack connector. */
  @IsOptional() @IsString() @Matches(ID, { message: `hmisFacilityCode: ${ID_MSG}` }) hmisFacilityCode?: string;
  @IsOptional() @IsBoolean() active?: boolean;
}

export class UpdateFacilityDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(200) name?: string;
  /** Empty string clears it. */
  @IsOptional() @IsString() @Matches(/^(\d{4,10})?$/, { message: 'mflCode: the MFL code is 4 to 10 digits.' }) mflCode?: string;
  @IsOptional() @IsEnum(HmisConnector) hmisConnector?: HmisConnector;
  /** Empty string clears it. */
  @IsOptional() @IsString() @Matches(/^([A-Za-z0-9][A-Za-z0-9._-]{0,63})?$/, { message: `hmisFacilityCode: ${ID_MSG}` }) hmisFacilityCode?: string;
  @IsOptional() @IsBoolean() active?: boolean;
}

export class CreatePharmacyDto {
  /** Store id, as on orders and in SupplyTrack, e.g. STORE-MP. Cannot be changed later. */
  @IsString() @Matches(ID, { message: `id: ${ID_MSG}` }) id: string;
  @IsString() @MinLength(1) @MaxLength(200) name: string;
  @IsOptional() @IsBoolean() isDefault?: boolean;
}

export class UpdatePharmacyDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(200) name?: string;
  @IsOptional() @IsBoolean() isDefault?: boolean;
  @IsOptional() @IsBoolean() active?: boolean;
}
