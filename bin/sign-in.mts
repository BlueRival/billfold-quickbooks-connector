// Signs in to a QuickBooks Online sandbox company once, and writes the credentials file of the
// live tests. It prints the companies of the sign-in with their ids. README.md lists the variables.
//
//   npm run sign-in

import { signInLive } from '@billfold/server/testkit';
import { z } from 'zod';
import { quickbooks } from '../dist/index.mjs';

const env = z
  .object({
    QUICKBOOKS_CLIENT_ID: z.string().min(1),
    QUICKBOOKS_CLIENT_SECRET: z.string().min(1),
    QUICKBOOKS_ENVIRONMENT: z.literal('sandbox'),
    QUICKBOOKS_REDIRECT_URI: z.url(),
    QUICKBOOKS_CREDENTIALS_FILE: z.string().min(1),
  })
  .parse(process.env);

console.log(
  await signInLive({
    connector: quickbooks,
    options: {
      clientId: env.QUICKBOOKS_CLIENT_ID,
      clientSecret: env.QUICKBOOKS_CLIENT_SECRET,
      environment: env.QUICKBOOKS_ENVIRONMENT,
    },
    redirectUri: env.QUICKBOOKS_REDIRECT_URI,
    credentialsFile: env.QUICKBOOKS_CREDENTIALS_FILE,
  }),
);
