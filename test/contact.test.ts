import { CurrencyCode, RemoteId } from '@billfold/server';
import type {
  ContactCreate,
  ContactUpdate,
  ListQuery,
  UpdateOptions,
} from '@billfold/server';
import { encodeCursor } from '@billfold/server/connector';
import type {
  HttpClient,
  HttpRequest,
  JsonValue,
} from '@billfold/server/connector';
import { describe, expect, it } from 'vitest';
import { adapterOf } from '../../../connectors/quickbooks/src/v3-75';
import { callContext, mockHttp, reply, SETTINGS } from './mock';

const BASE = 'https://sandbox-quickbooks.api.intuit.com/v3/company/4620816365';
const contacts = adapterOf(SETTINGS).objects.contact ?? {};

const list = async (http: HttpClient, query: ListQuery) => {
  if (contacts.list === undefined) {
    throw new Error('The adapter has no list of contacts.');
  }
  return await contacts.list(callContext(http), query);
};

const get = async (http: HttpClient, id: string) => {
  if (contacts.get === undefined) {
    throw new Error('The adapter has no read of a contact.');
  }
  return await contacts.get(callContext(http), RemoteId.parse(id));
};

const META = {
  CreateTime: '2026-11-13T10:25:02-08:00',
  LastUpdatedTime: '2026-11-14T09:00:00-08:00',
};
const ADDRESS = {
  Id: '2',
  Line1: '12 Oak Street',
  Line2: 'Suite 4',
  City: 'Springfield',
  CountrySubDivisionCode: 'CA',
  PostalCode: '94000',
  Country: 'US',
  Lat: '37.0',
  Long: '-122.0',
};
// The fields as the sandbox returned them on 2026-12-20, with invented names.
const CUSTOMER = {
  Id: '3',
  SyncToken: '1',
  DisplayName: 'Ada Bakery',
  GivenName: 'Ada',
  FamilyName: 'Stone',
  CompanyName: 'Ada Bakery Inc',
  PrimaryEmailAddr: { Address: 'ada@example.com' },
  PrimaryPhone: { FreeFormNumber: '(555) 555-0101' },
  WebAddr: { URI: 'https://example.com' },
  BillAddr: ADDRESS,
  ShipAddr: { Id: '3', Line1: '1 Mill Road', Country: 'United States' },
  CurrencyRef: { value: 'USD', name: 'United States Dollar' },
  Active: true,
  Taxable: true,
  Balance: 0,
  MetaData: META,
};
const VENDOR = {
  Id: '3',
  SyncToken: '0',
  DisplayName: 'Mill Supply',
  Active: false,
  Vendor1099: false,
  MetaData: META,
};
const found = (
  entity: string,
  ...records: readonly JsonValue[]
): JsonValue => ({
  QueryResponse: {
    [entity]: records,
    startPosition: 1,
    maxResults: records.length,
  },
  time: 'x',
});
/** The query of the page after this one. */
const after = (page: Awaited<ReturnType<typeof list>>): ListQuery =>
  page.ok && page.value.nextCursor !== undefined
    ? { cursor: page.value.nextCursor }
    : {};
const statementsOf = (sent: ReturnType<typeof mockHttp>['sent']) =>
  sent.map(({ query }) => query?.['query']);

