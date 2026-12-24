// The connector and core together, as a host uses them: a sign-in, then a read and a write
// through the handle. Everything else about the connector is tested on its own.

import { connect, finishSignIn, startSignIn } from '@billfold/server';
import { FakeClock, mockFetch } from '@billfold/server/testkit';
import type { Answer, SentRequest } from '@billfold/server/testkit';
import { expect, it } from 'vitest';
import { quickbooks } from '../src';
import { SETTINGS, START } from './mock';

const COMPANY = '4620816365';
const API = `https://sandbox-quickbooks.api.intuit.com/v3/company/${COMPANY}`;

// Each answer has the form of the sample on Intuit's page for it, with invented values.
const TIMES = {
  MetaData: {
    CreateTime: '2026-01-01T00:00:00-08:00',
    LastUpdatedTime: '2026-01-01T00:00:00-08:00',
  },
};
const ANSWERS: Readonly<Record<string, Answer>> = {
  'POST https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer': {
    body: {
      access_token: 'access-1',
      refresh_token: 'refresh-1',
      expires_in: 3600,
      x_refresh_token_expires_in: 8726400,
      token_type: 'bearer',
    },
  },
  [`GET ${API}/companyinfo/${COMPANY}`]: {
    body: {
      CompanyInfo: {
        CompanyName: 'Northwind Bakery',
        FiscalYearStartMonth: 'January',
        Country: 'US',
      },
    },
  },
  [`GET ${API}/preferences`]: {
    body: {
      Preferences: {
        AccountingInfoPrefs: {},
        CurrencyPrefs: { HomeCurrency: { value: 'USD' } },
      },
    },
  },
  [`GET ${API}/query`]: {
    body: {
      QueryResponse: {
        Account: [
          {
            Id: '1',
            SyncToken: '0',
            Name: 'Sales',
            AccountType: 'Income',
            Active: true,
            CurrencyRef: { value: 'USD' },
            ...TIMES,
          },
        ],
      },
    },
  },
  [`POST ${API}/customer`]: {
    body: {
      Customer: {
        Id: '2',
        SyncToken: '0',
        DisplayName: 'Juniper Tile Works',
        Active: true,
        CurrencyRef: { value: 'USD' },
        ...TIMES,
      },
    },
  },
};

const answer = ({ method, url }: SentRequest): Answer =>
  ANSWERS[`${method} ${url.split('?')[0] ?? ''}`] ?? { status: 404 };

it('signs in, then reads and writes through the handle', async () => {
  const { fetch, sent } = mockFetch(answer);
  const shared = {
    connector: quickbooks,
    options: SETTINGS,
    clock: new FakeClock(START),
    fetch,
  };
  const started = await startSignIn({
    ...shared,
    access: 'read_write',
    redirectUri: 'https://app.test/callback',
    state: 'state-1',
  });
  if (!started.ok) {
    throw new Error(started.error.code);
  }
  const finished = await finishSignIn({
    ...shared,
    session: started.value.session,
    callbackParams: { code: 'code-1', state: 'state-1', realmId: COMPANY },
  });
  if (!finished.ok) {
    throw new Error(finished.error.code);
  }
  const { credentials } = finished.value;
  const books = await connect({
    ...shared,
    credentials,
    companyId: COMPANY,
    updateCredentials: async refresh => await refresh(credentials),
  });
  if (!books.ok) {
    throw new Error(books.error.code);
  }

  const accounts = await books.value.accounts.list();
  expect(accounts.ok && accounts.value.items.map(({ name }) => name)).toEqual([
    'Sales',
  ]);

  const contact = await books.value.contacts.create({
    name: 'Juniper Tile Works',
    isCustomer: true,
    isVendor: false,
    addresses: [],
  });
  expect(contact.ok && contact.value.name).toBe('Juniper Tile Works');
  expect(sent.at(-1)?.headers).toMatchObject({
    authorization: 'Bearer access-1',
  });
});
