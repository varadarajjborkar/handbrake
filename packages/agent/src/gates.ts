import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import type { ApprovalGate, ApprovalRequest, ApprovalResolution } from '@handbrake/core';

/**
 * Approval gates. Each one blocks the run until a decision is made -- that
 * blocking is the feature. A gate that returns early with a default would be a
 * gate that does nothing.
 */

/** Terminal prompt. Used by `pnpm demo` so the pause is something you feel. */
export class TerminalApprovalGate implements ApprovalGate {
  async request(request: ApprovalRequest): Promise<ApprovalResolution> {
    const rules =
      request.matches.map((m) => `${m.ruleId} (${m.severity})`).join(', ') || 'strict mode';

    stdout.write('\n');
    stdout.write('  ┌────────────────────────────────────────────────────────────\n');
    stdout.write('  │  APPROVAL REQUIRED\n');
    stdout.write('  ├────────────────────────────────────────────────────────────\n');
    stdout.write(`  │  Step ${request.stepIndex}: ${request.action.description}\n`);
    stdout.write(`  │  Matched: ${rules}\n`);
    stdout.write(`  │  ${request.reason}\n`);
    if (request.screenshotKey) {
      stdout.write(`  │  Screenshot: ${request.screenshotKey}\n`);
    }
    stdout.write('  └────────────────────────────────────────────────────────────\n');

    const rl = createInterface({ input: stdin, output: stdout });
    try {
      for (;;) {
        const answer = (await rl.question('  [a]pprove / [r]eject / [m]end > '))
          .trim()
          .toLowerCase();
        if (answer === 'a' || answer === 'approve') {
          return { decision: 'approved', amendment: null, resolvedBy: 'cli' };
        }
        if (answer === 'r' || answer === 'reject') {
          return { decision: 'rejected', amendment: null, resolvedBy: 'cli' };
        }
        if (answer === 'm' || answer === 'amend') {
          const amendment = (await rl.question('  what should it do instead? > ')).trim();
          if (amendment) return { decision: 'amended', amendment, resolvedBy: 'cli' };
        }
        stdout.write('  Please answer a, r or m.\n');
      }
    } finally {
      rl.close();
    }
  }
}

/**
 * Answers every request the same way. Used by the seed script and e2e tests,
 * where the point is to exercise the pause deterministically rather than to
 * have a human present.
 */
export class ScriptedApprovalGate implements ApprovalGate {
  private callCount = 0;

  constructor(
    private readonly resolution: ApprovalResolution,
    private readonly onRequest?: (request: ApprovalRequest) => void,
  ) {}

  get calls(): number {
    return this.callCount;
  }

  async request(request: ApprovalRequest): Promise<ApprovalResolution> {
    this.callCount += 1;
    this.onRequest?.(request);
    return this.resolution;
  }
}

/** Rejects everything. The "prove the gate actually stops it" gate. */
export class DenyingApprovalGate implements ApprovalGate {
  async request(): Promise<ApprovalResolution> {
    return { decision: 'rejected', amendment: null, resolvedBy: 'policy' };
  }
}
