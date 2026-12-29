// Lists, downloads, adds and removes the files attached to a record.
// Written from https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/attachable.
// US sandbox, 2026-12-28, for what the page leaves out:
// - The parts of an upload are named file_metadata_0 and file_content_0. A refusal comes with status 200.
// - The same `requestid` twice makes two files, so an upload is not sent again.
// - Files with the same name are all kept.
// - The query of a record that is not there finds nothing and reports no error.
// - One file can be on several records. Deleting it takes it from all of them, and a sparse update with the
//   other records takes it from one.

import {
  createError,
  decodeCursor,
  encodeCursor,
  err,
  ok,
} from '@billfold/server/connector';
import type {
  AttachmentHandler,
  CallContext,
  Result,
} from '@billfold/server/connector';
import type { Attachment, NewAttachment, Page } from '@billfold/server';
import { z } from 'zod';
import type { Settings } from '../options';
import { classifyUpload } from './classify';
import { idParts } from './map/common';
import { isSafe, readOne } from './reads';
import { queryOf, uploadOf } from './request';
import {
  AttachableQueryResponse,
  AttachableResponse,
  UploadResponse,
} from './vendor/attachable';
import type { Attachable } from './vendor/attachable';
import { deleteAt, updateAt } from './writes';

const MAX_RESULTS = 1000;
const FILE_TIMEOUT_MS = 120_000;

/** The most that the encoded name can have (sandbox, 2026-12-28). */
const MAX_NAME = 959;

/**
 * What a file can be. An upload has "a maximum of 100 MB" in all, which leaves room for the rest of
 * the request. The content types are those of the page that the sandbox takes, with the
 * registered names of two that the page spells in its own way. What follows a `<` is dropped from a name.
 */
export const FILES = {
  maxBytes: 99_000_000,
  maxNameLength: MAX_NAME,
  notInName: ['<'],
  contentTypes: [
    'application/msword',
    'application/pdf',
    'application/postscript',
    'application/vnd.ms-excel',
    'application/vnd.oasis.opendocument.spreadsheet',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/xml',
    'image/gif',
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/tiff',
    'text/csv',
    'text/plain',
    'text/rtf',
    'text/xml',
  ],
} as const;

/** A record as QuickBooks names it, for example `Invoice` and `95`, and the path of its entity. */
interface Place {
  readonly entity: string;
  readonly type: string;
  readonly value: string;
}

/** The record that a unified id names, if it can name one. */
type PlaceOf = (recordId: string) => Place | undefined;

/** The records of one entity. */
export const under =
  (type: string): PlaceOf =>
  recordId =>
    isSafe(recordId)
      ? { entity: type.toLowerCase(), type, value: recordId }
      : undefined;

/** The records whose id starts with the path of their entity, for example `vendor:58`. */
export const underPrefix =
  (types: Readonly<Record<string, string>>): PlaceOf =>
  recordId => {
    const parts = idParts(recordId, Object.keys(types));
    const type = types[parts?.prefix ?? ''];
    return parts === undefined || type === undefined || !isSafe(parts.id)
      ? undefined
      : { entity: parts.prefix, type, value: parts.id };
  };

const Cursor = z.strictObject({ v: z.literal(1), position: z.int().min(1) });

const notFound = () => err(createError('not_found'));

/** The file, or nothing for a note without one. */
const fileFrom = ({
  Id: id,
  FileName: name,
  ContentType: contentType = '',
  Size: size,
}: Attachable): readonly Attachment[] =>
  name === undefined
    ? []
    : [
        {
          id,
          name,
          ...(contentType === '' ? {} : { contentType }),
          ...(size === undefined ? {} : { size }),
        },
      ];

const isOn =
  ({ type, value }: Place) =>
  ({ EntityRef: ref }: Attachable['AttachableRef'][number]): boolean =>
    ref?.type.toLowerCase() === type.toLowerCase() && ref.value === value;

/** Whether the record is there, asked only when it has no files. */
async function without(
  ctx: CallContext,
  settings: Settings,
  { entity, value }: Place,
): Promise<Result<Page<Attachment>>> {
  const path = `${entity}/${value}`;
  const schema = z.looseObject({});
  const operation = 'attachable.list';
  const found = await readOne(ctx, { settings, path, operation, schema });
  return found.ok ? ok({ items: [] }) : found;
}

async function listAt(
  ctx: CallContext,
  settings: Settings,
  [place, position]: readonly [Place, number],
): Promise<Result<Page<Attachment>>> {
  const { type, value } = place;
  const statement = `select * from Attachable where AttachableRef.EntityRef.Type = '${type}' and AttachableRef.EntityRef.value = '${value}' startposition ${String(position)} maxresults ${String(MAX_RESULTS)}`;
  const request = queryOf(settings, ctx, statement);
  const found = await ctx.http.json(request, AttachableQueryResponse);
  if (!found.ok) {
    return found;
  }
  const all = found.value.value.QueryResponse.Attachable;
  if (all.length === 0 && position === 1) {
    return await without(ctx, settings, place);
  }
  const items = all.flatMap(fileFrom);
  const next = { v: 1, position: position + MAX_RESULTS };
  return ok(
    all.length === MAX_RESULTS
      ? { items, nextCursor: encodeCursor(next) }
      : { items },
  );
}

