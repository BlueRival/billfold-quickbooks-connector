import { describe, expect, it } from 'vitest';
import * as quickbooksModule from '../src';
import { runConnectorContract } from '@billfold/server/testkit';
import { SETTINGS } from './mock';

describe('the QuickBooks connector', () => {
  it('keeps the connector contract', async () => {
    const faults = await runConnectorContract({
      module: quickbooksModule,
      options: SETTINGS,
      fixtures: 'test/fixtures',
    });
    expect(faults).toEqual([]);
  });
});
