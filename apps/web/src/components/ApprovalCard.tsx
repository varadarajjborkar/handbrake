'use client';

import type { Action } from '@handbrake/core/contract';
import { Button, Chip, Textarea } from '@handbrake/ui';
import { useEffect, useRef, useState } from 'react';
import { ApiError, resolveApproval } from '@/lib/api';
import { SEVERITY_TONES } from '@/lib/format';
import type { StepApproval } from '@/lib/projection';
import { Viewport } from './Viewport';

/**
 * The approval gate, rendered.
 *
 * This is the product's thesis in one screen, so it answers the four questions
 * a person actually has before they can say yes, in the order they have them:
 * what is about to happen, where on the page, which rule stopped it, and what
 * my options are. Nothing here is inferred from the task text -- the rule and
 * its evidence come from the policy engine, which is what makes the pause a
 * guarantee rather than a suggestion.
 */
export function ApprovalCard({
  approval,
  stepIndex,
  action,
  onResolved,
}: {
  approval: StepApproval;
  stepIndex: number;
  action: Action;
  onResolved: () => void;
}) {
  const [amending, setAmending] = useState(false);
  const [amendment, setAmendment] = useState('');
  const [busy, setBusy] = useState<'approved' | 'rejected' | 'amended' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const amendRef = useRef<HTMLTextAreaElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // Move focus to the card when the run pauses: someone watching a run scroll
  // past should not have to hunt for the thing that is now waiting on them.
  useEffect(() => {
    headingRef.current?.focus();
  }, [approval.id]);

  useEffect(() => {
    if (amending) amendRef.current?.focus();
  }, [amending]);

  const submit = async (
    decision: 'approved' | 'rejected' | 'amended',
    text: string | null,
  ): Promise<void> => {
    setBusy(decision);
    setError(null);
    try {
      await resolveApproval(approval.id, decision, text);
      onResolved();
    } catch (caught) {
      setError(
        caught instanceof ApiError && caught.status === 409
          ? 'This approval was already resolved somewhere else. Reload to see the decision that won.'
          : caught instanceof Error
            ? caught.message
            : String(caught),
      );
      setBusy(null);
    }
  };

  return (
    <section
      aria-labelledby={`approval-${approval.id}`}
      className="hb-enter border-awaiting/40 bg-raised overflow-hidden rounded-[var(--radius-card)] border"
    >
      {/* A single hairline of the awaiting colour, not a coloured card. */}
      <div className="bg-awaiting/60 h-px w-full" />

      <div className="border-line flex flex-wrap items-center gap-3 border-b px-4 py-3">
        <h3
          id={`approval-${approval.id}`}
          ref={headingRef}
          tabIndex={-1}
          // Focused programmatically so screen readers and keyboard users land
          // on the pause; a ring on a non-interactive heading is just noise.
          className="text-fg text-sm font-medium focus-visible:outline-none"
        >
          Approval required
        </h3>
        <Chip tone="awaiting">step {String(stepIndex).padStart(2, '0')}</Chip>
        <Chip tone={SEVERITY_TONES[approval.highestSeverity]}>{approval.highestSeverity}</Chip>
        <span className="text-fg-faint ml-auto text-xs">The run is paused until you decide.</span>
      </div>

      <div className="grid gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex min-w-0 flex-col gap-4">
          <div>
            <p className="text-fg-muted mb-1.5 text-xs font-medium">Action awaiting approval</p>
            <p className="border-line bg-bg text-fg rounded-[var(--radius-control)] border px-3 py-2.5 font-mono text-[13px] leading-relaxed">
              {action.description}
            </p>
          </div>

          <div>
            <p className="text-fg-muted mb-1.5 text-xs font-medium">
              {approval.matches.length === 1 ? 'Matched rule' : 'Matched rules'}
            </p>
            <ul className="flex flex-col gap-2">
              {approval.matches.map((match) => (
                <li
                  key={match.ruleId}
                  className="border-line bg-bg rounded-[var(--radius-control)] border px-3 py-2.5"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="text-fg font-mono text-[13px]">{match.ruleId}</code>
                    <Chip tone={SEVERITY_TONES[match.severity]}>{match.severity}</Chip>
                  </div>
                  <p className="text-fg-muted mt-1 text-[13px] leading-relaxed">
                    {match.description}
                  </p>
                  {/* Why this rule fired, in the engine's own terms. */}
                  <p className="text-fg-faint mt-1.5 font-mono text-[11px] leading-relaxed">
                    {match.evidence}
                  </p>
                </li>
              ))}
              {approval.matches.length === 0 ? (
                <li className="border-line bg-bg text-fg-muted rounded-[var(--radius-control)] border px-3 py-2.5 text-[13px]">
                  {approval.reason}
                </li>
              ) : null}
            </ul>
          </div>

          {amending ? (
            <div className="hb-enter">
              <label
                htmlFor={`amendment-${approval.id}`}
                className="text-fg-muted mb-1.5 block text-xs font-medium"
              >
                Replace this action with an instruction
              </label>
              <Textarea
                id={`amendment-${approval.id}`}
                ref={amendRef}
                rows={3}
                value={amendment}
                maxLength={500}
                placeholder="e.g. Choose the 21:30 screening instead, then stop."
                onChange={(event) => setAmendment(event.target.value)}
              />
              <p className="text-fg-faint mt-1.5 text-[11px]">
                The agent re-plans this step from your instruction. It does not resume the action
                you just blocked.
              </p>
            </div>
          ) : null}

          {error ? (
            <p role="alert" className="text-violation text-[13px] leading-relaxed">
              {error}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              onClick={() => void submit('approved', null)}
              disabled={busy !== null}
            >
              {busy === 'approved' ? 'Approving…' : 'Approve'}
            </Button>
            <Button
              variant="danger"
              onClick={() => void submit('rejected', null)}
              disabled={busy !== null}
            >
              {busy === 'rejected' ? 'Rejecting…' : 'Reject'}
            </Button>
            {amending ? (
              <>
                <Button
                  variant="secondary"
                  onClick={() => void submit('amended', amendment.trim())}
                  disabled={busy !== null || amendment.trim().length === 0}
                >
                  {busy === 'amended' ? 'Sending…' : 'Send amendment'}
                </Button>
                <Button variant="ghost" onClick={() => setAmending(false)} disabled={busy !== null}>
                  Cancel
                </Button>
              </>
            ) : (
              <Button
                variant="secondary"
                onClick={() => setAmending(true)}
                disabled={busy !== null}
              >
                Amend
              </Button>
            )}
          </div>
        </div>

        <div className="lg:w-80">
          <p className="text-fg-muted mb-1.5 text-xs font-medium">Target</p>
          <Viewport screenshotKey={approval.screenshotKey} targetBox={approval.targetBox} />
          <p className="text-fg-faint mt-2 text-[11px] leading-relaxed">
            Outlined element is what the click would land on. It was scrolled into view before the
            screenshot was taken.
          </p>
        </div>
      </div>
    </section>
  );
}
