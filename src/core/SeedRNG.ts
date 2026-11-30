import alea from 'alea';

export const DEFAULT_SEED = 'LUMYNS-4821';

export function normalizeSeed(input?: string | null): string {
  if (!input) {
    return DEFAULT_SEED;
  }
  const trimmed = input.trim().replace(/\s+/g, '-');
  if (trimmed.length === 0) {
    return DEFAULT_SEED;
  }
  return trimmed.slice(0, 48);
}

export function generateReadableSeed(entropy?: number): string {
  let value: number;
  if (entropy !== undefined && Number.isFinite(entropy)) {
    value = Math.abs(Math.floor(entropy));
  } else if (
    typeof globalThis !== 'undefined' &&
    globalThis.crypto &&
    typeof globalThis.crypto.getRandomValues === 'function'
  ) {
    const buffer = new Uint32Array(1);
    globalThis.crypto.getRandomValues(buffer);
    value = buffer[0];
  } else {
    const perfNow =
      typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : 0;
    const [h0] = cyrb128(`${Date.now()}:${perfNow}`);
    value = h0;
  }
  const code = 1000 + (value % 9000);
  return `LUMYNS-${code}`;
}

export function cyrb128(str: string): [number, number, number, number] {
  let h1 = 1779033703;
  let h2 = 3144134277;
  let h3 = 1013904242;
  let h4 = 2773480762;
  for (let i = 0; i < str.length; i++) {
    const k = str.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4;
  h2 ^= h1;
  h3 ^= h1;
  h4 ^= h1;
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
}

export class SeedRNG {
  public readonly seed: string;
  public readonly hash: readonly [number, number, number, number];
  private readonly prng: () => number;

  constructor(seedInput?: string | null) {
    this.seed = normalizeSeed(seedInput);
    const hash = cyrb128(this.seed);
    this.hash = hash;
    this.prng = alea(hash[0], hash[1], hash[2], hash[3]);
  }

  public next(): number {
    return this.prng();
  }

  public range(min: number, max: number): number {
    return min + (max - min) * this.prng();
  }

  public int(minInclusive: number, maxInclusive: number): number {
    const lo = Math.ceil(minInclusive);
    const hi = Math.floor(maxInclusive);
    if (hi <= lo) {
      return lo;
    }
    return lo + Math.floor(this.prng() * (hi - lo + 1));
  }

  public chance(probability: number): boolean {
    if (probability <= 0) return false;
    if (probability >= 1) return true;
    return this.prng() < probability;
  }

  public pick<T>(items: readonly T[]): T {
    if (items.length === 0) {
      throw new Error('SeedRNG.pick called with an empty array');
    }
    const index = Math.floor(this.prng() * items.length);
    return items[Math.min(index, items.length - 1)];
  }

  public fork(namespace: string): SeedRNG {
    return new SeedRNG(`${this.seed}::${namespace}`);
  }
}
