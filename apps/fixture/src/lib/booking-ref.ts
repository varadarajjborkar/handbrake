import { hashSeed } from './seed';

export { getMovie } from './data';

const ALPHABET = 'ACDEFGHJKLMNPQRSTUVWXYZ2345679';

/** Deterministic booking reference, so a replayed scenario confirms the same code. */
export function hashSeedRef(input: string): string {
  let value = hashSeed(input);
  let ref = '';
  for (let i = 0; i < 6; i += 1) {
    ref += ALPHABET[value % ALPHABET.length];
    value = Math.floor(value / ALPHABET.length) + 7;
  }
  return `CMX-${ref}`;
}
