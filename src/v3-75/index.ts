// The adapter for version 3 of the Accounting API at minor version 75.
// Limits written from https://developer.intuit.com/app/developer/qbo/docs/learn/limits-and-throttles:
// "500 requests per minute per realm ID" and "10 requests per second, per realm ID and app".

import { AdapterId } from 'billfold/connector';
import type { Adapter } from 'billfold/connector';
import type { Settings } from '../options';
import { accountsOf } from './account';
import { classify } from './classify';
import { companyOf } from './company';

const READ_ONLY = {
  read: true,
  create: 'unsupported',
  update: 'unsupported',
} as const;

const ACCOUNT = {
  fields: {
    id: READ_ONLY,
    version: READ_ONLY,
    createdAt: READ_ONLY,
    updatedAt: READ_ONLY,
    status: READ_ONLY,
    code: READ_ONLY,
    name: READ_ONLY,
    description: READ_ONLY,
    type: READ_ONLY,
    currency: READ_ONLY,
    parentId: READ_ONLY,
    // TaxCodeRef names a tax code, not a tax rate.
    taxRateId: { ...READ_ONLY, read: false },
  },
  createModes: [],
  modifiedSince: 'reliable',
  optimisticConcurrency: false,
} as const;

export function adapterOf(settings: Settings): Adapter {
  return {
    id: AdapterId.parse('v3-75'),
    capabilities: {
      contactRoles: 'separate',
      currencies: 'any',
      objects: { account: ACCOUNT },
      reports: {},
    },
    limits: [
      { kind: 'rate', scope: 'tenant', limit: 500, windowMs: 60_000 },
      { kind: 'rate', scope: 'tenant', limit: 10, windowMs: 1000 },
    ],
    classify,
    company: companyOf(settings),
    objects: { account: accountsOf(settings) },
  };
}
