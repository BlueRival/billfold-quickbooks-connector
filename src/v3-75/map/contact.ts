// Customer and Vendor to the unified Contact.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/customer
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/vendor
// QuickBooks keeps customers and vendors apart, so each is one contact with one role, and its id
// names the role: `customer:<Id>` or `vendor:<Id>`. BillAddr is the billing address and ShipAddr
// the shipping address. Line4 and Line5 have no unified field and are not read.

import { Contact } from 'billfold';
import type { Customer, PhysicalAddress } from '../vendor/contact';
import { countryFrom, present, utc } from './common';

export const ROLES = ['customer', 'vendor'] as const;
export type Role = (typeof ROLES)[number];

function addressesOf(
  kind: 'billing' | 'shipping',
  address: PhysicalAddress | undefined,
): readonly object[] {
  return address === undefined
    ? []
    : [
        present({
          kind,
          line1: address.Line1,
          line2: address.Line2,
          line3: address.Line3,
          city: address.City,
          region: address.CountrySubDivisionCode,
          postalCode: address.PostalCode,
          country: address.Country,
          ...countryFrom(address.Country),
        }),
      ];
}

/** The unified contact, or nothing when the record has no unified equivalent. */
export function contactFrom(role: Role, record: Customer): Contact | undefined {
  const { MetaData } = record;
  const found = Contact.safeParse(
    present({
      id: `${role}:${record.Id}`,
      version: record.SyncToken,
      createdAt: utc(MetaData.CreateTime),
      updatedAt: utc(MetaData.LastUpdatedTime),
      status: record.Active ? 'active' : 'archived',
      name: record.DisplayName,
      isCustomer: role === 'customer',
      isVendor: role === 'vendor',
      companyName: record.CompanyName,
      firstName: record.GivenName,
      lastName: record.FamilyName,
      email: record.PrimaryEmailAddr?.Address,
      phone: record.PrimaryPhone?.FreeFormNumber,
      website: record.WebAddr?.URI,
      currency: record.CurrencyRef?.value,
      addresses: [
        ...addressesOf('billing', record.BillAddr),
        ...addressesOf('shipping', record.ShipAddr),
      ],
    }),
  );
  return found.data;
}
