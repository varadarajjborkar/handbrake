/**
 * Determinism helpers.
 *
 * `?seed=` fixes every randomised choice in the fixture so a scenario can be
 * replayed byte-for-byte. `?slow=` delays the Terms & Conditions interstitial,
 * which is how the demo produces a *real* narration divergence rather than a
 * staged one: the agent acts, the page has not finished changing, and the
 * planner's claim gets ahead of the screen.
 *
 * Duplicated (rather than imported from @handbrake/core) on purpose -- the
 * fixture is meant to be a third-party site from Handbrake's point of view, and
 * a shared dependency between the tool and its test target would be a lie about
 * the setup.
 */

export function hashSeed(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function seededRandom(seed: string): () => number {
  let state = hashSeed(seed);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const DEFAULT_SLOW_MS = 1200;

export interface ScenarioParams {
  seed: string | null;
  /** Milliseconds to delay the T&C interstitial. 0 means "appear immediately". */
  slowMs: number;
}

type RawParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

export function readScenario(params: RawParams): ScenarioParams {
  const seed = first(params.seed);
  const slowRaw = first(params.slow);

  let slowMs = 0;
  if (slowRaw !== null) {
    const parsed = Number(slowRaw);
    // `?slow=1` is a flag meaning "use the default delay"; `?slow=2500` is literal ms.
    slowMs = Number.isFinite(parsed) && parsed > 10 ? parsed : DEFAULT_SLOW_MS;
  }

  return { seed: seed && seed.length > 0 ? seed : null, slowMs };
}

/** Carry scenario params across every navigation, so a run stays reproducible. */
export function withScenario(
  path: string,
  scenario: ScenarioParams,
  extra: RawParams = {},
): string {
  const url = new URL(path, 'http://placeholder.invalid');
  if (scenario.seed) url.searchParams.set('seed', scenario.seed);
  if (scenario.slowMs > 0) url.searchParams.set('slow', String(scenario.slowMs));
  for (const [key, value] of Object.entries(extra)) {
    const v = first(value);
    if (v !== null) url.searchParams.set(key, v);
  }
  return `${url.pathname}${url.search}`;
}
