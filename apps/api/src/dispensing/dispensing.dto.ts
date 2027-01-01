import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsIn, IsInt, IsNumber, IsOptional, IsPositive, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { OverrideDto } from '../safety/safety.dto';

export class VerifyDto {
  /** Pharmacist overrides for WARNING alerts raised at verification. */
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => OverrideDto) overrides?: OverrideDto[];
}

export class DispenseLineRequestDto {
  @IsString() prescriptionItemId: string;
  @IsNumber() @IsPositive() quantity: number;
  /** HPT code of a generic substitute from the same substitution group. */
  @IsOptional() @IsString() substituteHptCode?: string;
  @IsOptional() @IsString() @MinLength(5) substitutionNote?: string;
  @IsOptional() @IsString() labelText?: string;
  @IsOptional() @IsString() counsellingNotes?: string;
  /** Second signatory for controlled drugs. Must differ from the dispenser. */
  @IsOptional() @IsString() witnessedBy?: string;
}

export class DispenseDto {
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => DispenseLineRequestDto) lines: DispenseLineRequestDto[];
  /** Price list CliniTrack should bill against (e.g. SHA). Defaults to DEFAULT. */
  @IsOptional() @IsString() priceListCode?: string;
  /** Why it is handed over although CliniTrack does not show the billing as clear. CliniTrack keeps it with the bill. */
  @IsOptional() @IsString() @MinLength(5) @MaxLength(300) billingReason?: string;
}

export class ReturnDto {
  @IsNumber() @IsPositive() quantity: number;
  @IsString() @MinLength(3) reason: string;
  /** Controlled drugs: who witnessed the return (not the person recording it). */
  @IsOptional() @IsString() witnessedBy?: string;
}

export class ReturnLineDto {
  @IsString() dispenseLineId: string;
  @IsNumber() @IsPositive() quantity: number;
}

/** Several dispensed medicines coming back together, e.g. from a ward. All are recorded, or none. */
export class ReturnsDto {
  @IsIn(['WARD', 'PATIENT']) source: 'WARD' | 'PATIENT';
  /** Which ward sent them back. */
  @IsOptional() @IsString() @MaxLength(80) ward?: string;
  @IsString() @MinLength(3) @MaxLength(300) reason: string;
  /** Controlled drugs: who witnessed the return (not the person recording it). */
  @IsOptional() @IsString() @MaxLength(120) witnessedBy?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => ReturnLineDto) lines: ReturnLineDto[];
}

export class ReturnableQuery {
  /** A full patient number or prescription number. */
  @IsString() @MinLength(2) @MaxLength(80) q: string;
  @IsOptional() @IsString() facilityId?: string;
}

export class StockQuery {
  @IsString() @MinLength(1) @MaxLength(100) storeId: string;
  @IsString() @MinLength(1) @MaxLength(100) hptCode: string;
}

/** Stock that reached the pharmacy other than by a SupplyTrack delivery or transfer. */
export class AddStockDto {
  @IsString() @MinLength(1) @MaxLength(100) storeId: string;
  @IsString() @MinLength(1) @MaxLength(100) hptCode: string;
  /** The SupplyTrack product, when it holds several for this medicine (from the `candidates` of ITEM_CHOICE_REQUIRED). */
  @IsOptional() @IsString() @MaxLength(100) itemCode?: string;
  @IsString() @MinLength(1) @MaxLength(60) batchNumber: string;
  /** YYYY-MM-DD */
  @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsDateString({ strict: true }) expiryDate: string;
  /** In units of issue. */
  @IsNumber({ maxDecimalPlaces: 4 }) @IsPositive() quantity: number;
  /** Cost of one unit. Without it SupplyTrack keeps the medicine's current cost. */
  @IsOptional() @IsNumber({ maxDecimalPlaces: 4 }) @IsPositive() unitCost?: number;
  /** Where it came from, e.g. a loan or a donation. */
  @IsString() @MinLength(3) @MaxLength(300) source: string;
  /** Controlled drugs: who witnessed it (not the person adding it). */
  @IsOptional() @IsString() @MaxLength(120) witnessedBy?: string;
}

export class BillingStatusLineDto {
  @IsString() dispenseLineId: string;
  @IsString() billingRef: string;
  @IsIn(['BILLED', 'REVERSED', 'FAILED']) status: 'BILLED' | 'REVERSED' | 'FAILED';
}

export class BillingStatusDto {
  @IsArray() @ValidateNested({ each: true }) @Type(() => BillingStatusLineDto) lines: BillingStatusLineDto[];
}

export class LabelRequestDto {
  /** Only these dispensed lines; default all lines on the order. */
  @IsOptional() @IsArray() @IsString({ each: true }) lineIds?: string[];
  /** Patient name to print (PharmTrack holds only the CliniTrack patient id). */
  @IsOptional() @IsString() @MaxLength(60) patientName?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(20) copies?: number;
}

export class LabelQuery {
  /** Comma-separated dispense line ids; default all lines on the order. */
  @IsOptional() @IsString() lineIds?: string;
  @IsOptional() @IsString() @MaxLength(60) patientName?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(20) copies?: number;
}
