// Item to the unified Item.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/item
// Inventory, NonInventory and Service have unified types. Category, Group, Bundle and the other
// types do not, and are left out like a Non-Posting account. Description is the item's own
// description and PurchaseDesc the purchase description. SalesTaxCodeRef and PurchaseTaxCodeRef
// name tax codes, not tax rates, and are not read.

import { Item as UnifiedItem } from 'billfold';
import type { ItemType } from 'billfold';
import type { Item } from '../vendor/item';
import { LEFT_OUT, decimal, present, timesOf } from './common';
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

function sides(item: Item): object {
  return {
    ...side('sales', {
      unitPrice: decimal(item.UnitPrice),
      accountId: item.IncomeAccountRef?.value,
    }),
    ...side('purchase', {
      unitPrice: decimal(item.PurchaseCost),
      accountId: item.ExpenseAccountRef?.value,
      description: item.PurchaseDesc,
    }),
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
