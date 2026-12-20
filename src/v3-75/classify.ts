// What an answer of the Accounting API means.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/develop/troubleshooting/error-codes
// - https://developer.intuit.com/app/developer/qbo/docs/learn/limits-and-throttles

import type { Classification, HttpResponse } from 'billfold/connector';
import { z } from 'zod';
import { readJson } from '../json';

// "wait 60 seconds before retrying the request" (limits-and-throttles).
const THROTTLE_WAIT_MS = 60_000;

const Fault = z.object({
  Fault: z.object({ Error: z.array(z.object({ code: z.string() })).min(1) }),
});

const BY_STATUS: Readonly<Record<number, Classification>> = {
  401: { kind: 'error', code: 'auth_required' },
  403: { kind: 'error', code: 'permission_denied' },
  404: { kind: 'error', code: 'not_found' },
  429: { kind: 'retry', reason: 'rate_limited', afterMs: THROTTLE_WAIT_MS },
};

const BY_CODE: Readonly<Record<string, Classification>> = {
  // "Object Not Found", answered with status 400 (sandbox call, 2026-12-20).
  '610': { kind: 'error', code: 'not_found', vendorCode: '610' },
  // "Stale Object Error": the SyncToken sent is not the latest (sandbox call, 2026-12-20).
  '5010': { kind: 'error', code: 'conflict', vendorCode: '5010' },
  // Another account has this name (sandbox call, 2026-12-20).
  '6240': {
    kind: 'error',
    code: 'rejected',
    reason: 'duplicate_name',
    vendorCode: '6240',
  },
  // Values the unified schema allows and Intuit refuses (sandbox calls, 2026-12-20): 6000 a business
  // rule, such as a number another account has or a parent of another type; 2180 a name with a
  // colon; 2050 a text longer than allowed.
  '6000': {
    kind: 'error',
    code: 'rejected',
    reason: 'other',
    vendorCode: '6000',
  },
  '2180': {
    kind: 'error',
    code: 'rejected',
    reason: 'other',
    vendorCode: '2180',
  },
  '2050': {
    kind: 'error',
    code: 'rejected',
    reason: 'other',
    vendorCode: '2050',
  },
};

export function classify({ status, bodyText }: HttpResponse): Classification {
  if (status < 400) {
    return { kind: 'ok' };
  }
  const known = BY_STATUS[status];
  if (known !== undefined) {
    return known;
  }
  if (status >= 500) {
    return { kind: 'retry', reason: 'unavailable' };
  }
  const vendorCode =
    readJson(bodyText, Fault)?.Fault.Error[0]?.code ?? String(status);
  return BY_CODE[vendorCode] ?? { kind: 'error', code: 'internal', vendorCode };
}
