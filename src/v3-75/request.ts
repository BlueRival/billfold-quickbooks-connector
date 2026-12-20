// The address and query of a request to the Accounting API, version 3 at minor version 75.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/learn/rest-api-features
// - https://developer.intuit.com/app/developer/qbo/docs/learn/explore-the-quickbooks-online-api/minor-versions

import type { CallContext, HttpRequest } from 'billfold/connector';
import type { Settings } from '../options';

const BASE = {
  sandbox: 'https://sandbox-quickbooks.api.intuit.com',
  production: 'https://quickbooks.api.intuit.com',
} as const;

// Sent on every request, so that a change of Intuit's default cannot change what is read.
const MINOR_VERSION = '75';

/** A read of one path under the company, for example `preferences`. */
export function readOf(
  { environment }: Settings,
  { tenant }: CallContext,
  path: string,
  operation: string,
): HttpRequest {
  return {
    method: 'GET',
    url: `${BASE[environment]}/v3/company/${encodeURIComponent(tenant.tenantId)}/${path}`,
    headers: { accept: 'application/json' },
    query: { minorversion: MINOR_VERSION },
    operation,
    retrySafe: true,
  };
}

/** A statement of the query language, for example `select * from Account`. */
export function queryOf(
  settings: Settings,
  ctx: CallContext,
  statement: string,
): HttpRequest {
  const request = readOf(settings, ctx, 'query', 'query');
  return { ...request, query: { ...request.query, query: statement } };
}
