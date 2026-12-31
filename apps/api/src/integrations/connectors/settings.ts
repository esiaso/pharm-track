import { IntegrationError } from '../http';

/**
 * The connection to each sibling system as it stands now. What an
 * administrator saved under Administration > Connectors wins; without it the
 * server settings (CLINITRACK_*, SUPPLYTRACK_*) apply, as before. Kept in
 * memory (ConnectorsService loads it and reads it again every few seconds, so
 * the jobs worker follows changes made in the API) and read on every call, so
 * a change needs no restart.
 */
export type System = 'CLINITRACK' | 'SUPPLYTRACK';
export const SYSTEMS: System[] = ['CLINITRACK', 'SUPPLYTRACK'];
export const SYSTEM_NAME: Record<System, string> = { CLINITRACK: 'CliniTrack', SUPPLYTRACK: 'SupplyTrack' };
export const PROTOCOLS: Record<System, string[]> = { CLINITRACK: ['pharmtrack-v1', 'synergyone'], SUPPLYTRACK: ['pharmtrack-v1', 'hmis-api'] };

/** A saved connector with its keys readable. */
export interface SavedConnector {
  protocol: string;
  baseUrl: string;
  secret: string | null;
  inboundSecret: string | null;
  batches: string | null;
  /** Set when a saved key cannot be read (CONNECTOR_SECRETS_KEY changed or missing). */
  problem?: string;
}

export type Source = 'saved' | 'server' | null;

export interface Connection {
  system: System;
  /** Where the address and type come from; null: not set up (development falls back to localhost). */
  source: Source;
  protocol: string;
  baseUrl: string;
  /** What PharmTrack sends: a bearer token, or the API key with SupplyTrack's HMIS API. */
  secret?: string;
  secretFrom: Source;
  /** What the other system sends to PharmTrack. */
  inboundSecret?: string;
  inboundFrom: Source;
  batches: 'api' | 'untracked';
  problem?: string;
}

let saved: Partial<Record<System, SavedConnector>> = {};

export function setSavedConnectors(next: Partial<Record<System, SavedConnector>>) {
  saved = next;
}

const INBOUND_ENV: Record<System, string> = { CLINITRACK: 'CLINITRACK_MESSAGES_TOKEN', SUPPLYTRACK: 'SUPPLYTRACK_EVENTS_TOKEN' };

export function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

function fromServer(system: System, env: NodeJS.ProcessEnv, as?: string) {
  const protocol = as ?? (env[`${system}_PROTOCOL`] === PROTOCOLS[system][1] ? PROTOCOLS[system][1] : PROTOCOLS[system][0]);
  const set = env[`${system}_BASE_URL`] || undefined;
  const hmis = protocol === 'hmis-api';
  const port = system === 'CLINITRACK' ? 4000 : hmis ? 3000 : 5000;
  return { protocol, set: !!set, baseUrl: set ?? `http://localhost:${port}/api/v1`, secret: (hmis ? env.SUPPLYTRACK_API_KEY : env[`${system}_TOKEN`]) || undefined };
}

/**
 * Works a connection out from a saved connector (or null) and the server
 * settings. The server's key is only ever sent to the server settings'
 * own address: pointing a connector at another host never takes it along.
 */
export function resolveConnection(system: System, row: SavedConnector | null | undefined, env: NodeJS.ProcessEnv = process.env, protocol?: string): Connection {
  const server = fromServer(system, env, row?.protocol ?? protocol);
  const baseUrl = (row?.baseUrl ?? server.baseUrl).replace(/\/+$/, '');
  const serverSecret = !row || originOf(server.baseUrl) === originOf(row.baseUrl) ? server.secret : undefined;
  const secret = row?.secret ?? serverSecret;
  // A saved token that cannot be read is refused, not replaced by the server's.
  const inbound = row?.inboundSecret ?? (row?.problem ? undefined : env[INBOUND_ENV[system]] || undefined);
  const batches = row ? row.batches : env.SUPPLYTRACK_BATCHES;
  return {
    system,
    source: row ? 'saved' : server.set ? 'server' : null,
    protocol: server.protocol,
    baseUrl,
    secret,
    secretFrom: row?.secret ? 'saved' : secret ? 'server' : null,
    inboundSecret: inbound,
    inboundFrom: row?.inboundSecret ? 'saved' : inbound ? 'server' : null,
    batches: batches === 'untracked' ? 'untracked' : 'api',
    problem: row?.problem,
  };
}

/** The connection as it is, without failing when it cannot be used. */
export function currentConnection(system: System): Connection {
  return resolveConnection(system, saved[system]);
}

/**
 * The connection to call with. Throws (retryable, so queued messages wait)
 * when a saved key cannot be read, or in production when nothing is set up.
 */
export function connection(system: System, protocol?: string): Connection {
  const c = resolveConnection(system, saved[system], process.env, protocol);
  if (c.problem) throw new IntegrationError(`${SYSTEM_NAME[system]}: ${c.problem}`);
  if (!c.source && process.env.NODE_ENV === 'production') {
    throw new IntegrationError(`${SYSTEM_NAME[system]} is not connected yet: set it up under Administration > Connectors.`);
  }
  return c;
}

/** The fixed token a sibling must send, by its server setting's name; other names are read from the server settings. */
export function inboundToken(envVar: string): string | undefined {
  const system = SYSTEMS.find((s) => INBOUND_ENV[s] === envVar);
  return system ? currentConnection(system).inboundSecret : process.env[envVar];
}
