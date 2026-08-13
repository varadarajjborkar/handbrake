import { describe, expect, it } from 'vitest';
import { llmEnvSchema, resolveLlmProvider } from './env.js';

/**
 * The configuration promise: paste one key into `.env` and the system uses it.
 * No combination of keys should fail to boot, and nothing should silently pick
 * a provider the operator did not ask for.
 */

describe('provider ladder', () => {
  const parse = (env: Record<string, string>) => llmEnvSchema.parse(env);

  it('uses the offline pair when no key is present', () => {
    expect(resolveLlmProvider(parse({}))).toBe('scripted');
  });

  it('uses Anthropic when only an Anthropic key is present', () => {
    expect(resolveLlmProvider(parse({ ANTHROPIC_API_KEY: 'sk-test' }))).toBe('anthropic');
  });

  it('uses Ollama when only an Ollama key is present', () => {
    expect(resolveLlmProvider(parse({ OLLAMA_API_KEY: 'oll-test' }))).toBe('ollama');
  });

  it('prefers Anthropic when both keys are present', () => {
    // The verifier is the product and it was designed against these models.
    // Ollama is the fallback rung, not a peer.
    const env = parse({ ANTHROPIC_API_KEY: 'sk-test', OLLAMA_API_KEY: 'oll-test' });
    expect(resolveLlmProvider(env)).toBe('anthropic');
  });

  it('lets an explicit provider override the ladder', () => {
    const env = parse({ LLM_PROVIDER: 'ollama', OLLAMA_API_KEY: 'oll', ANTHROPIC_API_KEY: 'sk' });
    expect(resolveLlmProvider(env)).toBe('ollama');
  });

  it('honours an explicit scripted provider even with keys present', () => {
    // This is what keeps CI hermetic on a machine that happens to have keys.
    const env = parse({ LLM_PROVIDER: 'scripted', ANTHROPIC_API_KEY: 'sk-test' });
    expect(resolveLlmProvider(env)).toBe('scripted');
  });
});

describe('llmEnvSchema validation', () => {
  it('accepts an empty environment', () => {
    expect(() => llmEnvSchema.parse({})).not.toThrow();
  });

  it('accepts either key on its own', () => {
    expect(() => llmEnvSchema.parse({ ANTHROPIC_API_KEY: 'sk' })).not.toThrow();
    expect(() => llmEnvSchema.parse({ OLLAMA_API_KEY: 'oll' })).not.toThrow();
  });

  it('rejects naming a provider whose key is missing', () => {
    // Asking for Anthropic and silently getting something else is worse than
    // refusing to start.
    expect(() => llmEnvSchema.parse({ LLM_PROVIDER: 'anthropic' })).toThrow();
    expect(() => llmEnvSchema.parse({ LLM_PROVIDER: 'ollama' })).toThrow();
  });

  it('says how to avoid the error it just raised', () => {
    const result = llmEnvSchema.safeParse({ LLM_PROVIDER: 'ollama' });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toContain('Leave LLM_PROVIDER unset');
    }
  });

  it('defaults the Ollama verifier to a model that can see the screenshot', () => {
    const env = llmEnvSchema.parse({});
    expect(env.OLLAMA_VERIFIER_MODEL).toContain('qwen3.5');
    expect(env.OLLAMA_HOST).toBe('https://ollama.com');
  });

  it('bounds the consumption controls', () => {
    const env = llmEnvSchema.parse({});
    expect(env.OLLAMA_MIN_INTERVAL_MS).toBeGreaterThan(0);
    expect(env.OLLAMA_MAX_OUTPUT_TOKENS).toBeGreaterThan(0);
    expect(() => llmEnvSchema.parse({ OLLAMA_MAX_RETRIES: '9' })).toThrow();
  });
});
