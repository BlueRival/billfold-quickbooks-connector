// Opens a QuickBooks Online sandbox company for the live tests. The variables it needs are listed
// in connectors/quickbooks/README.md.

import { connect } from '@billfold/server';
import type {
  Connection,
  Connector,
  Logger,
  SavedCredentials,
  UpdateCredentials,
} from '@billfold/server';
import { z } from 'zod';
import { quickbooks } from '../../../connectors/quickbooks/src/index';
import { recordingFetch } from '../record';
import { readTokens, savedFrom, writeTokens } from './tokens';

export const Env = z.object({
  QUICKBOOKS_CLIENT_ID: z.string().min(1),
  QUICKBOOKS_CLIENT_SECRET: z.string().min(1),
  // Live tests write records, so they never run against a real company.
  QUICKBOOKS_ENVIRONMENT: z.literal('sandbox'),
  QUICKBOOKS_TOKENS_FILE: z.string().min(1),
  // Optional: a file to append each exchange to. See ../record.ts.
  QUICKBOOKS_RECORD_TO: z.string().min(1).optional(),
});

// The token and revoke endpoints that connectors/quickbooks/src/auth.ts calls. Both carry tokens.
const SIGN_IN_HOSTS = [
  'https://oauth.platform.intuit.com/',
  'https://developer.api.intuit.com/',
];
const isSignIn = (url: string): boolean =>
  SIGN_IN_HOSTS.some(host => url.startsWith(host));

// Core logs operations, outcomes and field paths, never a vendor's text. Requests that were
// answered are left out, because there are hundreds.
const print: Logger['debug'] = (event, fields) => {
  if (event !== 'request_answered') {
    console.error(event, fields);
  }
};
const logger: Logger = { debug: print, info: print, warn: print, error: print };

const fetchFor = (record: string | undefined) =>
  record === undefined ? {} : { fetch: recordingFetch(record, isSignIn) };

export async function open(
  env: z.infer<typeof Env>,
  connector: Connector = quickbooks,
): Promise<Connection> {
  const path = env.QUICKBOOKS_TOKENS_FILE;
  const first = await readTokens(path);
  let saved: SavedCredentials = savedFrom(first);
  // One process holds the file, so a chain of promises is the lock.
  let turn: Promise<SavedCredentials> = Promise.resolve(saved);
  const updateCredentials: UpdateCredentials = async refresh => {
    turn = turn.then(async () => {
      saved = await refresh(saved);
      await writeTokens(path, saved, first.realmId);
      return saved;
    });
    return await turn;
  };
  const connection = await connect({
    connector,
    options: {
      clientId: env.QUICKBOOKS_CLIENT_ID,
      clientSecret: env.QUICKBOOKS_CLIENT_SECRET,
      environment: env.QUICKBOOKS_ENVIRONMENT,
    },
    credentials: saved,
    companyId: first.realmId,
    updateCredentials,
    logger,
    ...fetchFor(env.QUICKBOOKS_RECORD_TO),
  });
  if (!connection.ok) {
    throw new Error(`connect failed: ${connection.error.code}`);
  }
  return connection.value;
}
