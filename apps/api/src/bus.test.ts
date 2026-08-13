import type { RunEvent } from '@handbrake/core';
import { describe, expect, it } from 'vitest';
import { approvalChannel, eventChannel, parseEvent } from './bus.js';
import { corsOrigins, type Env } from './env.js';

describe('pub/sub channels', () => {
  it('scopes event channels to a single run', () => {
    expect(eventChannel('run-a')).not.toBe(eventChannel('run-b'));
    expect(eventChannel('run-a')).toBe('handbrake:events:run-a');
  });

  it('scopes approval channels to a single approval', () => {
    expect(approvalChannel('appr-1')).toBe('handbrake:approval:appr-1');
  });
});

describe('parseEvent', () => {
  it('round-trips a published event', () => {
    const event: RunEvent = {
      id: '42',
      runId: '11111111-1111-4111-8111-111111111111',
      type: 'step.verified',
      payload: { stepIndex: 3, verdict: 'disagree', reason: 'the page differs', claim: 'a claim' },
      createdAt: new Date().toISOString(),
    };

    expect(parseEvent(JSON.stringify(event))).toEqual(event);
  });

  it('returns null rather than throwing on a malformed message', () => {
    // Redis carries the nudge, not the truth. A garbled frame must not be able
    // to tear down an SSE stream that a paused run is depending on.
    expect(parseEvent('{not json')).toBeNull();
    expect(parseEvent('')).toBeNull();
  });
});

describe('corsOrigins', () => {
  const env = (WEB_ORIGIN: string): Env => ({ WEB_ORIGIN }) as Env;

  it('splits a comma-separated list and trims it', () => {
    expect(corsOrigins(env('http://localhost:3000, https://app.example'))).toEqual([
      'http://localhost:3000',
      'https://app.example',
    ]);
  });

  it('drops empty entries rather than allowing an empty origin', () => {
    expect(corsOrigins(env('http://localhost:3000,,'))).toEqual(['http://localhost:3000']);
  });
});
