import { createHmac } from 'node:crypto';
import { readWebhook } from '@billfold/server';
import { describe, expect, it } from 'vitest';
import { quickbooks } from '../src';
import { SETTINGS } from './mock';

const SECRET = 'webhook-key';
const OPTIONS = SETTINGS;

const event = (type: string, company = 'c1') => ({
  specversion: '1.0',
  id: 'e1',
  source: 'intuit.a1',
  type,
  time: '2026-12-01T10:00:00Z',
  intuitentityid: '7',
  intuitaccountid: company,
});
const bodyOf = (events: readonly Readonly<Record<string, string>>[]) =>
  JSON.stringify(events);

/** Reads a body that is signed with a key. */
const read = async (body: string, key = SECRET) =>
  await readWebhook({
    connector: quickbooks,
    options: OPTIONS,
    secret: SECRET,
    headers: {
      'intuit-signature': createHmac('sha256', key)
        .update(body)
        .digest('base64'),
    },
    body,
  });

describe('webhooks', () => {
  it('says which types of records changed in each company', async () => {
    const body = bodyOf([
      event('qbo.vendor.updated.v1'),
      event('qbo.customer.merged.v1'),
      event('qbo.invoice.voided.v1', 'c2'),
      event('qbo.timeactivity.created.v1'),
    ]);
    expect(await read(body)).toEqual({
      ok: true,
      value: {
        reply: { status: 200, body: '' },
        changes: [
          { companyId: 'c1', types: ['contact'] },
          { companyId: 'c2', types: ['invoice'] },
        ],
      },
    });
  });

  it('refuses one that is signed with another key', async () => {
    expect(await read(bodyOf([]), 'another')).toMatchObject({
      value: { reply: { status: 401 }, changes: [] },
    });
  });

  it('takes one without events', async () => {
    expect(await read(bodyOf([]))).toMatchObject({
      value: { reply: { status: 200 }, changes: [] },
    });
  });

  it('says when a body has another shape', async () => {
    expect(await read('{"eventNotifications":[]}')).toMatchObject({
      error: { code: 'response_invalid' },
    });
  });

  it('reads webhooks for the types that the capabilities name', async () => {
    const events = [
      'account',
      'bill',
      'billpayment',
      'class',
      'creditmemo',
      'customer',
      'department',
      'deposit',
      'estimate',
      'invoice',
      'item',
      'journalentry',
      'payment',
      'purchase',
      'purchaseorder',
      'transfer',
      'vendor',
      'vendorcredit',
    ].map(name => event(`qbo.${name}.created.v1`));
    const found = await read(bodyOf(events));
    const types = found.ok
      ? found.value.changes.flatMap(change => change.types)
      : [];
    const configured = quickbooks.configure(OPTIONS);
    const [adapter] = configured.ok ? configured.value.adapters : [];
    const told = Object.entries(adapter?.capabilities.objects ?? {})
      .filter(([, table]) => table.webhooks === true)
      .map(([type]) => type);
    expect(new Set(types)).toEqual(new Set(told));
  });
});
