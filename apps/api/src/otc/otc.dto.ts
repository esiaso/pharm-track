import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsNumber, IsOptional, IsPositive, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';

export class CustomerQuery {
  @IsString() @MaxLength(60) facilityId: string;
  /** A whole file number or phone number. */
  @IsString() @MinLength(4) @MaxLength(40) q: string;
}

export class NewCustomerDto {
  @IsString() @MinLength(1) @MaxLength(100) firstName: string;
  @IsString() @MinLength(1) @MaxLength(100) lastName: string;
  @IsIn(['MALE', 'FEMALE', 'INTERSEX', 'UNKNOWN']) sex: string;
  @IsOptional() @IsDateString({ strict: true }) dateOfBirth?: string;
  @IsOptional() @IsInt() @Min(0) @Max(120) ageYears?: number;
  @IsOptional() @IsString() @MaxLength(20) phone?: string;
  /** The possible duplicates CliniTrack listed were looked at, and this is someone else. */
  @IsOptional() @IsBoolean() confirmNotDuplicate?: boolean;
}

export class SaleItemDto {
  @IsString() @MaxLength(50) hptCode: string;
  /** In units of issue. */
  @IsInt() @Min(1) @Max(1000) quantity: number;
  @IsNumber() @IsPositive() dose: number;
  @IsString() @MinLength(1) @MaxLength(20) doseUnit: string;
  /** OD, BD, TDS, QDS, Q8H, PRN… */
  @IsString() @MinLength(1) @MaxLength(30) frequency: string;
  @IsInt() @Min(1) @Max(90) durationDays: number;
  @IsOptional() @IsString() @MaxLength(300) instructions?: string;
}

export class SellDto {
  /** Made by the caller and kept until the sale succeeds: sending it again never sells twice. */
  @IsUUID() saleId: string;
  @IsString() @MaxLength(60) facilityId: string;
  @IsString() @MaxLength(60) storeId: string;
  /** A customer CliniTrack has on file, or the details of a new one. */
  @IsOptional() @IsUUID() patientId?: string;
  @IsOptional() @ValidateNested() @Type(() => NewCustomerDto) newCustomer?: NewCustomerDto;
  @IsOptional() @IsBoolean() pregnant?: boolean;
  @IsOptional() @IsBoolean() lactating?: boolean;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => SaleItemDto) items: SaleItemDto[];
}

export class SalesQuery {
  @IsString() @MaxLength(60) storeId: string;
  /** YYYY-MM-DD in Kenya; default today. */
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsDateString({ strict: true }) date?: string;
}
