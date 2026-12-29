// The exchange rate of a new record: asked for when it is needed, and never saved as 1 by default.

import { describe, expect, it } from 'vitest';
import { classify } from '../src/v3-75/classify';
import type { Body } from '../src/v3-75/request';
import { rateOf } from '../src/v3-75/rate';
import { callContext, mockHttp, reply, SETTINGS } from './mock';

const SALE = { TxnDate: '2026-12-03', CurrencyRef: { value: 'USD' } };

async function rate(body: Body, answer = reply({}, 599)) {
  const { http, rates } = mockHttp([], classify, answer);
  const asked = { body, operation: 'invoice.create' };
  const result = await rateOf(callContext(http), SETTINGS, asked);
  return { result, rates };
}

describe('the exchange rate of a new record', () => {
  it('is the one that QuickBooks has for the day', async () => {
    const answer = reply({ ExchangeRate: { Rate: 1.426106 } });
    const { result, rates } = await rate(SALE, answer);
    expect(result).toEqual({ ok: true, value: { ExchangeRate: 1.426106 } });
    expect(rates).toMatchObject([
      { query: { sourcecurrencycode: 'USD', asofdate: '2026-12-03' } },
    ]);
  });

  it('is left out in the home currency', async () => {
    const { result } = await rate(SALE, reply({ ExchangeRate: { Rate: 1 } }));
    expect(result).toEqual({ ok: true, value: {} });
  });

  it('is asked of the host when QuickBooks has none', async () => {
    const { result } = await rate(SALE, reply({ ExchangeRate: {} }));
    expect(result).toMatchObject({
      error: { code: 'validation_failed', issues: [{ path: 'exchangeRate' }] },
    });
  });

  it.each([
    ['a record that has one', { ...SALE, ExchangeRate: 1.5 }],
    ['a contact, which has no date', { CurrencyRef: { value: 'USD' } }],
    ['a record without a currency', { TxnDate: '2026-12-03' }],
  ])('is not looked up for %s', async (_what, body) => {
    const { result, rates } = await rate(body);
    expect(result).toEqual({ ok: true, value: {} });
    expect(rates).toEqual([]);
  });

  it('passes on the failure to read it', async () => {
    const { result } = await rate(SALE);
    expect(result).toMatchObject({ error: { code: 'unavailable' } });
  });
});
