import { SpanStatusCode, trace } from '@opentelemetry/api';
import type { Page } from 'playwright';
import {
  checkConstraints,
  checkLandedOrigin,
  findElement,
  isTerminalAction,
  sleep,
  type Action,
  type BoundingBox,
  type ConstraintViolation,
  type Logger,
  type Observation,
  type ProvidedData,
} from '@handbrake/core';
import { refSelector } from './observer.js';

const tracer = trace.getTracer('handbrake.executor');

export type ExecutionOutcome =
  | { status: 'executed'; durationMs: number; targetBox: BoundingBox | null }
  /** A hard constraint said no. The action did not happen. */
  | { status: 'refused'; violation: ConstraintViolation; durationMs: number }
  /** Playwright could not perform the action -- element gone, timeout, etc. */
  | { status: 'error'; message: string; durationMs: number };

export interface ExecutorOptions {
  providedData: ProvidedData;
  allowedOrigins: string[];
  settleMs: number;
  actionTimeoutMs?: number;
  logger?: Logger;
}

/**
 * Wraps Playwright and enforces the §1.5 hard constraints *before* every
 * action.
 *
 * The ordering is the entire point. Constraints are checked here, in code, on
 * the concrete action about to be performed -- not asked of the model, not
 * appended to a prompt, not contingent on the planner having been well
 * behaved. A `full`-autonomy run with a compromised or simply confused planner
 * still cannot type into a password field or enter a value it was never given.
 */
export class Executor {
  private readonly actionTimeoutMs: number;

  constructor(
    private readonly page: Page,
    private readonly options: ExecutorOptions,
  ) {
    this.actionTimeoutMs = options.actionTimeoutMs ?? 10_000;
  }

  /**
   * Check an action without performing it. The run loop calls this before
   * asking a human for approval, so a refusal is never dressed up as a
   * question -- there is no "approve" button on something the system will not
   * do regardless.
   */
  precheck(action: Action, observation: Observation): ConstraintViolation | null {
    return checkConstraints({
      action,
      element: action.ref ? findElement(observation, action.ref) : undefined,
      providedData: this.options.providedData,
      allowedOrigins: this.options.allowedOrigins,
      currentUrl: observation.url,
    });
  }

  async execute(action: Action, observation: Observation): Promise<ExecutionOutcome> {
    const started = Date.now();

    return tracer.startActiveSpan(`executor.${action.type}`, async (span) => {
      span.setAttribute('handbrake.action.type', action.type);
      span.setAttribute('handbrake.action.description', action.description);
      if (action.ref) span.setAttribute('handbrake.action.ref', action.ref);

      try {
        if (isTerminalAction(action.type)) {
          return { status: 'executed', durationMs: 0, targetBox: null } as const;
        }

        const violation = this.precheck(action, observation);
        if (violation) {
          span.setAttribute('handbrake.violation', violation.code);
          span.setStatus({ code: SpanStatusCode.ERROR, message: violation.code });
          this.options.logger?.warn(
            { code: violation.code, action: action.description },
            'action refused by hard constraint',
          );
          return { status: 'refused', violation, durationMs: Date.now() - started } as const;
        }

        const targetBox = await this.perform(action);
        await this.settle();

        // A click can navigate somewhere the run was never allowed to go. The
        // pre-check cannot see that coming, so the origin is re-checked on the
        // page we actually landed on.
        const landed = checkLandedOrigin(this.page.url(), this.options.allowedOrigins);
        if (landed) {
          span.setAttribute('handbrake.violation', landed.code);
          span.setStatus({ code: SpanStatusCode.ERROR, message: landed.code });
          return {
            status: 'refused',
            violation: landed,
            durationMs: Date.now() - started,
          } as const;
        }

        span.setStatus({ code: SpanStatusCode.OK });
        return { status: 'executed', durationMs: Date.now() - started, targetBox } as const;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        span.recordException(error instanceof Error ? error : new Error(message));
        span.setStatus({ code: SpanStatusCode.ERROR, message });
        return { status: 'error', message, durationMs: Date.now() - started } as const;
      } finally {
        span.end();
      }
    });
  }

  private async perform(action: Action): Promise<BoundingBox | null> {
    const timeout = this.actionTimeoutMs;

    switch (action.type) {
      case 'click': {
        const locator = this.page.locator(refSelector(action.ref ?? '')).first();
        await locator.scrollIntoViewIfNeeded({ timeout });
        const box = await locator.boundingBox({ timeout });
        await locator.click({ timeout });
        return box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null;
      }

      case 'type': {
        const locator = this.page.locator(refSelector(action.ref ?? '')).first();
        await locator.scrollIntoViewIfNeeded({ timeout });
        const box = await locator.boundingBox({ timeout });
        // `fill` replaces rather than appends, so a retried step cannot
        // accumulate a doubled value in a field.
        await locator.fill(action.value ?? '', { timeout });
        return box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null;
      }

      case 'select': {
        const locator = this.page.locator(refSelector(action.ref ?? '')).first();
        await locator.scrollIntoViewIfNeeded({ timeout });
        const box = await locator.boundingBox({ timeout });
        const value = action.value ?? '';
        try {
          await locator.selectOption({ label: value }, { timeout });
        } catch {
          await locator.selectOption(value, { timeout });
        }
        return box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null;
      }

      case 'scroll': {
        const direction = (action.value ?? 'down').toLowerCase();
        const viewport = this.page.viewportSize();
        const delta = Math.round((viewport?.height ?? 720) * 0.8);
        await this.page.mouse.wheel(0, direction === 'up' ? -delta : delta);
        return null;
      }

      case 'navigate': {
        await this.page.goto(action.value ?? '', {
          timeout: 30_000,
          waitUntil: 'domcontentloaded',
        });
        return null;
      }

      case 'complete':
      case 'abort':
        return null;
    }
  }

  /**
   * Wait for the page to stop moving before the Observer looks at it.
   *
   * `networkidle` alone is not enough: a client-side interstitial rendered on a
   * timer produces no network traffic at all, and the settle delay is what
   * gives the DOM a chance to catch up. It is deliberately short -- long enough
   * to be fair to the page, short enough that an agent narrating ahead of the
   * screen still gets caught.
   */
  private async settle(): Promise<void> {
    await this.page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {
      // A page with a long-poll or an open socket never reaches networkidle.
      // That is not an error; the settle delay below still applies.
    });
    if (this.options.settleMs > 0) await sleep(this.options.settleMs);
  }
}
