import { TaxRateCreate } from '@billfold/server';
import type { HttpResponse, JsonValue } from '@billfold/server/connector';
import { describe, expect, it } from 'vitest';
import { taxWrites } from '../src/v3-75/tax-writes';
import { callContext, mockHttp, reply, SETTINGS } from './mock';

const { create } = taxWrites(SETTINGS);

// Shaped as the sandbox answered on 2026-12-27, with invented names.
const code = (id: string, rates: readonly string[]): JsonValue => ({
  Id: id,
  SyncToken: '0',
  Name: `Code ${id}`,
  Active: true,
  Taxable: true,
  SalesTaxRateList: {
    TaxRateDetail: rates.map(value => ({
      TaxRateRef: { value },
      TaxTypeApplicable: 'TaxOnAmount',
      TaxOrder: 0,
    })),
  },
  MetaData: { CreateTime: '2026-11-13T10:25:02-08:00' },
});
const rate = (id: string, agency: string): JsonValue => ({
  Id: id,
  RateValue: 2.5,
  AgencyRef: { value: agency },
});
const answer = (query: Readonly<Record<string, JsonValue>>): HttpResponse =>
  reply({ QueryResponse: query });

const CODES = answer({
  TaxCode: [code('3', ['1']), code('4', ['1', '2']), code('NON', [])],
});
const ONE = answer({ TaxRate: [rate('1', '7')] });
const TWO = answer({ TaxRate: [rate('1', '7'), rate('2', '8')] });
const fault = (error: JsonValue): HttpResponse =>
  reply({ Fault: { Error: [error] } }, 400);
const INPUT = { name: 'City', ratePercent: '2.5', reportedLikeId: '3' };

const made = async (input: object, answers: readonly HttpResponse[]) => {
  const { http, sent } = mockHttp(answers);
  const parsed = TaxRateCreate.parse({ ...INPUT, ...input });
  const found = await create?.(callContext(http), parsed, { key: 'k-1' });
  return { found, sent };
};

describe('a new tax rate', () => {
  it('is for the agency of the rate that it is reported like', async () => {
    const { found, sent } = await made({}, [
      CODES,
      ONE,
      reply({ TaxCode: 'City', TaxCodeId: '9' }),
      answer({ TaxCode: [code('9', ['1'])] }),
      answer({}),
      ONE,
    ]);
    expect(found).toMatchObject({ value: { id: '9', ratePercent: '2.5' } });
    expect(sent[2]).toMatchObject({
      query: { requestid: 'k-1' },
      body: {
        value: {
          TaxCode: 'City',
          TaxRateDetails: [{ TaxAgencyId: '7', RateValue: '2.5' }],
        },
      },
    });
  });

  it.each([
    ['a rate that is not there', '99', [CODES]],
    ['a rate that charges nothing', 'NON', [CODES]],
    ['a rate of two agencies', '4', [CODES, TWO]],
  ])('is not made like %s', async (_, reportedLikeId, answers) => {
    const { found } = await made({ reportedLikeId }, answers);
    expect(found).toMatchObject({
      error: { code: 'rejected', issues: [{ path: 'reportedLikeId' }] },
    });
  });

  it('is refused with more decimals than QuickBooks keeps, before anything is sent', async () => {
    const { found, sent } = await made({ ratePercent: '2.123456' }, []);
    expect([found, sent]).toMatchObject([
      { error: { code: 'unsupported', issues: [{ path: 'ratePercent' }] } },
      [],
    ]);
  });

  it('says that the name is taken, or what is wrong with it', async () => {
    const taken = await made({}, [CODES, ONE, fault({ code: '6240' })]);
    expect(taken.found).toMatchObject({ error: { reason: 'duplicate_name' } });
    const element = 'TaxService.TaxCode';
    const wrong = await made({ name: 'A: B' }, [
      CODES,
      ONE,
      fault({ code: '2040', element }),
    ]);
    expect(wrong.found).toMatchObject({
      error: { code: 'rejected', issues: [{ path: 'name' }] },
    });
  });

  it.each([
    ['the codes', []],
    ['the agencies', [CODES]],
  ])('gives the error of a read of %s', async (_, before) => {
    const { found } = await made({}, [...before, reply({}, 403)]);
    expect(found).toMatchObject({ error: { code: 'permission_denied' } });
  });
});
