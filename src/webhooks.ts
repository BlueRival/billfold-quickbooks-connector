// Reads the webhooks of QuickBooks Online.
// Written from (read 2026-12-25):
// - https://developer.intuit.com/app/developer/qbo/docs/develop/webhooks/configure-webhooks
// - https://developer.intuit.com/app/developer/qbo/docs/develop/webhooks/data-objects
// The body is a list of events, each for one record of one company. The type of an event is
// `namespace.entitytype.eventname.version`, for example `qbo.account.created.v1`. The header
// `intuit-signature` holds the HMAC-SHA256 of the body in base64, made with the verifier token.

import { createError, err, ok } from '@billfold/server/connector';
import type { WebhookReader } from '@billfold/server/connector';
import { TenantId } from '@billfold/server';
import type { ObjectType } from '@billfold/server';
import { z } from 'zod';
import { readJson } from './json';

/** The entities with webhooks that are records of the unified model. */
const TYPES = new Map<string, readonly ObjectType[]>([
  ['account', ['account']],
  ['customer', ['contact']],
  ['vendor', ['contact']],
  ['item', ['item']],
  ['class', ['tracking_option']],
  ['department', ['tracking_option']],
  ['invoice', ['invoice']],
  ['creditmemo', ['credit_note']],
  ['estimate', ['estimate']],
  ['purchaseorder', ['purchase_order']],
  ['payment', ['payment']],
  ['bill', ['bill']],
  ['vendorcredit', ['vendor_credit']],
  ['billpayment', ['bill_payment']],
  ['journalentry', ['journal_entry']],
  // The webhook does not say which of the two it is.
  ['purchase', ['refund', 'bank_transaction']],
  ['deposit', ['vendor_refund', 'bank_transaction']],
  ['salesreceipt', ['bank_transaction']],
  ['refundreceipt', ['bank_transaction']],
  // Intuit lists none for a credit card payment, which is a transfer too.
  ['transfer', ['transfer']],
]);

const Events = z.array(
  z.object({ type: z.string(), intuitaccountid: TenantId }),
);

function typesOf(event: string): readonly ObjectType[] {
  const [, entity = ''] = event.split('.');
  return TYPES.get(entity) ?? [];
}

export const webhooks: WebhookReader = {
  read: (request, secret) => {
    if (!request.isSigned(request.headers['intuit-signature'], secret)) {
      return err(createError('permission_denied'));
    }
    const events = readJson(request.body, Events);
    return events === undefined
      ? err(createError('response_invalid'))
      : ok({
          changes: events.map(({ type, intuitaccountid }) => ({
            tenantId: intuitaccountid,
            types: typesOf(type),
          })),
        });
  },
};
