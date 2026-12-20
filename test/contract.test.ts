import { describe, expect, it } from 'vitest';
import * as quickbooksModule from '../../../connectors/quickbooks/src';
import { runConnectorContract } from '../../../src/testkit/contract/run';
import { SETTINGS } from './mock';

describe('the QuickBooks connector', () => {
  it('keeps the connector contract', async () => {
    const faults = await runConnectorContract({
      module: quickbooksModule,
      options: SETTINGS,
      fixtures: 'test/connectors/quickbooks/fixtures',
    });
    expect(faults).toEqual([]);
  });
});
