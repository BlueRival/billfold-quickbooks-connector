import { NewAttachment, RemoteId } from '@billfold/server';
import type { HttpResponse, JsonValue } from '@billfold/server/connector';
import { describe, expect, it } from 'vitest';
import { attachmentsOf, under, underPrefix } from '../src/v3-75/attachments';
import { callContext, mockHttp, reply, SETTINGS } from './mock';

// Shaped as the US sandbox answered on 2026-12-28, with invented names.
const BASE = 'https://sandbox-quickbooks.api.intuit.com/v3/company/4620816365';
const URL = 'https://files.example.com/documents/5001?key=example';
const INVOICE = { EntityRef: { type: 'Invoice', value: '95' } };
const BILL = { EntityRef: { type: 'Bill', value: '7' }, IncludeOnSend: true };

const record = (fields: Readonly<Record<string, JsonValue>> = {}) => ({
  Id: '5001',
  SyncToken: '3',
  FileName: 'receipt.pdf',
  ContentType: 'application/pdf',
  Size: 12,
  TempDownloadUri: URL,
  AttachableRef: [INVOICE],
  ...fields,
});
const one = (fields: Readonly<Record<string, JsonValue>> = {}) =>
  reply({ Attachable: record(fields) });
const page = (...all: readonly JsonValue[]) =>
  reply({ QueryResponse: all.length === 0 ? {} : { Attachable: all } });
const fault = (code: string) => ({
  Fault: { Error: [{ code, Message: 'No' }], type: 'ValidationFault' },
});
const GONE = reply(fault('610'), 400);
const missing = { ok: false, error: { code: 'not_found' } };

const files = attachmentsOf(SETTINGS, under('Invoice'));
const target = {
  recordId: RemoteId.parse('95'),
  attachmentId: RemoteId.parse('5001'),
};

const list = async (
  answers: readonly HttpResponse[],
  query: { readonly cursor?: string } = {},
) => {
  const { http, sent } = mockHttp(answers);
  const found = await files.list(callContext(http), target.recordId, query);
  return { found, sent };
};
const add = async (name: string, ...answers: readonly HttpResponse[]) => {
  const { http, sent } = mockHttp(answers);
  const file = NewAttachment.parse({
    name,
    contentType: 'application/pdf',
    content: 'aGVsbG8=',
  });
  const made = await files.add(callContext(http), target.recordId, file);
  return { made, sent };
};
const uploaded = (answer: JsonValue) => reply({ AttachableResponse: [answer] });
const remove = async (...answers: readonly HttpResponse[]) => {
  const { http, sent } = mockHttp(answers);
  const done = await files.remove(callContext(http), target);
  return { done, sent };
};
const download = async (...answers: readonly HttpResponse[]) => {
  const { http, sent } = mockHttp(answers);
  return { found: await files.download(callContext(http), target), sent };
};

describe('the list of the files of a record', () => {
  it('has the files and leaves out a note without one', async () => {
    const { Id, SyncToken, AttachableRef } = record();
    const { found, sent } = await list([
      page(
        record(),
        { Id, SyncToken, AttachableRef, Note: 'A note' },
        { Id: '5002', SyncToken, FileName: 'a.txt', ContentType: '' },
      ),
    ]);
    expect(found).toStrictEqual({
      ok: true,
      value: {
        items: [
          {
            id: '5001',
            name: 'receipt.pdf',
            contentType: 'application/pdf',
            size: 12,
          },
          { id: '5002', name: 'a.txt' },
        ],
      },
    });
    expect(sent[0]?.query?.['query']).toBe(
      "select * from Attachable where AttachableRef.EntityRef.Type = 'Invoice' and AttachableRef.EntityRef.value = '95' startposition 1 maxresults 1000",
    );
  });

  it('goes on after a full page', async () => {
    const full = page(...Array.from({ length: 1000 }, () => record()));
    const first = await list([full]);
    const cursor = first.found.ok ? first.found.value.nextCursor : undefined;
    const second = await list([page()], { cursor: cursor ?? '' });
    expect(second.found).toEqual({ ok: true, value: { items: [] } });
    expect(second.sent).toHaveLength(1);
    expect(second.sent[0]?.query?.['query']).toContain('startposition 1001 ');
  });

  it('tells a record without files from one that is not there', async () => {
    const empty = await list([page(), reply({ Invoice: { Id: '95' } })]);
    expect(empty.found).toEqual({ ok: true, value: { items: [] } });
    expect(empty.sent[1]?.url).toBe(`${BASE}/invoice/95`);
    expect((await list([page(), GONE])).found).toMatchObject(missing);
  });

  it('gives a failure and refuses a cursor that is not its own', async () => {
    const denied = { ok: false, error: { code: 'permission_denied' } };
    expect((await list([reply({}, 403)])).found).toMatchObject(denied);
    const { found, sent } = await list([], { cursor: 'x' });
    expect(found.ok).toBe(false);
    expect(sent).toEqual([]);
  });
});