describe('the contacts of QuickBooks v3-75', () => {
  it('maps a customer and a vendor with ids that cannot collide', async () => {
    const { http } = mockHttp([
      reply(found('Customer', CUSTOMER)),
      reply(found('Vendor', VENDOR)),
    ]);
    const first = await list(http, {});
    const second = await list(http, after(first));
    expect([first, second].map(page => page.ok && page.value.items)).toEqual([
      [
        {
          id: 'customer:3',
          version: '1',
          createdAt: '2026-11-13T18:25:02.000Z',
          updatedAt: '2026-11-14T17:00:00.000Z',
          status: 'active',
          name: 'Ada Bakery',
          isCustomer: true,
          isVendor: false,
          companyName: 'Ada Bakery Inc',
          firstName: 'Ada',
          lastName: 'Stone',
          email: 'ada@example.com',
          phone: '(555) 555-0101',
          website: 'https://example.com',
          currency: 'USD',
          addresses: [
            {
              kind: 'billing',
              line1: '12 Oak Street',
              line2: 'Suite 4',
              city: 'Springfield',
              region: 'CA',
              postalCode: '94000',
              country: 'US',
              countryCode: 'US',
            },
            {
              kind: 'shipping',
              line1: '1 Mill Road',
              country: 'United States',
            },
          ],
        },
      ],
      [
        {
          id: 'vendor:3',
          version: '0',
          createdAt: '2026-11-13T18:25:02.000Z',
          updatedAt: '2026-11-14T17:00:00.000Z',
          status: 'archived',
          name: 'Mill Supply',
          isCustomer: false,
          isVendor: true,
          addresses: [],
        },
      ],
    ]);
  });

  it('lists customers to the end, then vendors from the start', async () => {
    const { http, sent } = mockHttp([
      reply(found('Customer', CUSTOMER, CUSTOMER)),
      reply(found('Customer')),
      reply(found('Vendor')),
    ]);
    const query = { pageSize: 2, includeArchived: true };
    const first = await list(http, query);
    const second = await list(http, {
      ...query,
      ...after(first),
    });
    const third = await list(http, {
      ...query,
      ...after(second),
    });
    expect(statementsOf(sent)).toEqual([
      'select * from Customer where Active in (true, false) startposition 1 maxresults 2',
      'select * from Customer where Active in (true, false) startposition 3 maxresults 2',
      'select * from Vendor where Active in (true, false) startposition 1 maxresults 2',
    ]);
    expect(third.ok && third.value).toEqual({ items: [] });
  });

  it('refuses a cursor past the last kind of contact', async () => {
    const { http, sent } = mockHttp([]);
    const cursor = encodeCursor({ v: 1, part: 2, position: 1 });
    const result = await list(http, { cursor });
    expect([result.ok || result.error.code, sent]).toEqual([
      'cursor_expired',
      [],
    ]);
  });

  it.each([
    ['customer:3', 'customer/3', { Customer: CUSTOMER }, true],
    ['vendor:3', 'vendor/3', { Vendor: VENDOR }, false],
  ])('reads %s from %s', async (id, path, body, isCustomer) => {
    const { http, sent } = mockHttp([reply({ ...body, time: 'x' })]);
    const result = await get(http, id);
    expect(sent.map(({ url }) => url)).toEqual([`${BASE}/${path}`]);
    expect(result.ok && [result.value.id, result.value.isCustomer]).toEqual([
      id,
      isCustomer,
    ]);
  });

  it.each(['3', 'employee:3', 'customer:', 'customer:3:4'])(
    'answers not_found for the id %s without asking QuickBooks',
    async id => {
      const { http, sent } = mockHttp([]);
      const result = await get(http, id);
      expect([result.ok || result.error.code, sent]).toEqual(['not_found', []]);
    },
  );

  it('hands on a failure of a read or a list', async () => {
    const fault = {
      Fault: { Error: [{ code: '610' }], type: 'ValidationFault' },
    };
    const { http } = mockHttp([reply(fault, 400), reply(fault, 400)]);
    const read = await get(http, 'vendor:9');
    const listed = await list(http, {});
    expect([read, listed].map(one => one.ok || one.error.code)).toEqual([
      'not_found',
      'not_found',
    ]);
  });

  it('refuses a record it cannot map', async () => {
    const record = { ...CUSTOMER, CurrencyRef: { value: 'dollars' } };
    const { http } = mockHttp([
      reply(found('Customer', record)),
      reply({ Customer: record, time: 'x' }),
    ]);
    const listed = await list(http, {});
    const read = await get(http, 'customer:3');
    expect([listed, read].map(one => one.ok || one.error.code)).toEqual([
      'response_invalid',
      'response_invalid',
    ]);
  });
});

const create = async (http: HttpClient, input: ContactCreate) => {
  if (contacts.create === undefined) {
    throw new Error('The adapter has no create of a contact.');
  }
  return await contacts.create(callContext(http), input);
};

