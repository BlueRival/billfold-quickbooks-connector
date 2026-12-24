import type { BillfoldError } from '@billfold/server';
import { checkConnector } from '@billfold/server/connector';
import { describe, expect, it } from 'vitest';
import { quickbooks } from '../../../connectors/quickbooks/src';
import { SETTINGS } from './mock';

const issuesOf = (
  options: Readonly<Record<string, string>>,
): BillfoldError['issues'] => {
  const configured = quickbooks.configure(options);
  return configured.ok ? [] : configured.error.issues;
};

describe('the options of the QuickBooks connector', () => {
  it('describe the connector without a fault', () => {
    expect(checkConnector(quickbooks, SETTINGS)).toEqual([]);
  });

  it('configure the connector with one adapter', () => {
    const configured = quickbooks.configure(SETTINGS);
    expect(
      configured.ok && configured.value.adapters.map(({ id }) => id),
    ).toEqual(['v3-75']);
  });

  it('name each option that is missing or not known', () => {
    expect(
      issuesOf({ clientId: 'client-1', clientSecret: '', extra: 'x' }),
    ).toEqual([
      {
        path: 'clientSecret',
        message: 'It is missing, or it is not one of the values allowed.',
      },
      {
        path: 'environment',
        message: 'It is missing, or it is not one of the values allowed.',
      },
      { path: 'extra', message: 'There is no such option.' },
    ]);
  });

  it('refuse an environment that is not offered', () => {
    expect(issuesOf({ ...SETTINGS, environment: 'staging' })).toEqual([
      {
        path: 'environment',
        message: 'It is missing, or it is not one of the values allowed.',
      },
    ]);
  });
});
