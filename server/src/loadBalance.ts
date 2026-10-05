import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { validateBalance } from '../../shared/src/balance/validate.ts';
import type { Balance } from '../../shared/src/balance/types.ts';

export const DEFAULT_BALANCE_PATH = fileURLToPath(new URL('../../shared/balance/balance.json', import.meta.url));

/** Reads and validates the balance tables. Throws if the file is broken. */
export function loadBalance(path: string = DEFAULT_BALANCE_PATH): Balance {
  return validateBalance(JSON.parse(readFileSync(path, 'utf8')));
}
