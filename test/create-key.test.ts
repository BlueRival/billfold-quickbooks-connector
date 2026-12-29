// A create sends the key the host gave it, so that it can be sent again without a second record.

import {
  AccountCreate,
  BankTransactionCreate,
  BillCreate,
  BillPaymentCreate,
  ContactCreate,
  CreditNoteCreate,
  EstimateCreate,
  InvoiceCreate,
  ItemCreate,
  JournalEntryCreate,
  PaymentCreate,
  PurchaseOrderCreate,
  RefundCreate,
  VendorRefundCreate,
  TrackingOptionCreate,
  TransferCreate,
  VendorCreditCreate,
} from '@billfold/server';
import type { CallContext, HttpResponse } from '@billfold/server/connector';
import { describe, expect, it } from 'vitest';
import { adapterOf } from '../src/v3-75';
import { callContext, mockHttp, reply, SETTINGS } from './mock';

const KEY = 'order-7_a';
const { objects, capabilities } = adapterOf(SETTINGS);

const record = (entity: string, more = {}) =>
  reply({ [entity]: { Id: '1', SyncToken: '0', ...more } });
const CUSTOMER = record('Customer');
const VENDOR = record('Vendor');
const LEFT = { CurrencyRef: { value: 'USD' }, Balance: 5 };
const HELD = {
  Id: '84',
  SyncToken: '0',
  Name: 'Checking',
  AccountType: 'Bank',
  Active: true,
  MetaData: {
    CreateTime: '2026-12-19T10:25:02-08:00',
    LastUpdatedTime: '2026-12-19T10:25:02-08:00',
  },
};
const PAID_FROM = record('Account', HELD);

const SALE = {
  post: true,
  contactId: 'customer:58',
  issueDate: '2026-11-13',
  currency: 'USD',
  taxMode: 'none',
  lines: [{ itemId: '4', amount: 100, tracking: [] }],
};
const PURCHASE = {
  ...SALE,
  contactId: 'vendor:41',
  lines: [{ accountId: '56', amount: 100, tracking: [] }],
};
const PAID = { date: '2026-12-11', currency: 'USD', amount: 100 };
const PAYMENT = PaymentCreate.parse({
  ...PAID,
  contactId: 'customer:58',
  allocations: [{ documentType: 'invoice', documentId: '130', amount: 100 }],
});
const BILL_PAYMENT = BillPaymentCreate.parse({
  ...PAID,
  contactId: 'vendor:41',
  accountId: '35',
  allocations: [{ documentType: 'bill', documentId: '25', amount: 100 }],
});
const LINE = { accountId: '1', amount: 100, tracking: [] };

type Create = (ctx: CallContext) => Promise<object | undefined>;
const options = { key: KEY };

// Each create, with the answers to the reads that come before its write.
const CREATES: readonly (readonly [string, Create, readonly HttpResponse[]])[] =
  [
    [
      'account',
      async ctx =>
        await objects.account?.create?.(
          ctx,
          AccountCreate.parse({ name: 'Rent', type: 'expense' }),
          options,
        ),
      [],
    ],
    [
      'contact',
      async ctx =>
        await objects.contact?.create?.(
          ctx,
          ContactCreate.parse({
            name: 'Acme',
            isCustomer: true,
            isVendor: false,
            addresses: [],
          }),
          options,
        ),
      [],
    ],
    [
      'item',
      async ctx =>
        await objects.item?.create?.(
          ctx,
          ItemCreate.parse({
            name: 'Repair',
            type: 'service',
            sales: { accountId: '56' },
          }),
          options,
        ),
      [PAID_FROM],
    ],
    [
      'tracking_option',
      async ctx =>
        await objects.tracking_option?.create?.(
          ctx,
          TrackingOptionCreate.parse({ categoryId: 'class', name: 'East' }),
          options,
        ),
      [],
    ],
    [
      'invoice',
      async ctx =>
        await objects.invoice?.create?.(
          ctx,
          InvoiceCreate.parse(SALE),
          options,
        ),
      [CUSTOMER, record('Item')],
    ],
    [
      'estimate',
      async ctx =>
        await objects.estimate?.create?.(
          ctx,
          EstimateCreate.parse(SALE),
          options,
        ),
      [CUSTOMER, record('Item')],
    ],
    [
      'purchase_order',
      async ctx =>
        await objects.purchase_order?.create?.(
          ctx,
          PurchaseOrderCreate.parse(PURCHASE),
          options,
        ),
      [VENDOR, record('Account')],
    ],
    [
      'credit_note',
      async ctx =>
        await objects.credit_note?.create?.(
          ctx,
          CreditNoteCreate.parse(SALE),
          options,
        ),
      [CUSTOMER, record('Item')],
    ],
    [
      'bill',
      async ctx =>
        await objects.bill?.create?.(ctx, BillCreate.parse(PURCHASE), options),
      [VENDOR, PAID_FROM],
    ],
    [
      'vendor_credit',
      async ctx =>
        await objects.vendor_credit?.create?.(
          ctx,
          VendorCreditCreate.parse(PURCHASE),
          options,
        ),
      [VENDOR, PAID_FROM],
    ],
    [
      'payment',
      async ctx => await objects.payment?.create?.(ctx, PAYMENT, options),
      [record('Invoice', { Balance: 1 })],
    ],
    [
      'bill_payment',
      async ctx =>
        await objects.bill_payment?.create?.(ctx, BILL_PAYMENT, options),
      [PAID_FROM, record('Bill', { Balance: 1 })],
    ],
    [
      'refund',
      async ctx =>
        await objects.refund?.create?.(
          ctx,
          RefundCreate.parse({
            ...PAID,
            contactId: 'customer:58',
            accountId: '35',
            allocations: [
              { documentType: 'credit_note', documentId: '131', amount: 100 },
            ],
          }),
          options,
        ),
      [
        record('CreditMemo', { ...LEFT, CustomerRef: { value: '58' } }),
        PAID_FROM,
        reply({
          QueryResponse: {
            Account: [{ ...HELD, AccountType: 'Accounts Receivable' }],
          },
        }),
      ],
    ],
    [
      'vendor_refund',
      async ctx =>
        await objects.vendor_refund?.create?.(
          ctx,
          VendorRefundCreate.parse({
            ...PAID,
            contactId: 'vendor:41',
            accountId: '35',
            allocations: [
              { documentType: 'vendor_credit', documentId: '25', amount: 100 },
            ],
          }),
          options,
        ),
      [
        record('VendorCredit', {
          ...LEFT,
          VendorRef: { value: '41' },
          APAccountRef: { value: '33' },
        }),
        PAID_FROM,
      ],
    ],
    [
      'bank_transaction',
      async ctx =>
        await objects.bank_transaction?.create?.(
          ctx,
          BankTransactionCreate.parse({
            direction: 'received',
            accountId: '84',
            date: '2026-12-11',
            currency: 'USD',
            taxMode: 'none',
            lines: PURCHASE.lines,
          }),
          options,
        ),
      [PAID_FROM, record('Account')],
    ],
    [
      'transfer',
      async ctx =>
        await objects.transfer?.create?.(
          ctx,
          TransferCreate.parse({
            ...PAID,
            fromAccountId: '35',
            toAccountId: '36',
          }),
          options,
        ),
      [
        reply({
          Preferences: { CurrencyPrefs: { HomeCurrency: { value: 'USD' } } },
        }),
      ],
    ],
    [
      'journal_entry',
      async ctx =>
        await objects.journal_entry?.create?.(
          ctx,
          JournalEntryCreate.parse({
            post: true,
            date: '2026-12-11',
            currency: 'USD',
            lines: [
              { ...LINE, side: 'debit' },
              { ...LINE, side: 'credit' },
            ],
          }),
          options,
        ),
      [],
    ],
  ];

