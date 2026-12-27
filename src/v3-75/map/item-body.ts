// The unified fields of an item to the body of a write, and what QuickBooks would lose of them.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/item
// Sandbox calls in the US and the UK, 2026-12-26. None of these is an error there:
// - A colon in the name of a new item makes the part after it the name, under another item.
// - An item with no income account keeps no price and no description of its own.
// - A cost with no expense account gets an account that QuickBooks picks.
// - A Description or a PurchaseDesc that is sent empty stays as it was. An empty Sku is cleared.
// - A price is rounded to 7 decimal places.

import type { ItemType, ItemUpdate } from '@billfold/server';
import type { JsonValue } from '@billfold/server/connector';
import type { Body } from '../writes';
import { activeOf } from './common';
import type { Issue } from './common';

const SENT_TYPES: Readonly<Record<ItemType, string>> = {
  inventory: 'Inventory',
  non_inventory: 'NonInventory',
  service: 'Service',
};

/** The unified path of each field an item write sends, by its QuickBooks name. */
export const ITEM_FIELDS: ReadonlyMap<string, string> = new Map([
  ['Name', 'name'],
  ['Sku', 'code'],
  ['Description', 'description'],
  ['Type', 'type'],
  ['Active', 'status'],
  ['UnitPrice', 'sales.unitPrice'],
  ['PurchaseCost', 'purchase.unitPrice'],
  ['PurchaseDesc', 'purchase.description'],
]);

const numberOf = (text: string | undefined): number | undefined =>
  text === undefined ? undefined : Number(text);

/** The fields that have a value. */
const given = (fields: Readonly<Record<string, JsonValue | undefined>>): Body =>
  Object.fromEntries(
    Object.entries(fields).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, value]],
    ),
  );

const refOf = (id: string | undefined): Body | undefined =>
  id === undefined ? undefined : { value: id };

/** The fields given, under their QuickBooks names. */
export function itemBody({
  name,
  code,
  description,
  type,
  status,
  sales = {},
  purchase = {},
}: ItemUpdate): Body {
  const fields = {
    Name: name,
    Sku: code,
    Description: description,
    Type: type === undefined ? undefined : SENT_TYPES[type],
    UnitPrice: numberOf(sales.unitPrice),
    IncomeAccountRef: refOf(sales.accountId),
    SalesTaxCodeRef: refOf(sales.taxRateId),
    PurchaseCost: numberOf(purchase.unitPrice),
    ExpenseAccountRef: refOf(purchase.accountId),
    PurchaseTaxCodeRef: refOf(purchase.taxRateId),
    PurchaseDesc: purchase.description,
  };
  return { ...activeOf(status), ...given(fields) };
}

/** Whether an item is sold and whether it is bought, which is whether it has the account. */
export interface Sides {
  readonly isSold: boolean;
  readonly isBought: boolean;
}

/** What a side of an item would lose without its account. */
const unsoldOf = ({ description, sales }: ItemUpdate): readonly Issue[] => [
  ...(sales === undefined
    ? []
    : [
        {
          path: 'sales.accountId',
          message: 'An item that is sold needs an account for its sales.',
        },
      ]),
  ...(description === undefined
    ? []
    : [
        {
          path: 'description',
          message:
            'An item that is only bought has no description of its own. Use the one of its purchase.',
        },
      ]),
];
const unboughtOf = ({ purchase }: ItemUpdate): readonly Issue[] =>
  purchase === undefined
    ? []
    : [
        {
          path: 'purchase.accountId',
          message: 'An item that is bought needs an account for its purchases.',
        },
      ];

/** What QuickBooks would lose of these fields, of an item that has these sides once it is written. */
export function lostOf(
  input: ItemUpdate,
  { isSold, isBought }: Sides,
): readonly Issue[] {
  if (!isSold && !isBought) {
    const message = 'An item needs an account for its sales or its purchases.';
    return [{ path: 'sales.accountId', message }];
  }
  return [
    ...(/[:\t\n\r]/u.test(input.name ?? '')
      ? [
          {
            path: 'name',
            message: 'A name cannot have a colon, a tab or a line break.',
          },
        ]
      : []),
    ...(isSold ? [] : unsoldOf(input)),
    ...(isBought ? [] : unboughtOf(input)),
  ];
}

/** The descriptions that a change would remove, which QuickBooks does not do. */
export const removedOf = ({
  description,
  purchase,
}: ItemUpdate): readonly Issue[] =>
  [
    { path: 'description', text: description },
    { path: 'purchase.description', text: purchase?.description },
  ]
    .filter(({ text }) => text === '')
    .map(({ path }) => ({
      path,
      message: 'A description can be replaced, not removed.',
    }));
