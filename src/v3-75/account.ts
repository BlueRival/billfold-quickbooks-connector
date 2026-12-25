// Reads, creates and changes the chart of accounts.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/account

import type { Account } from '@billfold/server';
import type { HandlerOf } from '@billfold/server/connector';
import type { Settings } from '../options';
import {
  ACCOUNT_FIELDS,
  accountBody,
  accountFrom,
  sentTypeOf,
} from './map/account';
import { getOf, listOf } from './reads';
import { checkParent } from './references';
import { AccountQueryResponse, AccountResponse } from './vendor/account';
import { changeOne, createOne } from './writes';
import type { Changeable } from './writes';

const SAVED = AccountResponse.transform(({ Account }) => accountFrom(Account));

/** Writes an account under its parent, when that is there. */
const writersOf = (
  target: Changeable<Account>,
): Pick<HandlerOf<'account'>, 'create' | 'update'> => ({
  create: async (ctx, input, options) => {
    const parent = await checkParent(ctx, target.settings, input.parentId);
    const body = { ...accountBody(input), ...sentTypeOf(input.type) };
    return parent.ok
      ? await createOne(ctx, target, { body, ...options })
      : parent;
  },
  update: async (ctx, ...[id, changes, { expectedVersion }]) => {
    const parent = await checkParent(ctx, target.settings, changes.parentId);
    const change = { id, expectedVersion, body: accountBody(changes) };
    return parent.ok ? await changeOne(ctx, target, change) : parent;
  },
});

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
    get: getOf(target),
    ...writersOf(target),
  };
}
