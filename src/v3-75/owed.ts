// Which way a journal entry moved what a contact owes, for a payment used for the entry.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/learn/explore-the-quickbooks-online-api/data-queries
//   ("Only = and IN are supported for the ID field."; a query returns at most 1,000 entities)
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/journalentry
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/payment
//   (a payment line can be "linked to the representative journal entry")
// Settled in the sandbox on 2026-12-20: a payment line for a journal entry has a positive Amount
// whichever way the entry moved the balance, so the entry itself is read. The page states no
// limit on the values of an IN list (see ./reads.ts).

import type { CallContext, Result } from '@billfold/server/connector';
import { ok } from '@billfold/server/connector';
import type { Settings } from '../options';
import { byIds, safe } from './reads';
import { AccountQueryResponse } from './vendor/account';
import type { JournalEntry } from './vendor/journal';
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

/** Nothing is known about any journal entry. */
export const NOTHING: Owed = () => undefined;

type Journal = Pick<JournalEntry, 'Id' | 'Line'>;

/** A journal line for a contact: the account and what it adds to what the contact owes. */
interface Part {
  readonly contactId: string;
  readonly accountId: string;
  readonly owes: number;
}

/** The lines of each journal entry that name a contact of the side. */
function partsOf(
  journals: readonly Journal[],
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

/** What a journal entry adds to what the contact owes. Below zero when it is owed to the contact. */
export type Net = (link: Link) => number;

/** What each journal entry is to the contact, from its lines on the side's accounts. */
const netFrom =
  (
    parts: ReadonlyMap<string, readonly Part[]>,
    accounts: ReadonlySet<string>,
  ): Net =>
  ({ journalId, contactId }) => {
    const net = (parts.get(journalId) ?? [])
      .filter(
        part => part.contactId === contactId && accounts.has(part.accountId),
      )
      .reduce((sum, { owes }) => sum + owes, 0);
    // Lines that cancel out can leave a very small rest, which would say which way the entry goes.
    return Number(net.toFixed(6));
  };

/** Which way each journal entry goes. */
export const owedFrom =
  (netOf: Net): Owed =>
  link => {
    const net = netOf(link);
    return net > 0 ? 1 : net < 0 ? -1 : undefined;
  };

const JOURNALS = JournalEntryQueryResponse.transform(
  ({ QueryResponse }) => QueryResponse.JournalEntry,
);
const ACCOUNTS = AccountQueryResponse.transform(
  ({ QueryResponse }) => QueryResponse.Account,
);

/** Which of the accounts are of the type the side is owed on. */
export async function heldOf(
  ctx: CallContext,
  settings: Settings,
  [side, ids]: readonly [Side, readonly string[]],
): Promise<Result<ReadonlySet<string>>> {
  const asked = { entity: 'Account', ids, schema: ACCOUNTS };
  const accounts = await byIds(ctx, settings, asked);
  return accounts.ok
    ? ok(
        new Set(
          accounts.value
            .filter(({ AccountType }) => AccountType === side.accountType)
            .map(({ Id }) => Id),
        ),
      )
    : accounts;
}

/** Reads the journal entries the payments were used for, and says which way each one goes. */
export async function owedOf(
  ctx: CallContext,
  settings: Settings,
  [side, links]: readonly [Side, readonly Link[]],
): Promise<Result<Owed>> {
  const ids = safe(links.map(({ journalId }) => journalId));
  if (ids.length === 0) {
    return ok(NOTHING);
  }
  const asked = { entity: 'JournalEntry', ids, schema: JOURNALS };
  const journals = await byIds(ctx, settings, asked);
  if (!journals.ok) {
    return journals;
  }
  const net = await netsOf(ctx, settings, [side, journals.value]);
  return net.ok ? ok(owedFrom(net.value)) : net;
}

/** Works out what journal entries that were read are to a contact. */
export async function netsOf(
  ctx: CallContext,
  settings: Settings,
  [side, journals]: readonly [Side, readonly Journal[]],
): Promise<Result<Net>> {
  const parts = partsOf(journals, side);
  const named = safe(
    [...parts.values()].flat().map(({ accountId }) => accountId),
  );
  const held = await heldOf(ctx, settings, [side, named]);
  return held.ok ? ok(netFrom(parts, held.value)) : held;
}
