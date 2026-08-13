import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { policyDocumentSchema, type PolicyDocument } from './types.js';

export class PolicyParseError extends Error {
  constructor(
    message: string,
    readonly source: string,
  ) {
    super(`${message} (source: ${source})`);
    this.name = 'PolicyParseError';
  }
}

/** Parse a policy document from YAML text. Pure -- no filesystem access. */
export function parsePolicyDocument(yaml: string, source = '<inline>'): PolicyDocument {
  let raw: unknown;
  try {
    raw = parseYaml(yaml);
  } catch (error) {
    throw new PolicyParseError(
      `policy YAML is not valid: ${error instanceof Error ? error.message : String(error)}`,
      source,
    );
  }

  const parsed = policyDocumentSchema.safeParse(raw);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `  ${issue.path.join('.') || '<root>'}: ${issue.message}`)
      .join('\n');
    throw new PolicyParseError(`policy document failed validation:\n${detail}`, source);
  }

  const seen = new Set<string>();
  for (const rule of parsed.data.rules) {
    if (seen.has(rule.id)) {
      throw new PolicyParseError(`duplicate rule id "${rule.id}"`, source);
    }
    seen.add(rule.id);
  }

  return parsed.data;
}

/** Load and validate a policy file. Throws loudly -- a bad policy must not boot. */
export function loadPolicyFile(path: string): PolicyDocument {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    throw new PolicyParseError(
      `could not read policy file: ${error instanceof Error ? error.message : String(error)}`,
      path,
    );
  }
  return parsePolicyDocument(text, path);
}
