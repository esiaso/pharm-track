import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

const SHOW = ['IN_FORMULARY', 'INCOMPLETE', 'UNMATCHED', 'LEFT_OUT', 'INACTIVE'] as const;

export class FormularyItemsQuery {
  /** Left out: every item active in SupplyTrack. INACTIVE: those that are not, whatever their status. */
  @IsOptional() @IsIn(SHOW) show?: (typeof SHOW)[number];
  @IsOptional() @IsString() @MaxLength(100) q?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10_000) page?: number;
}

export class MedicineSearchQuery {
  @IsOptional() @IsString() @MaxLength(100) q?: string;
}

/** Neither: the item is matched by its codes again. */
export class SetFormularyItemDto {
  /** The CliniTrack medicine this item is. */
  @IsOptional() @IsString() @MaxLength(100) clinitrackCode?: string;
  /** Keep the item out of the formulary. */
  @IsOptional() @IsBoolean() leftOut?: boolean;
}
