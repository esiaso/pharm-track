import { IsBoolean, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

export class PublishReleaseDto {
  /** Why this release is published, kept on the release and in the audit log. */
  @IsString() @MinLength(5) @MaxLength(500) reason: string;
  /** Publish even when no rule changed since the latest release (for example after withdrawing one). */
  @IsOptional() @IsBoolean() force?: boolean;
}

export class WithdrawReleaseDto {
  @IsString() @MinLength(5) @MaxLength(500) reason: string;
}

export class ReleaseVersionParams {
  /** YYYY.MM.n */
  @Matches(/^\d{4}\.\d{2}\.\d+$/, { message: 'version must look like YYYY.MM.n' }) version: string;
}