/** The attachable with this id, when it is a file on the record. */
async function fileOn(
  ctx: CallContext,
  settings: Settings,
  [place, id, operation]: readonly [Place | undefined, string, string],
): Promise<Result<Attachable>> {
  if (place === undefined || !isSafe(id)) {
    return notFound();
  }
  const path = `attachable/${id}`;
  const schema = AttachableResponse.transform(one => one.Attachable);
  const found = await readOne(ctx, { settings, path, operation, schema });
  return !found.ok ||
    (found.value.FileName !== undefined &&
      found.value.AttachableRef.some(isOn(place)))
    ? found
    : notFound();
}

/**
 * The length of a name as QuickBooks counts it. Measured in the sandbox on 2026-12-28 with one character
 * repeated: 97 of two bytes, 48 of three or four, and 955 of one byte fill it. Each is rounded up.
 */
function lengthOf(name: string): number {
  const weights = Array.from(name).map(one => {
    const bytes = Buffer.byteLength(one);
    return bytes === 1 ? 1 : Math.min(bytes - 1, 2) * 10;
  });
  return weights.reduce<number>((sum, weight) => sum + weight, 0);
}

async function add(
  ctx: CallContext,
  settings: Settings,
  [place, file]: readonly [Place | undefined, NewAttachment],
): Promise<Result<Attachment>> {
  if (place === undefined) {
    return notFound();
  }
  if (lengthOf(file.name) > MAX_NAME) {
    const message =
      'The name is too long. Letters with accents and other scripts take more room.';
    const issues = [{ path: 'file.name', message }];
    return err(createError('rejected', { reason: 'other', issues }));
  }
  const request = uploadOf(settings, ctx, {
    file,
    timeoutMs: FILE_TIMEOUT_MS,
    on: { type: place.type, value: place.value },
  });
  const made = await ctx.http.json(request, UploadResponse, classifyUpload);
  if (!made.ok) {
    return made;
  }
  const [added] = made.value.value.AttachableResponse.flatMap(one =>
    fileFrom(one.Attachable),
  );
  return added === undefined ? err(createError('response_invalid')) : ok(added);
}

/** Reads the file from its own address, which holds for 15 minutes and takes no token. */
async function download(
  ctx: CallContext,
  { TempDownloadUri: url, ContentType: contentType = '' }: Attachable,
): ReturnType<NonNullable<AttachmentHandler['download']>> {
  if (url === undefined) {
    return err(createError('response_invalid'));
  }
  const found = await ctx.http.text({
    method: 'GET',
    url,
    auth: 'none',
    operation: 'attachable.download',
    retrySafe: true,
    wantsBytes: true,
    timeoutMs: FILE_TIMEOUT_MS,
  });
  if (!found.ok) {
    return found;
  }
  const { bodyBase64: content } = found.value;
  return content === undefined
    ? err(createError('response_invalid'))
    : ok({ content, ...(contentType === '' ? {} : { contentType }) });
}

/** Takes the file from this record. It is deleted when it is on no other. */
async function removeFrom(
  ctx: CallContext,
  settings: Settings,
  [place, file]: readonly [Place, Attachable],
): Promise<Result<void>> {
  const { Id: id, SyncToken: syncToken } = file;
  const others = file.AttachableRef.filter(ref => !isOn(place)(ref));
  if (others.length === 0) {
    return await deleteAt(
      ctx,
      { settings, entity: 'attachable' },
      { id, syncToken },
    );
  }
  const target = {
    settings,
    entity: 'attachable',
    fields: new Map<string, string>(),
    saved: z.looseObject({}),
  };
  const body = { AttachableRef: others };
  const changed = await updateAt(ctx, target, { id, syncToken, body });
  return changed.ok ? ok(undefined) : changed;
}

/** The operations on one file that is there. */
const withFile = (
  settings: Settings,
  placeOf: PlaceOf,
): Pick<Required<AttachmentHandler>, 'download' | 'remove'> => ({
  download: async (ctx, { recordId, attachmentId: id }) => {
    const place = placeOf(recordId);
    const asked = [place, id, 'attachable.download'] as const;
    const file = await fileOn(ctx, settings, asked);
    return file.ok ? await download(ctx, file.value) : file;
  },
  remove: async (ctx, { recordId, attachmentId: id }) => {
    const place = placeOf(recordId);
    if (place === undefined) {
      return notFound();
    }
    const asked = [place, id, 'attachable.delete'] as const;
    const file = await fileOn(ctx, settings, asked);
    return file.ok
      ? await removeFrom(ctx, settings, [place, file.value])
      : file;
  },
});

/** What can be done with the files of one type of record. */
export const attachmentsOf = (
  settings: Settings,
  placeOf: PlaceOf,
): Required<AttachmentHandler> => ({
  ...withFile(settings, placeOf),
  list: async (ctx, recordId, { cursor }) => {
    const place = placeOf(recordId);
    if (place === undefined) {
      return notFound();
    }
    const at =
      cursor === undefined ? ok({ position: 1 }) : decodeCursor(cursor, Cursor);
    return at.ok ? await listAt(ctx, settings, [place, at.value.position]) : at;
  },
  add: async (ctx, recordId, file) =>
    await add(ctx, settings, [placeOf(recordId), file]),
});
