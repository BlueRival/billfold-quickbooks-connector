// Reads the chart of accounts.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/account

import type { HandlerOf } from 'billfold/connector';
import type { Settings } from '../options';
import { accountFrom } from './map/account';
import { listOf, readOne } from './reads';
import { AccountQueryResponse, AccountResponse } from './vendor/account';

export function accountsOf(settings: Settings): HandlerOf<'account'> {
  return {
    list: listOf(settings, [
      {
        name: 'Account',
        active: true,
        schema: AccountQueryResponse.transform(({ QueryResponse }) =>
          QueryResponse.Account.map(accountFrom),
        ),
      },
    ]),
    get: async (ctx, id) =>
      await readOne(ctx, {
        settings,
        path: `account/${encodeURIComponent(id)}`,
        operation: 'account.get',
        schema: AccountResponse.transform(({ Account }) =>
          accountFrom(Account),
        ),
      }),
  };
}
