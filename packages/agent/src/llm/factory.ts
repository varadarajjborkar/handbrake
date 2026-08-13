import Anthropic from '@anthropic-ai/sdk';
import type { Logger } from '@handbrake/core';
import { AnthropicPlanner, type Planner } from '../planner.js';
import { AnthropicVerifier, type Verifier } from '../verifier.js';
import { ScriptedPlanner, ScriptedVerifier } from './scripted.js';

export interface LlmConfig {
  provider: 'anthropic' | 'scripted';
  apiKey?: string | undefined;
  plannerModel: string;
  verifierModel: string;
  logger?: Logger;
}

/**
 * Build the planner/verifier pair.
 *
 * The Planner and the Verifier get **separate clients**, not one shared one.
 * They are separate calls with separate contexts by design, and keeping the
 * transport separate too means there is no conversation object, no message
 * history and no cache key that could ever carry state from one to the other.
 */
export function createAgents(config: LlmConfig): { planner: Planner; verifier: Verifier } {
  if (config.provider === 'scripted') {
    return { planner: new ScriptedPlanner(), verifier: new ScriptedVerifier() };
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
