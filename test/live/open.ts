// Opens a QuickBooks Online sandbox company for the live tests. The variables it needs are listed
// in README.md.

import { connect } from '@billfold/server';
import type {
  Connection,
  Connector,
  Logger,
  UpdateCredentials,
} from '@billfold/server';
import { z } from 'zod';
import { quickbooks } from '../../src/index';
import { recordingFetch } from './record';
import { readSaved, writeSaved } from './saved';

export const Env = z.object({
  QUICKBOOKS_CLIENT_ID: z.string().min(1),
  QUICKBOOKS_CLIENT_SECRET: z.string().min(1),
  // Live tests write records, so they never run against a real company.
  QUICKBOOKS_ENVIRONMENT: z.literal('sandbox'),
  // The id of the sandbox company, from the companies that finishSignIn gave.
  QUICKBOOKS_COMPANY_ID: z.string().min(1),
  // The file with the saved credentials of a sign-in. Each refresh writes it again.
  QUICKBOOKS_CREDENTIALS_FILE: z.string().min(1),
  // Optional: a file to append each exchange to. See record.ts.
  QUICKBOOKS_RECORD_TO: z.string().min(1).optional(),
});

// The token and revoke endpoints that src/auth.ts calls. Both carry tokens.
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
  const path = env.QUICKBOOKS_CREDENTIALS_FILE;
  let saved = await readSaved(path);
  // One process holds the file, so a chain of promises is the lock.
  let turn = Promise.resolve(saved);
  const updateCredentials: UpdateCredentials = async refresh => {
    turn = turn.then(async () => {
      saved = await refresh(saved);
      await writeSaved(path, saved);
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
    companyId: env.QUICKBOOKS_COMPANY_ID,
    updateCredentials,
    logger,
    ...fetchFor(env.QUICKBOOKS_RECORD_TO),
  });
  if (!connection.ok) {
    throw new Error(`connect failed: ${connection.error.code}`);
  }
  return connection.value;
}
