// The QuickBooks Online connector for Billfold. This package exports this one value.

import { ConnectorId, ok } from '@billfold/server/connector';
import type { Connector } from '@billfold/server/connector';
import { authOf } from './auth';
import { configFields, readSettings } from './options';
import { adapterOf } from './v3-75';
import { inspect } from './v3-75/inspect';
import { webhooks } from './webhooks';

export const quickbooks: Connector = {
  manifest: {
    id: ConnectorId.parse('quickbooks'),
    name: 'QuickBooks Online',
    pkce: false,
  },
  configFields,
  configure: options => {
    const settings = readSettings(options);
    if (!settings.ok) {
      return settings;
    }
    const adapter = adapterOf(settings.value);
    return ok({
      auth: authOf(settings.value),
      adapters: [adapter],
      // One version serves every company.
      inspect: async ctx => await inspect(settings.value, adapter, ctx),
      webhooks,
    });
  },
};
