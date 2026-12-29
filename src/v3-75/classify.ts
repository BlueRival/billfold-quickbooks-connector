// What an answer of the Accounting API means, and which unified field a refusal names.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/develop/troubleshooting/error-codes
// - https://developer.intuit.com/app/developer/qbo/docs/learn/limits-and-throttles

import type {
  Classification,
  Classifier,
  HttpResponse,
} from '@billfold/server/connector';
import { z } from 'zod';
import { readJson } from '../json';

// "wait 60 seconds before retrying the request" (limits-and-throttles).
const THROTTLE_WAIT_MS = 60_000;

const Fault = z.object({
  Fault: z.object({
    Error: z
      .array(
        z.object({
          code: z.string(),
          Message: z.string().optional(),
          // The field the fault is about, by its QuickBooks name (sandbox calls, 2026-12-20).
          element: z.string().optional(),
        }),
      )
      .min(1),
  }),
});

const BY_STATUS: Readonly<Record<number, Classification>> = {
  401: { kind: 'error', code: 'auth_required' },
  403: { kind: 'error', code: 'permission_denied' },
  404: { kind: 'error', code: 'not_found' },
  429: { kind: 'retry', reason: 'rate_limited', afterMs: THROTTLE_WAIT_MS },
};

const refused = (vendorCode: string): Classification => ({
  kind: 'error',
  code: 'rejected',
  reason: 'other',
  vendorCode,
});

// Sandbox calls, 2026-12-20.
const BY_CODE: Readonly<Record<string, Classification>> = {
  // "Object Not Found", answered with status 400.
  '610': { kind: 'error', code: 'not_found', vendorCode: '610' },
  // "Stale Object Error": the SyncToken sent is not the latest. A vendor answers it with an
  // empty code and a message that starts with StaleObjectError.
  '5010': { kind: 'error', code: 'conflict', vendorCode: '5010' },
  StaleObjectError: {
    kind: 'error',
    code: 'conflict',
    vendorCode: 'StaleObjectError',
  },
  // Another account, customer, vendor or employee has this name.
  '6240': {
    kind: 'error',
    code: 'rejected',
    reason: 'duplicate_name',
    vendorCode: '6240',
  },
  // A customer or vendor with an open balance cannot be made inactive (sandbox, 2026-12-19: every
  // refusal of Active false came on a record with a balance, and every record without one passed).
  '6220': {
    kind: 'error',
    code: 'rejected',
    reason: 'record_in_use',
    vendorCode: '6220',
  },
  // A class with others under it cannot be made inactive (sandbox, 2026-12-27).
  '800': {
    kind: 'error',
    code: 'rejected',
    reason: 'record_in_use',
    vendorCode: '800',
  },
  // The company has as many accounts as its plan allows; the message says to upgrade.
  '-11283': {
    kind: 'error',
    code: 'plan_restricted',
    vendorCode: '-11283',
  },
  // Values the unified schema allows and Intuit refuses: 6000 a business rule, such as a number
  // another account has or a parent of another type; 2180 an account name with a colon; 2040 a
  // contact name with a colon; 2210 an email address without @ and a dot; 2050 a text longer than
  // allowed; 6270 a document dated before the start date of an inventory item on it; 6520 an
  // inventory item line with no quantity; 6430 an account of the wrong type for a payment (sandbox,
  // 2026-12-19: an expense account to deposit to or to pay a check from); 2500 a write that names
  // a customer, vendor, item or account that is not there (sandbox, 2026-12-20: "Invalid Reference
  // Id", and nothing is made).
  ...Object.fromEntries(
    [
      '6000',
      '2180',
      '2040',
      '2210',
      '2050',
      '6270',
      '6520',
      '6430',
      '2500',
    ].map(code => [code, refused(code)]),
  ),
};

const errorOf = (bodyText: string) => readJson(bodyText, Fault)?.Fault.Error[0];

/** The code of a fault, or the first word of its message when the code is empty. */
function faultCode(bodyText: string): string | undefined {
  const error = errorOf(bodyText);
  return [error?.code, error?.Message?.split(' ')[0]].find(
    word => word !== undefined && word !== '',
  );
}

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
  const vendorCode = faultCode(bodyText) ?? String(status);
  return BY_CODE[vendorCode] ?? { kind: 'error', code: 'internal', vendorCode };
}

/**
 * Classifies the answer to a key sent with an empty body. Fault 2020, "Required param missing",
 * says that nothing was made with the key (sandbox, 2026-12-25).
 */
export const classifyKey: Classifier = response =>
  response.status === 400 && faultCode(response.bodyText) === '2020'
    ? { kind: 'error', code: 'not_found', vendorCode: '2020' }
    : classify(response);

/**
 * Classifies the answer to the archiving of a department. One with others under it is refused with
 * fault 2010, which does not say so (sandbox, 2026-12-27).
 */
export const classifyArchive: Classifier = response =>
  response.status === 400 && faultCode(response.bodyText) === '2010'
    ? {
        kind: 'error',
        code: 'rejected',
        reason: 'record_in_use',
        vendorCode: '2010',
      }
    : classify(response);

const Upload = z.object({ AttachableResponse: z.array(Fault).min(1) });

/**
 * Classifies the answer to an upload, which has a refusal under status 200. Fault 6041 is a name whose
 * ending is not that of a type QuickBooks takes (sandbox, 2026-12-28).
 */
export const classifyUpload: Classifier = response => {
  const [refusal] =
    readJson(response.bodyText, Upload)?.AttachableResponse ?? [];
  const vendorCode = refusal?.Fault.Error[0]?.code;
  if (vendorCode === undefined) {
    return classify(response);
  }
  return vendorCode === '6041'
    ? {
        kind: 'error',
        code: 'rejected',
        reason: 'other',
        vendorCode,
        paths: ['file.name'],
      }
    : (BY_CODE[vendorCode] ?? { kind: 'error', code: 'internal', vendorCode });
};

/**
 * Classifies like `classify`, and adds the unified path of the field a refusal names. `fields`
 * maps a QuickBooks field name to its unified path; a name it does not hold adds no path.
 */
export function classifyFor(fields: ReadonlyMap<string, string>): Classifier {
  return response => {
    const meaning = classify(response);
    const element = errorOf(response.bodyText)?.element;
    const path = element === undefined ? undefined : fields.get(element);
    return meaning.kind === 'error' && path !== undefined
      ? { ...meaning, paths: [path] }
      : meaning;
  };
}