describe('a new file', () => {
  it('is sent with the record that it is for, and never twice', async () => {
    const { made, sent } = await add(
      'receipt.pdf',
      uploaded({ Attachable: record() }),
    );
    expect(made).toMatchObject({ ok: true, value: { id: '5001', size: 12 } });
    expect(sent).toMatchObject([
      {
        method: 'POST',
        url: `${BASE}/upload`,
        retrySafe: false,
        body: {
          kind: 'multipart',
          parts: [
            {
              name: 'file_metadata_0',
              value: {
                text: '{"AttachableRef":[{"EntityRef":{"type":"Invoice","value":"95"}}],"FileName":"receipt.pdf","ContentType":"application/pdf"}',
              },
            },
            {
              name: 'file_content_0',
              contentType: 'application/pdf',
              value: { base64: 'aGVsbG8=' },
            },
          ],
        },
      },
    ]);
    expect(sent[0]?.query).not.toHaveProperty('requestid');
  });

  it.each([
    ['610', { code: 'not_found' }],
    ['6000', { code: 'rejected' }],
    ['6041', { code: 'rejected', issues: [{ path: 'file.name' }] }],
    ['10000', { code: 'internal' }],
  ])('refused under status 200 with fault %s fails', async (code, error) => {
    const { made } = await add('receipt.zip', uploaded(fault(code)));
    expect(made).toMatchObject({ ok: false, error });
  });

  it('fails when the answer has no file, or a status of failure', async () => {
    const invalid = { ok: false, error: { code: 'response_invalid' } };
    expect(
      (await add('a.pdf', reply({ AttachableResponse: [] }))).made,
    ).toMatchObject(invalid);
    expect((await add('a.pdf', reply('', 403))).made).toMatchObject({
      error: { code: 'permission_denied' },
    });
  });

  // The longest names that the sandbox took have 955, 97 and 48 of these beside the ending.
  it.each([
    ['n', 955],
    ['\u00E9', 95],
    ['\u4E2D', 47],
    ['\u{1F600}', 47],
  ])('can have a name with %s %i times and no more', async (one_, most) => {
    const answer = uploaded({ Attachable: record() });
    expect((await add(`${one_.repeat(most)}.pdf`, answer)).made.ok).toBe(true);
    const { made, sent } = await add(`${one_.repeat(most + 1)}.pdf`, answer);
    expect(made).toMatchObject({
      error: { code: 'rejected', issues: [{ path: 'file.name' }] },
    });
    expect(sent).toEqual([]);
  });
});

describe('the content of a file', () => {
  it('comes from its own address, which gets no token', async () => {
    const { found, sent } = await download(one(), {
      ...reply('hello'),
      bodyBase64: 'aGVsbG8=',
    });
    expect(found).toEqual({
      ok: true,
      value: { content: 'aGVsbG8=', contentType: 'application/pdf' },
    });
    expect(sent.map(({ url }) => url)).toEqual([
      `${BASE}/attachable/5001`,
      URL,
    ]);
    expect(sent[1]).toMatchObject({ auth: 'none', wantsBytes: true });
  });

  it('fails without an address, and when the address does', async () => {
    const { TempDownloadUri: _url, ...without } = record();
    const invalid = { error: { code: 'response_invalid' } };
    const none = reply({ Attachable: without });
    expect((await download(none)).found).toMatchObject(invalid);
    expect((await download(one(), reply('hello'))).found).toMatchObject(
      invalid,
    );
    expect((await download(one(), reply('', 404))).found).toMatchObject(
      missing,
    );
  });
});

describe('a removed file', () => {
  it('is deleted when it is on no other record', async () => {
    const { done, sent } = await remove(one(), one({ status: 'Deleted' }));
    expect(done).toEqual({ ok: true, value: undefined });
    expect(sent[1]).toMatchObject({
      url: `${BASE}/attachable`,
      query: { operation: 'delete' },
      body: { value: { Id: '5001', SyncToken: '3' } },
    });
  });

  it('stays on the other records', async () => {
    const both = one({ AttachableRef: [INVOICE, BILL] });
    const { done, sent } = await remove(both, one({ AttachableRef: [BILL] }));
    expect(done).toEqual({ ok: true, value: undefined });
    expect(sent[1]?.query).not.toHaveProperty('operation');
    expect(sent[1]?.body).toEqual({
      kind: 'json',
      value: {
        Id: '5001',
        SyncToken: '3',
        sparse: true,
        AttachableRef: [BILL],
      },
    });
    const stale = await remove(both, reply(fault('5010'), 400));
    expect(stale.done).toMatchObject({ error: { code: 'conflict' } });
  });

  it.each([
    ['on another record', one({ AttachableRef: [BILL] })],
    ['on no record', one({ AttachableRef: [] })],
    [
      'of another type with the same id',
      one({ AttachableRef: [{ EntityRef: { type: 'Bill', value: '95' } }] }),
    ],
    ['that is gone', GONE],
  ])('%s is not found and nothing is changed', async (_name, answer) => {
    const { done, sent } = await remove(answer);
    expect(done).toMatchObject(missing);
    expect(sent).toHaveLength(1);
  });
});

describe('the record that an id names', () => {
  it.each(['vendor:58', 'purchase:58', "vendor:5'8", '58', 'vendor:'])(
    '%s is found only under a prefix of its type',
    async id => {
      const contacts = attachmentsOf(
        SETTINGS,
        underPrefix({ customer: 'Customer', vendor: 'Vendor' }),
      );
      const { http, sent } = mockHttp([page(record())]);
      const ctx = callContext(http);
      const recordId = RemoteId.parse(id);
      const found = await contacts.list(ctx, recordId, {});
      expect(found.ok).toBe(id === 'vendor:58');
      expect(sent).toHaveLength(found.ok ? 1 : 0);
    },
  );

  it('sends nothing for an id that is not of QuickBooks', async () => {
    const { http, sent } = mockHttp([]);
    const ctx = callContext(http);
    const other = RemoteId.parse("1' or");
    const file = NewAttachment.parse({
      name: 'a.pdf',
      contentType: 'application/pdf',
      content: 'aGVsbG8=',
    });
    expect(await files.add(ctx, other, file)).toMatchObject(missing);
    for (const wrong of [
      { ...target, recordId: other },
      { ...target, attachmentId: other },
    ]) {
      expect(await files.download(ctx, wrong)).toMatchObject(missing);
      expect(await files.remove(ctx, wrong)).toMatchObject(missing);
    }
    expect(sent).toEqual([]);
  });
});