const update = async (
  http: HttpClient,
  id: string,
  changes: ContactUpdate,
  options: UpdateOptions = {},
) => {
  if (contacts.update === undefined) {
    throw new Error('The adapter has no update of a contact.');
  }
  return await contacts.update(
    callContext(http),
    RemoteId.parse(id),
    changes,
    options,
  );
};

const bodies = (sent: readonly HttpRequest[]) =>
  sent.map(({ body }) => body?.kind === 'json' && body.value);
const lines = (sent: readonly HttpRequest[]) =>
  sent.map(({ method, url, operation }) => `${method} ${url} ${operation}`);
const CUSTOMER_ROLE = { isCustomer: true, isVendor: false } as const;
const VENDOR_ROLE = {
  isCustomer: false,
  isVendor: true,
  addresses: [],
} as const;
const savedCustomer = reply({ Customer: CUSTOMER, time: 'x' });
const savedVendor = reply({ Vendor: VENDOR, time: 'x' });
const STREET = { kind: 'billing', line1: '12 Oak Street' } as const;

describe('writes of QuickBooks Online contacts', () => {
  it('creates a customer with every field it can write', async () => {
    const { http, sent } = mockHttp([savedCustomer]);
    const result = await create(http, {
      ...CUSTOMER_ROLE,
      name: 'Ada Bakery',
      companyName: 'Ada Bakery Inc',
      firstName: 'Ada',
      lastName: 'Stone',
      email: 'ada@example.com',
      phone: '555-0101',
      website: 'https://example.com',
      currency: CurrencyCode.parse('EUR'),
      addresses: [
        {
          kind: 'billing',
          line1: '12 Oak Street',
          line2: 'Suite 4',
          line3: 'Floor 2',
          city: 'Springfield',
          region: 'CA',
          postalCode: '94000',
          country: 'USA',
        },
        { kind: 'shipping', line1: '1 Mill Road' },
      ],
    });
    expect(lines(sent)).toEqual([`POST ${BASE}/customer customer.create`]);
    expect(sent.map(({ retrySafe }) => retrySafe)).toEqual([true]);
    expect(bodies(sent)).toEqual([
      {
        DisplayName: 'Ada Bakery',
        CompanyName: 'Ada Bakery Inc',
        GivenName: 'Ada',
        FamilyName: 'Stone',
        PrimaryEmailAddr: { Address: 'ada@example.com' },
        PrimaryPhone: { FreeFormNumber: '555-0101' },
        WebAddr: { URI: 'https://example.com' },
        CurrencyRef: { value: 'EUR' },
        BillAddr: {
          Line1: '12 Oak Street',
          Line2: 'Suite 4',
          Line3: 'Floor 2',
          City: 'Springfield',
          CountrySubDivisionCode: 'CA',
          PostalCode: '94000',
          Country: 'USA',
        },
        ShipAddr: { Line1: '1 Mill Road' },
      },
    ]);
    expect(result.ok && result.value.id).toBe('customer:3');
  });

  it('creates a vendor as a vendor, with its account number', async () => {
    const { http, sent } = mockHttp([
      reply({ Vendor: { ...VENDOR, AcctNum: '1345' }, time: 'x' }),
    ]);
    const result = await create(http, {
      ...VENDOR_ROLE,
      name: 'Mill Supply',
      accountNumber: '1345',
      addresses: [STREET],
    });
    expect(lines(sent)).toEqual([`POST ${BASE}/vendor vendor.create`]);
    expect(bodies(sent)).toEqual([
      {
        DisplayName: 'Mill Supply',
        AcctNum: '1345',
        BillAddr: { Line1: '12 Oak Street' },
      },
    ]);
    expect(result.ok && [result.value.id, result.value.accountNumber]).toEqual([
      'vendor:3',
      '1345',
    ]);
  });

  it('refuses the account number of a customer, and sends nothing', async () => {
    const { http, sent } = mockHttp([]);
    const result = await update(http, 'customer:3', { accountNumber: '1345' });
    expect(result.ok || [result.error.code, result.error.issues]).toEqual([
      'unsupported',
      [
        {
          path: 'accountNumber',
          message: 'This connection cannot write this value.',
        },
      ],
    ]);
    expect(sent).toEqual([]);
  });

  it.each([
    ['a shipping address of a vendor', VENDOR_ROLE, 'shipping'],
    ['a second billing address', CUSTOMER_ROLE, 'billing'],
  ] as const)('refuses %s, and sends nothing', async (_, role, kind) => {
    const { http, sent } = mockHttp([]);
    const result = await create(http, {
      ...role,
      name: 'Mill Supply',
      addresses: [STREET, { kind, line1: '1 Mill Road' }],
    });
    expect(result.ok || [result.error.code, result.error.issues]).toEqual([
      'unsupported',
      [
        {
          path: 'addresses.1.kind',
          message: 'This connection cannot write this value.',
        },
      ],
    ]);
    expect(sent).toEqual([]);
  });

  it('changes only the fields given, at the version given', async () => {
    const { http, sent } = mockHttp([savedCustomer]);
    const result = await update(
      http,
      'customer:3',
      { name: 'Ada Bakers', email: 'hi@example.com' },
      { expectedVersion: '1' },
    );
    expect(lines(sent)).toEqual([`POST ${BASE}/customer customer.update`]);
    expect(bodies(sent)).toEqual([
      {
        Id: '3',
        SyncToken: '1',
        sparse: true,
        DisplayName: 'Ada Bakers',
        PrimaryEmailAddr: { Address: 'hi@example.com' },
      },
    ]);
    expect(result.ok && result.value.version).toBe('1');
  });

  it('archives a contact by sending Active false', async () => {
    const { http, sent } = mockHttp([savedCustomer]);
    await update(
      http,
      'customer:3',
      { status: 'archived' },
      { expectedVersion: '1' },
    );
    expect(bodies(sent)).toEqual([
      { Id: '3', SyncToken: '1', sparse: true, Active: false },
    ]);
  });

  it.each([
    ['vendor', savedVendor, '0'],
    ['customer', savedCustomer, '1'],
  ] as const)(
    'reads the latest version of a %s first when none is given',
    async (role, saved, version) => {
      const { http, sent } = mockHttp([saved, saved]);
      await update(http, `${role}:3`, { companyName: 'Mill Co' });
      expect(lines(sent)).toEqual([
        `GET ${BASE}/${role}/3 ${role}.update`,
        `POST ${BASE}/${role} ${role}.update`,
      ]);
      expect(bodies(sent)[1]).toEqual({
        Id: '3',
        SyncToken: version,
        sparse: true,
        CompanyName: 'Mill Co',
      });
    },
  );

  it('answers not found for an id of no role, and sends nothing', async () => {
    const { http, sent } = mockHttp([]);
    const result = await update(http, 'employee:3', { name: 'Ada' });
    expect([result.ok || result.error.code, sent.length]).toEqual([
      'not_found',
      0,
    ]);
  });
});

describe('the field a refused contact write names', () => {
  it.each([
    ['DisplayName', 'name'],
    ['CompanyName', 'companyName'],
    ['GivenName', 'firstName'],
    ['FamilyName', 'lastName'],
    ['PrimaryEmailAddr', 'email'],
    ['PrimaryPhone', 'phone'],
    ['WebAddr', 'website'],
    ['AcctNum', 'accountNumber'],
  ])('reads element %s as %s', async (element, path) => {
    const refused = { Fault: { Error: [{ code: '2210', element }] } };
    const { http } = mockHttp([reply(refused, 400), reply(refused, 400)]);
    const results = [
      await create(http, {
        name: 'Ada',
        isCustomer: false,
        isVendor: true,
        addresses: [],
      }),
      await update(http, 'vendor:5', { name: 'Ada' }, { expectedVersion: '1' }),
    ];
    expect(
      results.map(one => one.ok || one.error.issues?.map(i => i.path)),
    ).toEqual([[path], [path]]);
  });
});
