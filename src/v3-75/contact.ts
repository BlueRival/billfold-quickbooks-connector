// Reads customers and vendors as contacts.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/customer
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/vendor

import { createError, err } from 'billfold/connector';
import type { HandlerOf } from 'billfold/connector';
import type { Settings } from '../options';
import { idParts } from './map/common';
import { contactFrom, ROLES } from './map/contact';
import { listOf, readOne } from './reads';
import {
  CustomerQueryResponse,
  CustomerResponse,
  VendorQueryResponse,
  VendorResponse,
} from './vendor/contact';

const READS = {
  customer: CustomerResponse.transform(({ Customer }) =>
    contactFrom('customer', Customer),
  ),
  vendor: VendorResponse.transform(({ Vendor }) =>
    contactFrom('vendor', Vendor),
  ),
} as const;

export function contactsOf(settings: Settings): HandlerOf<'contact'> {
  return {
    list: listOf(settings, [
      {
        name: 'Customer',
        active: true,
        schema: CustomerQueryResponse.transform(({ QueryResponse }) =>
          QueryResponse.Customer.map(one => contactFrom('customer', one)),
        ),
      },
      {
        name: 'Vendor',
        active: true,
        schema: VendorQueryResponse.transform(({ QueryResponse }) =>
          QueryResponse.Vendor.map(one => contactFrom('vendor', one)),
        ),
      },
    ]),
    get: async (ctx, id) => {
      const parts = idParts(id, ROLES);
      return parts === undefined
        ? err(createError('not_found'))
        : await readOne(ctx, {
            settings,
            path: `${parts.prefix}/${encodeURIComponent(parts.id)}`,
            operation: `${parts.prefix}.get`,
            schema: READS[parts.prefix],
          });
    },
  };
}
