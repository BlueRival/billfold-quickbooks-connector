// Which way a journal entry moved what a contact owes, for a payment used for the entry.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/learn/explore-the-quickbooks-online-api/data-queries
//   ("Only = and IN are supported for the ID field."; a query returns at most 1,000 entities)
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/journalentry
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/payment
//   (a payment line can be "linked to the representative journal entry")
// Settled in the sandbox on 2026-12-20: a payment line for a journal entry has a positive Amount
// whichever way the entry moved the balance, so the entry itself is read. The page states no
// limit on the values of an IN list; 100 at a time is a choice, not a settled limit.

import type { CallContext, Result } from 'billfold/connector';
import { ok } from 'billfold/connector';
import type { z } from 'zod';
import type { Settings } from '../options';
import { classify } from './classify';
import { queryOf } from './request';
import { AccountQueryResponse } from './vendor/account';
import type { Line } from './vendor/journal';
import { JournalEntryQueryResponse } from './vendor/journal';

/** A payment's use of a journal entry, by the entry's id and the QuickBooks id of the contact. */
export interface Link {
  readonly journalId: string;
  readonly contactId: string;
}

/** 1 when the entry is owed by the contact, -1 when it is owed to the contact, nothing when unclear. */
export type Owed = (link: Link) => 1 | -1 | undefined;

/** The contact a payment is from or to, and the account that holds what it owes or is owed. */
export interface Side {
  readonly entity: 'Customer' | 'Vendor';
  readonly accountType: string;
  /** The sign of a debit to that account, from the contact's side. */
  readonly debit: 1 | -1;
}

export const CUSTOMER_SIDE: Side = {
  entity: 'Customer',
  accountType: 'Accounts Receivable',
  debit: 1,
};
export const VENDOR_SIDE: Side = {
  entity: 'Vendor',
  accountType: 'Accounts Payable',
  debit: -1,
};

const AT_ONCE = 100;
// Ids are put in a statement, so only those made of safe characters are asked for.
const SAFE_ID = /^[A-Za-z0-9-]+$/;
const NOTHING: Owed = () => undefined;

/** The records of every query, a hundred ids at a time, or the first failure. */
async function byIds<T>(
  ctx: CallContext,
  settings: Settings,
  [entity, ids]: readonly [string, readonly string[]],
  schema: z.ZodType<readonly T[]>,
): Promise<Result<readonly T[]>> {
  const all: T[] = [];
  for (let start = 0; start < ids.length; start += AT_ONCE) {
    const list = ids
      .slice(start, start + AT_ONCE)
      .map(id => `'${id}'`)
      .join(', ');
    const statement = `select * from ${entity} where Id in (${list}) maxresults 1000`;
    const found = await ctx.http.json(
      queryOf(settings, ctx, statement),
      schema,
      classify,
    );
    if (!found.ok) {
      return found;
    }
    all.push(...found.value.value);
  }
  return ok(all);
}

/** The values once each, safe to put in a statement. */
const safe = (values: readonly string[]): readonly string[] =>
  [...new Set(values)].filter(id => SAFE_ID.test(id));

/** A journal line for a contact: the account and what it adds to what the contact owes. */
interface Part {
  readonly contactId: string;
  readonly accountId: string;
  readonly owes: number;
}

/** The lines of each journal entry that name a contact of the side. */
function partsOf(
  journals: readonly { readonly Id: string; readonly Line: readonly Line[] }[],
  side: Side,
): ReadonlyMap<string, readonly Part[]> {
  return new Map(
    journals.map(({ Id, Line: lines }) => [
      Id,
      lines.flatMap(({ Amount = 0, JournalEntryLineDetail: detail }) =>
        detail?.Entity?.Type === side.entity
          ? [
              {
                contactId: detail.Entity.EntityRef.value,
                accountId: detail.AccountRef.value,
                owes:
                  Amount *
                  (detail.PostingType === 'Debit' ? side.debit : -side.debit),
              },
            ]
          : [],
      ),
    ]),
  );
}

/** What each journal entry is to the contact, from its lines on the side's accounts. */
const owedFrom =
  (
    parts: ReadonlyMap<string, readonly Part[]>,
    accounts: ReadonlySet<string>,
  ): Owed =>
  ({ journalId, contactId }) => {
    const net = (parts.get(journalId) ?? [])
      .filter(
        part => part.contactId === contactId && accounts.has(part.accountId),
      )
      .reduce((sum, { owes }) => sum + owes, 0);
    return net > 0 ? 1 : net < 0 ? -1 : undefined;
  };

/** Reads the journal entries the payments were used for, and says which way each one goes. */
export async function owedOf(
  ctx: CallContext,
  settings: Settings,
  side: Side,
  links: readonly Link[],
): Promise<Result<Owed>> {
  const ids = safe(links.map(({ journalId }) => journalId));
  if (ids.length === 0) {
    return ok(NOTHING);
  }
  const journals = await byIds(
    ctx,
    settings,
    ['JournalEntry', ids],
    JournalEntryQueryResponse.transform(
      ({ QueryResponse }) => QueryResponse.JournalEntry,
    ),
  );
  if (!journals.ok) {
    return journals;
  }
  const parts = partsOf(journals.value, side);
  const named = safe(
    [...parts.values()].flat().map(({ accountId }) => accountId),
  );
  const accounts = await byIds(
    ctx,
    settings,
    ['Account', named],
    AccountQueryResponse.transform(
      ({ QueryResponse }) => QueryResponse.Account,
    ),
  );
  if (!accounts.ok) {
    return accounts;
  }
  const held = new Set(
    accounts.value
      .filter(({ AccountType }) => AccountType === side.accountType)
      .map(({ Id }) => Id),
  );
  return ok(owedFrom(parts, held));
}
