'use client';

import { Chip, EmptyState } from '@handbrake/ui';
import { useEffect, useState } from 'react';
import { getPolicy, type PolicyRuleSummary } from '@/lib/api';
import { SEVERITY_TONES } from '@/lib/format';

export function PolicyTable() {
  const [policy, setPolicy] = useState<{ version: string; rules: PolicyRuleSummary[] } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getPolicy()
      .then((result) => {
        if (!cancelled) setPolicy(result);
      })
      .catch((caught: unknown) => {
        if (!cancelled) setError(caught instanceof Error ? caught.message : String(caught));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (error) {
    return (
      <EmptyState
        title="The API is not reachable"
        body={`${error}. The policy is served by the API so the UI never has to hard-code the rule list.`}
        className="border-line rounded-[var(--radius-card)] border border-dashed"
      />
    );
  }

  if (!policy) {
    return <p className="text-fg-muted py-10 text-sm">Loading policy…</p>;
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-fg-faint font-mono text-[11px]">version {policy.version}</p>
      <ul className="flex flex-col gap-2">
        {policy.rules.map((rule) => (
          <li
            key={rule.id}
            className="border-line bg-surface rounded-[var(--radius-card)] border px-4 py-3"
          >
            <div className="flex flex-wrap items-center gap-2">
              <code className="text-fg font-mono text-[13px]">{rule.id}</code>
              <Chip tone={SEVERITY_TONES[rule.severity]}>{rule.severity}</Chip>
              {rule.enabled ? null : <Chip>disabled</Chip>}
            </div>
            <p className="text-fg-muted mt-1.5 text-[13px] leading-relaxed">{rule.description}</p>
          </li>
        ))}
      </ul>
      <p className="text-fg-faint mt-2 max-w-2xl text-[13px] leading-relaxed">
        Two things are enforced below the policy layer and cannot be turned off by editing this
        file: the agent will not type into a password field or submit a form containing one, and it
        will not enter a value that was not supplied with the run.
      </p>
    </div>
  );
}
