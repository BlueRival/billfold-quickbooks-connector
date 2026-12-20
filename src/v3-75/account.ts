// Reads the chart of accounts.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/account
// - https://developer.intuit.com/app/developer/qbo/docs/learn/explore-the-quickbooks-online-api/data-queries

import { createError, err, ok } from 'billfold/connector';
import type { HandlerOf } from 'billfold/connector';
import type { Settings } from '../options';
import { classify } from './classify';
import { accountFrom } from './map/account';
import { listOf } from './query';
import { readOf } from './request';
import { AccountQueryResponse, AccountResponse } from './vendor/account';

export function accountsOf(settings: Settings): HandlerOf<'account'> {
  return {
    list: listOf(settings, {
      name: 'Account',
      schema: AccountQueryResponse.transform(
        found => found.QueryResponse.Account,
      ),
      map: accountFrom,
    }),
    get: async (ctx, id) => {
      const path = `account/${encodeURIComponent(id)}`;
      const found = await ctx.http.json(
        readOf(settings, ctx, path, 'account.get'),
        AccountResponse,
        classify,
      );
      if (!found.ok) {
        return found;
      }
      const account = accountFrom(found.value.value.Account);
      return account === undefined
        ? err(createError('response_invalid'))
        : ok(account);
    },
  };
}
