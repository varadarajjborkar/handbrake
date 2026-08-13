'use client';

import { eventTypeSchema, type Run, type RunEvent } from '@handbrake/core/contract';
import { useEffect, useMemo, useRef, useState } from 'react';
import { getHistory, getRun, streamUrl } from './api';
import { project, type RunProjection } from './projection';

export type StreamState = 'connecting' | 'live' | 'closed' | 'error';

export interface RunStream {
  run: Run | null;
  events: RunEvent[];
  projection: RunProjection;
  state: StreamState;
  loadError: string | null;
  /** Re-read the run row, e.g. after resolving an approval. */
  refreshRun: () => void;
}

/**
 * One SSE connection per run.
 *
 * The API replays everything after `Last-Event-ID` on reconnect, and the
 * browser sends that header automatically, so a dropped connection cannot lose
 * a divergence or -- much worse -- an approval request the run is still blocked
 * on. Events are still keyed by id here, because a replay that overlaps what we
 * already have must not double-render the timeline.
 */
export function useRunStream(runId: string): RunStream {
  const [run, setRun] = useState<Run | null>(null);
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [state, setState] = useState<StreamState>('connecting');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const seen = useRef<Set<string>>(new Set());

  // The run row: status, task, autonomy, provided-data keys.
  useEffect(() => {
    let cancelled = false;
    getRun(runId)
      .then(({ run: fetched }) => {
        if (!cancelled) setRun(fetched);
      })
      .catch((error: unknown) => {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : String(error));
      });
    return () => {
      cancelled = true;
    };
  }, [runId, refreshToken]);

  useEffect(() => {
    let cancelled = false;
    let source: EventSource | null = null;

    const ingest = (incoming: RunEvent[]): void => {
      const fresh = incoming.filter((event) => !seen.current.has(event.id));
      if (fresh.length === 0) return;
      for (const event of fresh) seen.current.add(event.id);
      setEvents((current) => [...current, ...fresh].sort((a, b) => Number(a.id) - Number(b.id)));
    };

    // History first, so a completed run renders immediately and a live one
    // starts from a full picture rather than mid-sentence.
    getHistory(runId)
      .then((history) => {
        if (cancelled) return;
        ingest(history);

        source = new EventSource(streamUrl(runId));
        source.onopen = () => setState('live');
        source.onerror = () => {
          // EventSource reconnects on its own; this is a status, not a failure.
          setState((current) => (current === 'live' ? 'connecting' : current));
        };

        for (const type of eventTypeSchema.options) {
          source.addEventListener(type, (message: MessageEvent<string>) => {
            try {
              ingest([JSON.parse(message.data) as RunEvent]);
            } catch {
              // A malformed frame is not worth tearing the stream down for.
            }
          });
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setLoadError(error instanceof Error ? error.message : String(error));
          setState('error');
        }
      });

    return () => {
      cancelled = true;
      source?.close();
      setState('closed');
    };
  }, [runId]);

  const projection = useMemo(() => project(events), [events]);

  // A terminal event means nothing more is coming; re-read the row so the
  // header shows the final status rather than a stale `running`.
  useEffect(() => {
    if (projection.terminalStatus) setRefreshToken((value) => value + 1);
  }, [projection.terminalStatus]);

  return {
    run,
    events,
    projection,
    state,
    loadError,
    refreshRun: () => setRefreshToken((value) => value + 1),
  };
}
