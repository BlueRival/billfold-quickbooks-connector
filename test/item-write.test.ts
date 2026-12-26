import { ItemCreate, ItemUpdate, RemoteId } from '@billfold/server';
import type { HttpResponse, JsonValue } from '@billfold/server/connector';
import { describe, expect, it } from 'vitest';
import { adapterOf } from '../src/v3-75';
import { callContext, mockHttp, reply, SETTINGS } from './mock';

const items = adapterOf(SETTINGS).objects.item ?? {};

type Fields = Readonly<Record<string, JsonValue>>;

// Shaped as the sandbox answered on 2026-12-26, with invented names and amounts.
const SOLD: Fields = { IncomeAccountRef: { value: '79' } };
const BOUGHT: Fields = { ExpenseAccountRef: { value: '80' } };
const saved = (fields: Fields = SOLD) =>
  reply({
    Item: {
      Id: '19',
      SyncToken: '4',
      Name: 'Hose Repair',
      Active: true,
      Type: 'Service',
      Taxable: false,
      MetaData: {
        CreateTime: '2026-11-13T10:25:02-08:00',
        LastUpdatedTime: '2026-11-14T09:00:00-08:00',
      },
      ...fields,
    },
  });
const ACCOUNT = reply({ Account: { Id: '79', SyncToken: '0' } });
const MISSING = reply({ Fault: { Error: [{ code: '610' }] } }, 400);

/** What came of a write: the code of a refusal and where it is, and what was sent. */
const outcomeOf = async (
  answers: readonly HttpResponse[],
  write: (
    ctx: ReturnType<typeof callContext>,
  ) => ReturnType<NonNullable<typeof items.update>>,
) => {
  const { http, sent } = mockHttp(answers);
  const found = await write(callContext(http));
  const { code, issues = [] } = found.ok
    ? { code: 'ok' }
    : { issues: [], ...found.error };
  return {
    code,
    paths: issues.map(({ path }) => path),
    sent: sent.flatMap(({ body }) =>
      body?.kind === 'json' ? [body.value] : [],
    ),
    reads: sent.flatMap(({ method, url }) =>
      method === 'GET' ? [url.split('/').slice(-2).join('/')] : [],
    ),
  };
};

const create = async (input: object, answers: readonly HttpResponse[] = []) =>
  await outcomeOf(answers, async ctx => {
    if (items.create === undefined) {
      throw new Error('The adapter has no create of an item.');
    }
    const parsed = ItemCreate.parse({ name: 'A', type: 'service', ...input });
    return await items.create(ctx, parsed, {});
  });

const update = async (
  changes: object,
  answers: readonly HttpResponse[],
  options = {},
) =>
  await outcomeOf(answers, async ctx => {
    if (items.update === undefined) {
      throw new Error('The adapter has no update of an item.');
    }
    const id = RemoteId.parse('19');
    return await items.update(ctx, id, ItemUpdate.parse(changes), options);
  });

const SALES = { accountId: '79' };

describe('writes of QuickBooks Online items', () => {
  it.each([
    ['a colon in the name', { name: 'Hose:Repair', sales: SALES }, 'name'],
    ['no account', {}, 'sales.accountId'],
    [
      'a description of an item that is only bought',
      { description: 'Repair', purchase: { accountId: '80' } },
      'description',
    ],
  ])('refuses %s, which QuickBooks loses', async (_name, input, path) => {
    expect(await create(input)).toEqual({
      code: 'rejected',
      paths: [path],
      sent: [],
      reads: [],
    });
  });

  it('refuses an account or a tax rate that is not there', async () => {
    const taxed = { sales: { ...SALES, taxRateId: '99' } };
    const noAccount = await create({ sales: SALES }, [MISSING]);
    const noRate = await create(taxed, [ACCOUNT, MISSING]);
    expect(noAccount.paths).toEqual(['sales.accountId']);
    expect(noRate.paths).toEqual(['sales.taxRateId']);
    expect(noRate.reads).toEqual(['account/79', 'taxcode/99']);
    expect([...noAccount.sent, ...noRate.sent]).toEqual([]);
  });

  it('changes only what is given, on the version it read or the one expected', async () => {
    const changes = { code: '', type: 'non_inventory' };
    const answers = [saved(), saved()];
    const read = await update(changes, answers);
    const told = await update(changes, answers, { expectedVersion: '3' });
    const written = { Id: '19', sparse: true, Sku: '', Type: 'NonInventory' };
    expect(read.sent).toEqual([{ ...written, SyncToken: '4' }]);
    expect(told.sent).toEqual([{ ...written, SyncToken: '3' }]);
  });

  it.each([
    [{ purchase: { unitPrice: '3' } }, SOLD, ['purchase.accountId']],
    [{ sales: { unitPrice: '3' } }, BOUGHT, ['sales.accountId']],
    [{ description: '' }, SOLD, ['description']],
    [{ purchase: { description: '' } }, BOUGHT, ['purchase.description']],
  ])('refuses the change %j to an item with %j', async (input, item, paths) => {
    const found = await update(input, [saved(item)]);
    expect(found).toMatchObject({ code: 'rejected', paths, sent: [] });
  });

  it.each([
    [{ purchase: { accountId: '80', unitPrice: '3' } }, SOLD, BOUGHT],
    [{ sales: { accountId: '79', unitPrice: '3' } }, BOUGHT, SOLD],
  ])('adds a side with its account: %j', async (input, item, sent) => {
    const found = await update(input, [saved(item), ACCOUNT, saved(item)]);
    expect(found).toMatchObject({ code: 'ok', sent: [sent] });
  });

  it('hands on a failed read, and sends nothing more', async () => {
    const found = await update({ name: 'B' }, [MISSING]);
    expect(found).toMatchObject({ code: 'not_found', sent: [] });
  });
});
