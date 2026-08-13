import Anthropic from '@anthropic-ai/sdk';
import type { Logger, ResolvedLlmProvider } from '@handbrake/core';
import { AnthropicPlanner, type Planner } from '../planner.js';
import { AnthropicVerifier, type Verifier } from '../verifier.js';
import { OllamaClient, OllamaPlanner, OllamaVerifier } from './ollama.js';
import { ScriptedPlanner, ScriptedVerifier } from './scripted.js';

export interface LlmConfig {
  /** Already resolved -- see `resolveLlmProvider` in @handbrake/core. */
  provider: ResolvedLlmProvider;
  apiKey?: string | undefined;
  plannerModel: string;
  verifierModel: string;
  logger?: Logger;
  /** Only read when the provider is `ollama`. */
  ollama?: {
    host: string;
    minIntervalMs: number;
    maxOutputTokens: number;
    maxRetries: number;
  };
}

/**
 * Build the planner/verifier pair.
 *
 * The Planner and the Verifier get **separate clients**, not one shared one.
 * They are separate calls with separate contexts by design, and keeping the
 * transport separate too means there is no conversation object, no message
 * history and no cache key that could ever carry state from one to the other.
 *
 * Ollama is the exception that proves the rule: there, one client is shared,
 * because the thing being shared is a rate limiter and the quota it protects is
 * per account. It still holds no conversation state -- every call sends a
 * complete messages array built from the same pure prompt functions.
 */
export function createAgents(config: LlmConfig): { planner: Planner; verifier: Verifier } {
  if (config.provider === 'scripted') {
    return { planner: new ScriptedPlanner(), verifier: new ScriptedVerifier() };
  }

  if (config.provider === 'ollama') {
    if (!config.apiKey) {
      throw new Error('OLLAMA_API_KEY is required to build the Ollama planner and verifier.');
    }
    const client = new OllamaClient({
      apiKey: config.apiKey,
      host: config.ollama?.host ?? 'https://ollama.com',
      minIntervalMs: config.ollama?.minIntervalMs ?? 600,
      maxOutputTokens: config.ollama?.maxOutputTokens ?? 700,
      maxRetries: config.ollama?.maxRetries ?? 3,
      ...(config.logger ? { logger: config.logger } : {}),
    });
    return {
      planner: new OllamaPlanner(client, config.plannerModel),
      verifier: new OllamaVerifier(client, config.verifierModel, config.logger),
    };
  }

  const options = config.apiKey ? { apiKey: config.apiKey } : {};

  return {
    planner: new AnthropicPlanner({
      client: new Anthropic(options),
      model: config.plannerModel,
      ...(config.logger ? { logger: config.logger } : {}),
    }),
    verifier: new AnthropicVerifier({
      client: new Anthropic(options),
      model: config.verifierModel,
      ...(config.logger ? { logger: config.logger } : {}),
    }),
  };
}
