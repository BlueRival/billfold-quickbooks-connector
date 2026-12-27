// Uses credits and journal entries in payments of a QuickBooks Online sandbox company, which the
// client suite does not. The variables it needs are listed in README.md. It writes records into that
// company, and deletes the payments again.

import { beforeAll, describe, expect, test } from 'vitest';
import {
  BillCreate,
  BillPaymentCreate,
  ContactCreate,
  CreditNoteCreate,
  InvoiceCreate,
  JournalEntryCreate,
  PaymentCreate,
  VendorCreditCreate,
} from '@billfold/server';
import type { Connection, Item, Result } from '@billfold/server';
import { Env, open } from './open';

const DATE = '2026-01-15';

/** The value of a result that has to be one. */
function must<T>(result: Result<T>): T {
  if (!result.ok) {
    throw new Error(JSON.stringify(result.error));
  }
  return result.value;
}

/** The first record that fits. */
async function first<T>(
  records: AsyncIterable<Result<T>>,
  fits: (record: T) => boolean,
): Promise<T> {
  for await (const record of records) {
    const value = must(record);
    if (fits(value)) {
      return value;
    }
  }
  throw new Error('The company has no such record.');
}

const isPlain = ({ sales, quantityOnHand }: Item): boolean =>
  sales?.accountId !== undefined && quantityOnHand === undefined;

/** A tax rate of 0 percent, for a company that needs one on every line. */
async function untaxed(books: Connection) {
  const { taxMode } = books.capabilities().objects.invoice?.fields ?? {};
  if (taxMode?.values?.includes('none') === true) {
    return { taxMode: 'none', tax: {} };
  }
  const rate = await first(
    books.taxRates.all(),
    ({ ratePercent, appliesTo = [] }) =>
      Number(ratePercent) === 0 && appliesTo.length === 2,
  );
  return { taxMode: 'exclusive', tax: { taxRateId: rate.id } };
}

/** Makes the documents that the payments name, for a customer and a vendor of its own. */
async function deskOf(books: Connection) {
  const { homeCurrency: currency } = must(await books.company.get());
  const { taxMode, tax } = await untaxed(books);
  const accountOf = async (type: string) =>
    (await first(books.accounts.all(), one => one.type === type)).id;
  const item = await first(books.items.all(), isPlain);
  const expense = await accountOf('expense');
  const held = {
    customer: await accountOf('accounts_receivable'),
    vendor: await accountOf('accounts_payable'),
  };
  const contactOf = async (role: 'customer' | 'vendor') => {
    const input = ContactCreate.parse({
      name: `Credits ${role} ${String(Date.now())}`,
      isCustomer: role === 'customer',
      isVendor: role === 'vendor',
      currency,
      addresses: [],
    });
    return must(await books.contacts.create(input)).id;
  };
  const ids = {
    customer: await contactOf('customer'),
    vendor: await contactOf('vendor'),
  };
  const head = { issueDate: DATE, currency, taxMode, post: true };
  const sale = (amount: number) => ({
    ...head,
    contactId: ids.customer,
    lines: [{ itemId: item.id, amount, tracking: [], ...tax }],
  });
  const purchase = (amount: number) => ({
    ...head,
    contactId: ids.vendor,
    lines: [{ accountId: expense, amount, tracking: [], ...tax }],
  });
  return {
    invoice: async (amount: number) =>
      must(await books.invoices.create(InvoiceCreate.parse(sale(amount)))).id,
    credit: async (amount: number) =>
      must(await books.creditNotes.create(CreditNoteCreate.parse(sale(amount))))
        .id,
    bill: async (amount: number) =>
      must(await books.bills.create(BillCreate.parse(purchase(amount)))).id,
    vendorCredit: async (amount: number) =>
      must(
        await books.vendorCredits.create(
          VendorCreditCreate.parse(purchase(amount)),
        ),
      ).id,
    entry: async (
      role: 'customer' | 'vendor',
      [side, other]: readonly ['debit' | 'credit', 'debit' | 'credit'],
      amount: number,
    ) => {
      const contactId = ids[role];
      const input = JournalEntryCreate.parse({
        date: DATE,
        currency,
        post: true,
        lines: [
          { accountId: held[role], side, amount, contactId, tracking: [] },
          { accountId: expense, side: other, amount, tracking: [] },
        ],
      });
      return must(await books.journalEntries.create(input)).id;
    },
    from: { date: DATE, currency, contactId: ids.customer },
    to: {
      date: DATE,
      currency,
      contactId: ids.vendor,
      accountId: await accountOf('bank'),
    },
  };
}

const allocate = (
  documentType: string,
  documentId: string,
  amount: number,
) => ({
  documentType,
  documentId,
  amount,
});

describe('credits in the payments of a QuickBooks Online sandbox company', () => {
  let books: Connection;
  let desk: Awaited<ReturnType<typeof deskOf>>;

  beforeAll(async () => {
    books = await open(Env.parse(process.env));
    desk = await deskOf(books);
  });

  test('a payment uses a credit note and journal entries', async () => {
    const allocations = [
      allocate('invoice', await desk.invoice(10_000), 10_000),
      allocate('credit_note', await desk.credit(3000), 2000),
      allocate(
        'journal_entry',
        await desk.entry('customer', ['credit', 'debit'], 2500),
        -2500,
      ),
      allocate(
        'journal_entry',
        await desk.entry('customer', ['debit', 'credit'], 1000),
        400,
      ),
    ];
    const input = PaymentCreate.parse({
      ...desk.from,
      amount: 6000,
      allocations,
    });
    const made = must(await books.payments.create(input));
    const read = must(await books.payments.get(made.id));
    expect(made).toMatchObject({ amount: 6000, unallocated: 100 });
    // QuickBooks gives what is owed first, and then the credits.
    expect(new Set(made.allocations)).toEqual(new Set(input.allocations));
    expect(new Set(read.allocations)).toEqual(new Set(input.allocations));
    // Everything but 600 of the last entry and 1000 of the credit note is used now.
    const again = await books.payments.create({
      ...input,
      allocations: input.allocations.slice(3).map(one => ({
        ...one,
        amount: 601,
      })),
    });
    expect(again).toMatchObject({
      ok: false,
      error: { code: 'rejected', reason: 'over_allocated' },
    });
    must(await books.payments.delete(made.id));
  });

  test('a bill payment uses a vendor credit and a journal entry', async () => {
    const allocations = [
      allocate('bill', await desk.bill(10_000), 10_000),
      allocate('vendor_credit', await desk.vendorCredit(3000), 3000),
      allocate(
        'journal_entry',
        await desk.entry('vendor', ['debit', 'credit'], 2500),
        -2500,
      ),
    ];
    const input = BillPaymentCreate.parse({
      ...desk.to,
      amount: 4500,
      allocations,
    });
    const made = must(await books.billPayments.create(input));
    const read = must(await books.billPayments.get(made.id));
    expect(made).toMatchObject({ amount: 4500, unallocated: 0 });
    expect(new Set(read.allocations)).toEqual(new Set(input.allocations));
    must(await books.billPayments.delete(made.id));
  });
});
