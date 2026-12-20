// Account to the unified Account.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/account
// Other Current Asset with the sub type Inventory is the unified `inventory`. Non-Posting accounts have
// no unified type and are refused (question on billfold#7). TaxCodeRef names a tax code, not a rate,
// so `taxRateId` is not filled.

import { Account as UnifiedAccount } from 'billfold';
import type { AccountType } from 'billfold';
import type { Account } from '../vendor/account';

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

/** A time with an offset, as the same instant in UTC. */
const utc = (time: string): string => new Date(time).toISOString();

/** The same fields without those that have no value, since an optional field is left out. */
const present = (fields: object): object =>
  Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  );

/** The unified account, or nothing when the account has no unified equivalent. */
export function accountFrom(account: Account): UnifiedAccount | undefined {
  const { MetaData, ParentRef, CurrencyRef } = account;
  const found = UnifiedAccount.safeParse(
    present({
      id: account.Id,
      version: account.SyncToken,
      createdAt: utc(MetaData.CreateTime),
      updatedAt: utc(MetaData.LastUpdatedTime),
      status: account.Active ? 'active' : 'archived',
      code: account.AcctNum,
      name: account.Name,
      description: account.Description,
      type: typeOf(account),
      currency: CurrencyRef?.value,
      parentId: ParentRef?.value,
    }),
  );
  return found.data;
}
