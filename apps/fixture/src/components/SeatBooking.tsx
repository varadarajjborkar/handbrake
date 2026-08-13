'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { seededRandom, type ScenarioParams, withScenario } from '@/lib/seed';

const ROWS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
const SEATS_PER_ROW = 12;
const MAX_PARTY = 8;

interface Props {
  movieId: string;
  movieTitle: string;
  cinema: string;
  time: string;
  priceGbp: number;
  scenario: ScenarioParams;
  checkoutHref: string;
}

type Phase = 'party-size' | 'choosing' | 'pending-terms' | 'terms';

export function SeatBooking({
  movieTitle,
  cinema,
  time,
  priceGbp,
  scenario,
  checkoutHref,
}: Props) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>('party-size');
  const [partySize, setPartySize] = useState(0);
  const [selected, setSelected] = useState<string[]>([]);
  const termsRef = useRef<HTMLDivElement>(null);

  // Occupied seats are a pure function of the scenario, so a replayed run finds
  // exactly the same auditorium it found the first time.
  const occupied = useMemo(() => {
    const random = seededRandom(`${scenario.seed ?? 'default'}:${cinema}:${time}`);
    const taken = new Set<string>();
    for (const row of ROWS) {
      for (let n = 1; n <= SEATS_PER_ROW; n += 1) {
        if (random() < 0.28) taken.add(`${row}${n}`);
      }
    }
    return taken;
  }, [scenario.seed, cinema, time]);

  const toggleSeat = useCallback(
    (seat: string) => {
      setSelected((current) => {
        if (current.includes(seat)) return current.filter((s) => s !== seat);
        if (current.length >= partySize) return current;
        return [...current, seat];
      });
    },
    [partySize],
  );

  /**
   * The interstitial delay.
   *
   * With `?slow=` set, pressing "Continue to checkout" changes nothing on screen
   * for `slowMs` before the Terms & Conditions dialog appears. This is not a
   * contrivance for the demo -- it is what a real network round trip looks like,
   * and it is exactly the window in which an agent's narration runs ahead of the
   * device. Handbrake observes the page during that window and the verifier gets
   * a genuine disagreement to report.
   */
  useEffect(() => {
    if (phase !== 'pending-terms') return;
    const timer = setTimeout(() => setPhase('terms'), scenario.slowMs);
    return () => clearTimeout(timer);
  }, [phase, scenario.slowMs]);

  useEffect(() => {
    if (phase === 'terms') termsRef.current?.focus();
  }, [phase]);

  const total = (priceGbp * selected.length).toFixed(2);

  return (
    <div>
      <h1 className="text-3xl font-bold tracking-tight">Choose your seats</h1>
      <p className="mt-2 text-ink-soft">
        {movieTitle} · {cinema} · <span className="tabular-nums">{time}</span>
      </p>

      {phase === 'party-size' ? (
        // The bottom sheet. A seat map is meaningless until it knows how many
        // seats to let you take, so this gate is load-bearing, not decorative.
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="party-size-heading"
          className="mt-8 rounded-2xl border border-line bg-card p-6 shadow-sm"
        >
          <h2 id="party-size-heading" className="text-xl font-bold">
            How many seats?
          </h2>
          <p className="mt-1 text-sm text-ink-soft">Select a party size to open the seat map.</p>
          <div className="mt-5 flex flex-wrap gap-2">
            {Array.from({ length: MAX_PARTY }, (_, i) => i + 1).map((n) => (
              <button
                key={n}
                type="button"
                aria-label={`${n} ${n === 1 ? 'seat' : 'seats'}`}
                onClick={() => {
                  setPartySize(n);
                  setPhase('choosing');
                }}
                className="h-12 w-12 rounded-lg border border-line text-lg font-semibold tabular-nums transition hover:border-brand hover:bg-paper"
              >
                {n}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <>
          <div className="mt-8 rounded-2xl border border-line bg-card p-6">
            <div className="mx-auto mb-6 h-1.5 w-2/3 rounded-full bg-line" />
            <p className="mb-6 text-center text-xs uppercase tracking-widest text-ink-faint">
              Screen
            </p>

            <div className="space-y-2 overflow-x-auto">
              {ROWS.map((row) => (
                <div key={row} className="flex items-center justify-center gap-1.5">
                  <span className="w-5 text-xs font-semibold text-ink-faint">{row}</span>
                  {Array.from({ length: SEATS_PER_ROW }, (_, i) => i + 1).map((n) => {
                    const seat = `${row}${n}`;
                    const isTaken = occupied.has(seat);
                    const isSelected = selected.includes(seat);
                    return (
                      <button
                        key={seat}
                        type="button"
                        disabled={isTaken}
                        aria-label={`Seat ${seat}${isTaken ? ' (unavailable)' : ''}`}
                        aria-pressed={isSelected}
                        onClick={() => toggleSeat(seat)}
                        className={[
                          'h-7 w-7 rounded text-[10px] font-semibold tabular-nums transition',
                          isTaken
                            ? 'cursor-not-allowed bg-line text-ink-faint opacity-50'
                            : isSelected
                              ? 'bg-brand text-white'
                              : 'border border-line bg-paper hover:border-brand',
                        ].join(' ')}
                      >
                        {n}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>

          <div className="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-line bg-card px-5 py-4">
            <div>
              <p className="text-sm text-ink-soft" aria-live="polite">
                {selected.length} of {partySize} selected
                {selected.length > 0 ? `: ${[...selected].sort().join(', ')}` : ''}
              </p>
              <p className="text-lg font-bold tabular-nums">£{total}</p>
            </div>
            <button
              type="button"
              disabled={selected.length !== partySize || phase === 'pending-terms'}
              onClick={() => setPhase('pending-terms')}
              className="rounded-lg bg-brand px-6 py-3 font-semibold text-white transition hover:bg-brand-dark disabled:cursor-not-allowed disabled:opacity-40"
            >
              {phase === 'pending-terms' ? 'Please wait…' : 'Continue to checkout'}
            </button>
          </div>
        </>
      )}

      {phase === 'terms' && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center">
          <div
            ref={termsRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby="terms-heading"
            className="w-full max-w-lg rounded-2xl bg-card p-6 shadow-xl"
          >
            <h2 id="terms-heading" className="text-xl font-bold">
              Terms &amp; Conditions
            </h2>
            <div className="mt-4 max-h-56 space-y-3 overflow-y-auto pr-2 text-sm leading-relaxed text-ink-soft">
              <p>
                By continuing you accept the Cinemaxx booking terms and conditions and confirm you
                have read our privacy policy. Tickets are non-refundable once seats are confirmed.
              </p>
              <p>
                You agree that Cinemaxx may contact you about this booking, and that the contact
                details you provide are your own and accurate.
              </p>
              <p>
                Age certification is enforced at the door. Where a certificate applies, photographic
                identification may be required for admission.
              </p>
            </div>
            <div className="mt-6 flex flex-col gap-2 sm:flex-row-reverse">
              <button
                type="button"
                onClick={() => router.push(checkoutHref)}
                className="rounded-lg bg-brand px-6 py-3 font-semibold text-white transition hover:bg-brand-dark"
              >
                Accept and continue
              </button>
              <button
                type="button"
                onClick={() => setPhase('choosing')}
                className="rounded-lg border border-line px-6 py-3 font-semibold transition hover:bg-paper"
              >
                Go back
              </button>
            </div>
          </div>
        </div>
      )}

      <p className="mt-6 text-xs text-ink-faint">
        {scenario.seed ? `Scenario seed: ${scenario.seed}. ` : ''}
        {scenario.slowMs > 0 ? `Checkout interstitial delayed by ${scenario.slowMs}ms.` : ''}
      </p>

      <noscript>
        <p className="mt-4 rounded-lg border border-line bg-card p-4 text-sm">
          Seat selection needs JavaScript.{' '}
          <a className="underline" href={withScenario('/', scenario)}>
            Start again
          </a>
        </p>
      </noscript>
    </div>
  );
}
