// Reads the account that money leaves or goes into, before the money is written.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/account.

import { createError, err, ok } from '@billfold/server/connector';
import type { CallContext, Result } from '@billfold/server/connector';
import type { Settings } from '../options';
import { readOne } from './reads';
import { AccountResponse } from './vendor/account';

export interface MoneyAccount {
  readonly id: string;
  readonly type: string;
}

interface Asked {
  readonly accountId: string;
  readonly operation: string;
  /** The types of account that the money can go through. */
  readonly types: readonly string[];
  /** What the refusal of any other account says. */
  readonly message: string;
}

const TYPE = AccountResponse.transform(({ Account }) => Account.AccountType);

/** The account with its type, refused when it is not there or not one that the money can use. */
export async function moneyAccountOf(
  ctx: CallContext,
  settings: Settings,
  { accountId, operation, types, message }: Asked,
): Promise<Result<MoneyAccount>> {
  const path = `account/${encodeURIComponent(accountId)}`;
  const found = await readOne(ctx, { settings, path, operation, schema: TYPE });
  const issues = [{ path: 'accountId', message }];
  if (!found.ok) {
    return found.error.code === 'not_found'
      ? err(createError('rejected', { reason: 'other', issues }))
      : found;
  }
  return types.includes(found.value)
    ? ok({ id: accountId, type: found.value })
    : err(createError('rejected', { reason: 'account_not_allowed', issues }));
}
