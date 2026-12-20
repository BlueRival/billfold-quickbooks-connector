// Runs the client suite against a QuickBooks Online sandbox company. The variables it needs are
// listed in connectors/quickbooks/README.md. It writes records into that company.

import { expect, test } from 'vitest';
import { runClientSuite } from '../../../src/testkit/client/suite';
import { Env, open } from './open';

test('a QuickBooks Online sandbox company passes the client suite', async () => {
  const env = Env.parse(process.env);
  expect(await runClientSuite({ open: async () => await open(env) })).toEqual(
    [],
  );
});
