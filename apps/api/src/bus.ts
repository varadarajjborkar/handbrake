import type { Redis } from 'ioredis';
import type {
  ApprovalGate,
  ApprovalRequest,
  ApprovalResolution,
  EventPayloads,
  EventType,
  RunEvent,
  RunEventEmitter,
  RunStore,
} from '@handbrake/core';

/**
 * Redis pub/sub bridge between the worker (which produces events and waits for
 * approvals) and the API (which streams events to browsers and receives
 * approval decisions).
 *
 * Postgres is the source of truth for both. Redis only carries the *nudge* --
 * so a dropped message costs latency, never correctness: SSE clients replay
 * missed events from the events table by sequence, and the approval gate falls
 * back to polling the row it is waiting on.
 */

export const eventChannel = (runId: string): string => `handbrake:events:${runId}`;
export const approvalChannel = (approvalId: string): string => `handbrake:approval:${approvalId}`;

/** Persists an event, then publishes it for any live listeners. */
export function createEventEmitter(args: {
  runId: string;
  store: RunStore;
  redis: Redis;
}): RunEventEmitter {
  return {
    emit: async <T extends EventType>(type: T, payload: EventPayloads[T]) => {
      const event = await args.store.appendEvent(args.runId, type, payload);
      // Publish failures must not fail the run -- the event is already durable.
      await args.redis.publish(eventChannel(args.runId), JSON.stringify(event)).catch(() => {});
      return event;
    },
  };
}

export function parseEvent(raw: string): RunEvent | null {
  try {
    return JSON.parse(raw) as RunEvent;
  } catch {
    return null;
  }
}

export interface RedisApprovalGateOptions {
  store: RunStore;
  subscriber: Redis;
  timeoutMs: number;
  /** How often to re-read the row if no message arrives. */
  pollIntervalMs?: number;
}

/**
 * Blocks the worker until a human decides.
 *
 * Subscribes for the fast path and polls the database as a safety net. The
 * polling is what makes an approval survive a Redis restart, an API redeploy,
 * or the reviewer taking twenty minutes to come back to their desk -- the run
 * is still sitting there, still paused, and still resumable.
 */
export class RedisApprovalGate implements ApprovalGate {
  constructor(private readonly options: RedisApprovalGateOptions) {}

  async request(request: ApprovalRequest): Promise<ApprovalResolution> {
    const pending = await this.options.store.getPendingApproval(request.runId);
    if (!pending) {
      throw new Error(`no pending approval found for run ${request.runId}`);
    }

    const channel = approvalChannel(pending.id);
    const pollInterval = this.options.pollIntervalMs ?? 2000;

    return new Promise<ApprovalResolution>((resolve, reject) => {
      let settled = false;

      const finish = (resolution: ApprovalResolution): void => {
        if (settled) return;
        settled = true;
        clearInterval(poller);
        clearTimeout(timer);
        this.options.subscriber.off('message', onMessage);
        void this.options.subscriber.unsubscribe(channel).catch(() => {});
        resolve(resolution);
      };

      const fail = (error: Error): void => {
        if (settled) return;
        settled = true;
        clearInterval(poller);
        clearTimeout(timer);
        this.options.subscriber.off('message', onMessage);
        void this.options.subscriber.unsubscribe(channel).catch(() => {});
        reject(error);
      };

      const onMessage = (incoming: string, raw: string): void => {
        if (incoming !== channel) return;
        try {
          const parsed = JSON.parse(raw) as ApprovalResolution;
          finish(parsed);
        } catch {
          // Malformed message: ignore and let the poller settle it.
        }
      };

      const poller = setInterval(() => {
        void (async () => {
          const approval = await this.options.store.getApproval(pending.id).catch(() => null);
          if (approval?.resolvedAt && approval.decision) {
            finish({
              decision: approval.decision,
              amendment: approval.amendment,
              resolvedBy: approval.resolvedBy,
            });
          }
        })();
      }, pollInterval);

      const timer = setTimeout(() => {
        fail(
          new Error(
            `no decision after ${Math.round(this.options.timeoutMs / 1000)}s; the run was abandoned rather than proceeding unapproved`,
          ),
        );
      }, this.options.timeoutMs);

      this.options.subscriber.on('message', onMessage);
      this.options.subscriber.subscribe(channel).catch((error: unknown) => {
        // Subscription failed: the poller alone still resolves this, so log and
        // carry on rather than failing an otherwise healthy run.
        void error;
      });
    });
  }
}
