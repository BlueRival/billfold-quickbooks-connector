// Opens a QuickBooks Online sandbox company for the live tests. The variables it needs are listed
// in README.md.

import type { Connection, Connector } from '@billfold/server';
import { openLive } from '@billfold/server/testkit';
import { z } from 'zod';
import { quickbooks } from '../../src/index';

export const Env = z.object({
  QUICKBOOKS_CLIENT_ID: z.string().min(1),
  QUICKBOOKS_CLIENT_SECRET: z.string().min(1),
  // Live tests write records, so they never run against a real company.
  QUICKBOOKS_ENVIRONMENT: z.literal('sandbox'),
  // The id of the sandbox company, which `npm run sign-in` prints.
  QUICKBOOKS_COMPANY_ID: z.string().min(1),
  // The file that `npm run sign-in` wrote. Each refresh writes it again.
  QUICKBOOKS_CREDENTIALS_FILE: z.string().min(1),
  // Optional: a file to add each request and its answer to.
  QUICKBOOKS_RECORD_TO: z.string().min(1).optional(),
});

// The addresses of the token and revoke calls in src/auth.ts. Both carry tokens.
const signInUrls = [
  'https://oauth.platform.intuit.com/',
  'https://developer.api.intuit.com/',
];

export async function open(
  env: z.infer<typeof Env>,
  connector: Connector = quickbooks,
): Promise<Connection> {
  const path = env.QUICKBOOKS_RECORD_TO;
  return await openLive({
    connector,
    options: {
      clientId: env.QUICKBOOKS_CLIENT_ID,
      clientSecret: env.QUICKBOOKS_CLIENT_SECRET,
      environment: env.QUICKBOOKS_ENVIRONMENT,
    },
    companyId: env.QUICKBOOKS_COMPANY_ID,
    credentialsFile: env.QUICKBOOKS_CREDENTIALS_FILE,
    record: path === undefined ? undefined : { path, signInUrls },
  });
}
