import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { loadPolicyFile } from './loader.js';
import type { PolicyDocument } from './types.js';

const DEFAULT_RELATIVE_PATH = join('policies', 'default.yaml');

/**
 * Find `policies/default.yaml` by walking up from the current directory.
 *
 * The policy set stays a file rather than a compiled-in constant so that
 * changing what the system guards does not require a rebuild -- and so the diff
 * on a policy change reads as a policy change in review, not a code change.
 */
export function resolveDefaultPolicyPath(startDir = process.cwd()): string {
  const override = process.env.POLICY_FILE;
  if (override) return resolve(override);

  let dir = resolve(startDir);
  for (;;) {
    const candidate = join(dir, DEFAULT_RELATIVE_PATH);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  throw new Error(
    `could not locate ${DEFAULT_RELATIVE_PATH} above ${startDir}. Set POLICY_FILE to an explicit path.`,
  );
}

let cached: PolicyDocument | null = null;

/** Load (and memoise) the default policy document. */
export function loadDefaultPolicy(startDir = process.cwd()): PolicyDocument {
  cached ??= loadPolicyFile(resolveDefaultPolicyPath(startDir));
  return cached;
}
