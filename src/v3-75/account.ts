// Reads, creates and changes the chart of accounts.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/account
// An update is sparse (sandbox calls, 2026-12-20) and carries the SyncToken it changes: the version
// the host expects, or else the one just read.

import { ok } from 'billfold/connector';
import type { CallContext, HandlerOf, Result } from 'billfold/connector';
import type { AccountUpdate, RemoteId } from 'billfold';
import type { Settings } from '../options';
import { accountBody, accountFrom, sentTypeOf } from './map/account';
import { listOf, readOne, sendOne } from './reads';
import { writeOf } from './request';
import { AccountQueryResponse, AccountResponse } from './vendor/account';

const SAVED = AccountResponse.transform(({ Account }) => accountFrom(Account));

async function versionOf(
  settings: Settings,
  ctx: CallContext,
  {
    id,
    expectedVersion,
  }: { readonly id: RemoteId; readonly expectedVersion: string | undefined },
): Promise<Result<string>> {
  if (expectedVersion !== undefined) {
    return ok(expectedVersion);
  }
  const found = await readOne(ctx, {
    settings,
    path: `account/${encodeURIComponent(id)}`,
    operation: 'account.update',
    schema: AccountResponse.transform(({ Account }) => Account.SyncToken),
  });
  return found;
}

function updateOf(
  settings: Settings,
): NonNullable<HandlerOf<'account'>['update']> {
  return async (ctx, id, changes: AccountUpdate, { expectedVersion }) => {
    const version = await versionOf(settings, ctx, { id, expectedVersion });
    if (!version.ok) {
      return version;
    }
    const body = {
      Id: id,
      SyncToken: version.value,
      sparse: true,
      ...accountBody(changes),
    };
    return await sendOne(
      ctx,
      writeOf(settings, ctx, {
        path: 'account',
        operation: 'account.update',
        body,
      }),
      SAVED,
    );
  };
}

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
        schema: SAVED,
      }),
    create: async (ctx, input) => {
      const body = { ...accountBody(input), ...sentTypeOf(input.type) };
      return await sendOne(
        ctx,
        writeOf(settings, ctx, {
          path: 'account',
          operation: 'account.create',
          body,
        }),
        SAVED,
      );
    },
    update: updateOf(settings),
  };
}
