// Account to the unified Account, and the unified fields to the body of a write.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/account
// Writes, settled by sandbox calls on 2026-12-20: a create needs Name and AccountType; a sparse
// update changes Name, AcctNum, Description and ParentRef alone, although the page shows only a
// full update; a sub-account takes its parent's AccountType. Other Current Asset is sent with the
// sub type OtherCurrentAssets, so that it is not read back as another unified type. Fixed Asset and
// Equity are sent with a sub type too (sandbox, 2026-12-19); the other types take Intuit's default.
// Other Current Asset with the sub type Inventory is the unified `inventory`. Non-Posting accounts have
// no unified type and are left out (decided on billfold#7). The schema marks TaxCodeRef as QuickBooks
// Desktop only (Product: QBW), so `taxRateId` is not filled.

import { Account as UnifiedAccount } from '@billfold/server';
import type { AccountType, AccountUpdate } from '@billfold/server';
import type { JsonValue } from '@billfold/server/connector';
import type { Account } from '../vendor/account';
import { LEFT_OUT, activeOf, present, timesOf } from './common';
import type { Mapped } from './common';

const TYPES: Readonly<Record<string, AccountType>> = {
  Bank: 'bank',
  'Accounts Receivable': 'accounts_receivable',
  'Other Current Asset': 'current_asset',
  'Fixed Asset': 'fixed_asset',
  'Other Asset': 'non_current_asset',
  'Accounts Payable': 'accounts_payable',
  'Credit Card': 'credit_card',
  'Other Current Liability': 'current_liability',
  'Long Term Liability': 'non_current_liability',
  Equity: 'equity',
  Income: 'income',
  'Other Income': 'other_income',
  'Cost of Goods Sold': 'cost_of_sales',
  Expense: 'expense',
  'Other Expense': 'other_expense',
};

function typeOf({
  AccountType: type,
  AccountSubType,
}: Account): string | undefined {
  return type === 'Other Current Asset' && AccountSubType === 'Inventory'
    ? 'inventory'
    : TYPES[type];
}

/** The unified account, left out when its type has no unified equivalent. */
export function accountFrom(account: Account): Mapped<UnifiedAccount> {
  const { MetaData, ParentRef, CurrencyRef } = account;
  const type = typeOf(account);
  if (type === undefined) {
    return LEFT_OUT;
  }
  const found = UnifiedAccount.safeParse(
    present({
      id: account.Id,
      version: account.SyncToken,
      ...timesOf(MetaData),
      status: account.Active ? 'active' : 'archived',
      code: account.AcctNum,
      name: account.Name,
      description: account.Description,
      type,
      currency: CurrencyRef?.value,
      parentId: ParentRef?.value,
    }),
  );
  return found.data;
}

// The type and sub type that each unified type is written as.
const SENT_TYPES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  ...Object.fromEntries(
    Object.entries(TYPES).map(([vendor, type]) => [
      type,
      { AccountType: vendor },
    ]),
  ),
  current_asset: {
    AccountType: 'Other Current Asset',
    AccountSubType: 'OtherCurrentAssets',
  },
  inventory: {
    AccountType: 'Other Current Asset',
    AccountSubType: 'Inventory',
  },
  // Without a sub type, QuickBooks refuses a Fixed Asset and picks an Equity sub type that a
  // company may have only once (sandbox, 2026-12-19).
  fixed_asset: {
    AccountType: 'Fixed Asset',
    AccountSubType: 'OtherFixedAssets',
  },
  equity: { AccountType: 'Equity', AccountSubType: 'OwnersEquity' },
};

/** The type of an account to create, as QuickBooks names it. */
export const sentTypeOf = (
  type: AccountType,
): Readonly<Record<string, string>> | undefined => SENT_TYPES[type];

// The text fields, by their unified and their QuickBooks name.
const TEXTS = [
  ['name', 'Name'],
  ['code', 'AcctNum'],
  ['description', 'Description'],
] as const;

/** The unified path of each field an account write sends, by its QuickBooks name. */
export const ACCOUNT_FIELDS: ReadonlyMap<string, string> = new Map([
  ...TEXTS.map(([from, to]) => [to, from] as const),
  ['ParentRef.value', 'parentId'],
  ['Active', 'status'],
]);

/** The fields given that both a create and an update write. */
export function accountBody(fields: AccountUpdate): {
  readonly [key: string]: JsonValue;
} {
  const { parentId, status } = fields;
  return {
    ...activeOf(status),
    ...Object.fromEntries(
      TEXTS.flatMap(([from, to]) => {
        const value = fields[from];
        return value === undefined ? [] : [[to, value]];
      }),
    ),
    ...(parentId === undefined ? {} : { ParentRef: { value: parentId } }),
  };
}
