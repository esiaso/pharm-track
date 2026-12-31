import { IsBoolean, IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

const KEY = /^[\x21-\x7e]+$/;
const KEY_MSG = 'A key has no spaces and only plain characters.';

/** A connector's settings as typed. Keys left out stay as they are; they are never sent back. */
export class SaveConnectorDto {
  /** CliniTrack: synergyone or pharmtrack-v1. SupplyTrack: hmis-api or pharmtrack-v1. */
  @IsString() @MaxLength(40) protocol: string;
  /** The other system's API, e.g. https://clinitrack.example/api/v1. */
  @IsString() @MaxLength(300) baseUrl: string;
  /** A new key for PharmTrack to send. */
  @IsOptional() @IsString() @MaxLength(500) @Matches(KEY, { message: `secret: ${KEY_MSG}` }) secret?: string;
  /** Remove the saved key PharmTrack sends. */
  @IsOptional() @IsBoolean() clearSecret?: boolean;
  /** A new token for the other system to send, 16+ characters. */
  @IsOptional() @IsString() @MaxLength(500) @Matches(KEY, { message: `inboundSecret: ${KEY_MSG}` }) inboundSecret?: string;
  /** Remove the saved token the other system sends. */
  @IsOptional() @IsBoolean() clearInboundSecret?: boolean;
  /** SupplyTrack's HMIS API only. */
  @IsOptional() @IsIn(['api', 'untracked']) batches?: 'api' | 'untracked';
}
