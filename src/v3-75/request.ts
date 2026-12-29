// The address and query of a request to the Accounting API, version 3 at minor version 75.
// Written from:
// - https://developer.intuit.com/app/developer/qbo/docs/learn/rest-api-features
// - https://developer.intuit.com/app/developer/qbo/docs/learn/explore-the-quickbooks-online-api/minor-versions
// - https://developer.intuit.com/app/developer/qbo/docs/learn/learn-basic-field-definitions (Request ID)
// - https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/attachable (upload)

import type {
  CallContext,
  HttpPart,
  HttpRequest,
  JsonValue,
} from '@billfold/server/connector';
import type { NewAttachment } from '@billfold/server';
import type { Settings } from '../options';

/** The fields of a record to write. */
export type Body = { readonly [key: string]: JsonValue };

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
  { path, operation }: { readonly path: string; readonly operation: string },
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

/**
 * A write to one path under the company, for example `account`. Each carries a `requestid`, the
 * key the host gave a create or else a new one:
 * "If our service receives another request with the same request ID, instead of performing the
 * operation again or returning an error, it can recognize and send the same response for the
 * original request" (Request ID, at most 50 characters). So a retry never writes twice.
 */
export function writeOf(
  settings: Settings,
  ctx: CallContext,
  {
    path,
    operation,
    body,
    key = crypto.randomUUID(),
  }: {
    readonly path: string;
    readonly operation: string;
    readonly body: JsonValue;
    readonly key?: string | undefined;
  },
): HttpRequest {
  const read = readOf(settings, ctx, { path, operation });
  return {
    ...read,
    method: 'POST',
    headers: { ...read.headers, 'content-type': 'application/json' },
    query: { ...read.query, requestid: key },
    body: { kind: 'json', value: body },
  };
}

/** A statement of the query language, for example `select * from Account`. */
export function queryOf(
  settings: Settings,
  ctx: CallContext,
  statement: string,
): HttpRequest {
  const asked = { path: 'query', operation: 'query' };
  const request = readOf(settings, ctx, asked);
  return { ...request, query: { ...request.query, query: statement } };
}

/** The two parts of an upload: what is said about the file, and the file. */
const partsOf = (
  { name, contentType, content }: NewAttachment,
  on: Readonly<Record<string, string>>,
): readonly HttpPart[] => [
  {
    name: 'file_metadata_0',
    fileName: 'metadata.json',
    contentType: 'application/json',
    value: {
      text: JSON.stringify({
        AttachableRef: [{ EntityRef: on }],
        FileName: name,
        ContentType: contentType,
      }),
    },
  },
  {
    name: 'file_content_0',
    fileName: 'content',
    contentType,
    value: { base64: content },
  },
];

/**
 * An upload of a file to one record. It carries no `requestid`, since the same one twice makes two files
 * (sandbox, 2026-12-28), so it is not sent again when its answer is lost.
 */
export function uploadOf(
  settings: Settings,
  ctx: CallContext,
  {
    file,
    on,
    timeoutMs,
  }: {
    readonly file: NewAttachment;
    /** The type and the id of the record. */
    readonly on: Readonly<Record<string, string>>;
    readonly timeoutMs: number;
  },
): HttpRequest {
  const asked = { path: 'upload', operation: 'attachable.upload' };
  return {
    ...readOf(settings, ctx, asked),
    method: 'POST',
    retrySafe: false,
    timeoutMs,
    body: { kind: 'multipart', parts: partsOf(file, on) },
  };
}
