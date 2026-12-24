// A user's file that loads the connector with require. It is type checked, never run.

import type { Connector } from '@billfold/server';
import { quickbooks } from '@billfold/quickbooks';

export const connector: Connector = quickbooks;
