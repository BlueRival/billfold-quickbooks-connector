// Reads, creates and changes the chart of accounts.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/account

import type { HandlerOf } from 'billfold/connector';
import type { Settings } from '../options';
import {
  ACCOUNT_FIELDS,
  accountBody,
  accountFrom,
  sentTypeOf,
} from './map/account';
import { listOf, readOne } from './reads';
import { AccountQueryResponse, AccountResponse } from './vendor/account';
import { changeOne, createOne } from './writes';

const SAVED = AccountResponse.transform(({ Account }) => accountFrom(Account));

export function accountsOf(settings: Settings): HandlerOf<'account'> {
  const target = {
    settings,
    entity: 'account',
    saved: SAVED,
    fields: ACCOUNT_FIELDS,
    version: AccountResponse.transform(({ Account }) => Account.SyncToken),
  };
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
        schema: SAVED,
      }),
    create: async (ctx, input) =>
      await createOne(ctx, target, {
        ...accountBody(input),
        ...sentTypeOf(input.type),
      }),
    update: async (ctx, id, changes, { expectedVersion }) =>
      await changeOne(ctx, target, {
        id,
        expectedVersion,
        body: accountBody(changes),
      }),
  };
}