describe('a create with a key', () => {
  it.each(CREATES)('sends it for a new %s', async (_type, create, reads) => {
    const { http, sent } = mockHttp(reads);
    await create(callContext(http));
    const writes = sent.filter(({ method }) => method === 'POST');
    expect(writes.map(({ query }) => query?.['requestid'])).toEqual([KEY]);
  });

  it('is offered for every type that can be created', () => {
    const keyed = Object.entries(capabilities.objects).flatMap(([type, can]) =>
      can.createKeySeconds === undefined ? [] : [type],
    );
    // tax-write.test.ts has the key of a tax rate, which is made in several calls.
    const tested = [...CREATES.map(([type]) => type), 'tax_rate'];
    expect(new Set(keyed)).toEqual(new Set(tested));
  });
});

// The first payment lowered what the invoice owes, so the same create looks like too much.
describe('a payment sent again after its answer was lost', () => {
  const PAID_UP = record('Invoice', { Balance: 0 });
  const SAVED = record('Payment', {
    Id: '140',
    TxnDate: '2026-12-11',
    CurrencyRef: { value: 'USD' },
    CustomerRef: { value: '58' },
    TotalAmt: 1,
    UnappliedAmt: 0,
    Line: [{ Amount: 1, LinkedTxn: [{ TxnId: '130', TxnType: 'Invoice' }] }],
    MetaData: {
      CreateTime: '2026-12-19T10:25:02-08:00',
      LastUpdatedTime: '2026-12-19T10:25:02-08:00',
    },
  });
  const MISSING = reply(
    {
      Fault: {
        Error: [
          {
            Message:
              'Required param missing, need to supply the required value',
            Detail: 'Required parameter CustomerRef is missing in the request',
            code: '2020',
          },
        ],
        type: 'ValidationFault',
      },
    },
    400,
  );
  const pay = async (answer: HttpResponse) => {
    const { http, sent } = mockHttp([PAID_UP, answer]);
    const result = await objects.payment?.create?.(
      callContext(http),
      PAYMENT,
      options,
    );
    return { result, asked: sent[1] };
  };

  it('gives the payment the key made, and asks for it with an empty body', async () => {
    const { result, asked } = await pay(SAVED);
    expect(result).toMatchObject({ ok: true, value: { id: '140' } });
    expect(asked).toMatchObject({
      query: { requestid: KEY },
      body: { value: {} },
    });
  });

  it('is refused when the key made none', async () => {
    const { result } = await pay(MISSING);
    expect(result).toMatchObject({
      error: { code: 'rejected', reason: 'over_allocated' },
    });
  });

  // To say "refused" here would make the host take a new key, and pay twice.
  it('passes on that the answer is not known', async () => {
    const { result } = await pay(reply({}, 503));
    expect(result).toMatchObject({ error: { code: 'unavailable' } });
  });
});
