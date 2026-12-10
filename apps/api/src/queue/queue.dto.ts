import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';

export class QueueCounterDto {
  @Type(() => Number) @IsInt() @Min(1) counterId: number;
  @IsString() @MinLength(1) @MaxLength(40) name: string;
}

export class SendOnPointDto {
  /** The CliniTrack service point code, e.g. CASH or CONS-1. */
  @IsString() @Matches(/^[A-Za-z0-9_-]{1,40}$/) code: string;
  @IsString() @MinLength(1) @MaxLength(60) name: string;
}

export class QueueSettingsDto {
  @IsBoolean() enabled: boolean;
  /** The facility's code at CliniTrack, which names it in the relay. */
  @IsString() @Matches(/^[A-Za-z0-9_-]{1,40}$/) clinitrackCode: string;
  @IsArray() @ArrayMaxSize(40) @ValidateNested({ each: true }) @Type(() => QueueCounterDto) counters: QueueCounterDto[];
  @IsArray() @ArrayMaxSize(40) @ValidateNested({ each: true }) @Type(() => SendOnPointDto) sendOnPoints: SendOnPointDto[];
  /** How often the panel refreshes, in seconds (Marezi asks for 5 to 10; up to 30 allowed). */
  @IsOptional() @Type(() => Number) @IsInt() @Min(5) @Max(30) pollSeconds?: number;
}

export class ChooseCounterDto {
  @Type(() => Number) @IsInt() @Min(1) counterId: number;
}

export class HoldDto {
  @IsOptional() @IsString() @MaxLength(200) remarks?: string;
}

export class SendOnDto {
  @IsString() @Matches(/^[A-Za-z0-9_-]{1,40}$/) servicePointCode: string;
  @IsOptional() @IsString() @MaxLength(200) remarks?: string;
}
