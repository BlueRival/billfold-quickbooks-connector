// Item to the unified Item.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/item
// Inventory, NonInventory and Service have unified types. Category, Group, Bundle and the other
// types do not, and are left out like a Non-Posting account. Description is the item's own
// description and PurchaseDesc the purchase description. A unified tax rate is a tax code (see
// ./tax), so SalesTaxCodeRef and PurchaseTaxCodeRef are the item's tax rates, apart from TAX, which
// stands for the code of the document it is used on. A US item names no code: one that is not
// Taxable is sold with NON by default (sandbox, 2026-12-20: 31 of 38 lines of such items were NON).
// Its purchase side has no code. Outside the US every item has SalesTaxIncluded, Taxable is always
// false and there is no code NON, so an item has only the codes it names (sandbox companies in the UK
// and Canada, 2026-12-23). An item is bought only when it names an expense account: one with
// a cost and no expense account is fault 6000 on a bill (sandbox, 2026-12-20), so it has no
// purchase side.

import { Item as UnifiedItem } from '@billfold/server';
import type { ItemType } from '@billfold/server';
import type { Item } from '../vendor/item';
import { LEFT_OUT, decimal, present, timesOf } from './common';
import { DOCUMENT_CODE, NOT_TAXABLE } from './tax';
import type { Mapped } from './common';

const TYPES: Readonly<Partial<Record<string, ItemType>>> = {
  Inventory: 'inventory',
  NonInventory: 'non_inventory',
  Service: 'service',
};

/** The side under its name, or nothing when it has no fields. */
function side(name: string, fields: object): object {
  const filled = present(fields);
  return Object.keys(filled).length === 0 ? {} : { [name]: filled };
}

/** The tax code an item names, apart from the code of the document. */
function codeOf(ref: Item['SalesTaxCodeRef']): string | undefined {
  return ref?.value === DOCUMENT_CODE ? undefined : ref?.value;
}

/** The tax code an item is sold with. */
function salesCodeOf(item: Item): string | undefined {
  const isUntaxedInUs =
    item.SalesTaxCodeRef === undefined &&
    item.SalesTaxIncluded === undefined &&
    item.Taxable === false;
  return isUntaxedInUs ? NOT_TAXABLE : codeOf(item.SalesTaxCodeRef);
}

function sides(item: Item): object {
  return {
    ...side('sales', {
      unitPrice: decimal(item.UnitPrice),
      accountId: item.IncomeAccountRef?.value,
      taxRateId: salesCodeOf(item),
    }),
    ...(item.ExpenseAccountRef === undefined
      ? {}
      : side('purchase', {
          unitPrice: decimal(item.PurchaseCost),
          accountId: item.ExpenseAccountRef.value,
          description: item.PurchaseDesc,
          taxRateId: codeOf(item.PurchaseTaxCodeRef),
        })),
  };
}

/** The unified item, left out when its type has no unified equivalent. */
export function itemFrom(item: Item): Mapped<UnifiedItem> {
  const type = TYPES[item.Type];
  if (type === undefined) {
    return LEFT_OUT;
  }
  const found = UnifiedItem.safeParse(
    present({
      id: item.Id,
      version: item.SyncToken,
      ...timesOf(item.MetaData),
      status: item.Active ? 'active' : 'archived',
      name: item.Name,
      code: item.Sku,
      description: item.Description,
      type,
      ...sides(item),
      quantityOnHand:
        item.TrackQtyOnHand === true ? decimal(item.QtyOnHand) : undefined,
    }),
  );
  return found.data;
}
