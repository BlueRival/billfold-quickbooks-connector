// Every answer of a vendor and every option of a host is input from outside. Whatever it
// holds, the connector gives a meaning or a typed error, and never throws.

import {
  assert,
  constantFrom,
  dictionary,
  integer,
  json,
  oneof,
  property,
  string,
} from 'fast-check';
import { describe, expect, it } from 'vitest';
import { quickbooks } from '../../../connectors/quickbooks/src';
import { classifyOAuth } from '../../../connectors/quickbooks/src/auth';
import { classify } from '../../../connectors/quickbooks/src/v3-75/classify';

const body = oneof(string(), json());
const status = integer({ min: 100, max: 599 });

describe.each([
  ['the Accounting API', classify],
  ['the token endpoint', classifyOAuth],
])('the meaning of any answer of %s', (_name, meaningOf) => {
  it('is ok below 400, a retry from 500, and never a throw', async () => {
    await assert(
      property(status, body, (code, bodyText) => {
        const { kind } = meaningOf({ status: code, headers: {}, bodyText });
        const expected =
          code < 400 ? ['ok'] : code >= 500 ? ['retry'] : ['error', 'retry'];
        expect(expected).toContain(kind);
      }),
    );
  });
});

describe('any options', () => {
  it('configure the connector or name what is wrong, and never throw', async () => {
    const key = constantFrom(
      'clientId',
      'clientSecret',
      'environment',
      'other',
    );
    await assert(
      property(dictionary(key, string()), options => {
        const configured = quickbooks.configure(options);
        expect(
          configured.ok || configured.error.code === 'config_invalid',
        ).toBe(true);
      }),
    );
  });
});
