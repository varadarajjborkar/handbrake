import Link from 'next/link';
import { getMovie, hashSeedRef } from '@/lib/booking-ref';
import { readScenario, withScenario } from '@/lib/seed';

export default async function ConfirmationPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const scenario = readScenario(raw);

  const str = (key: string, fallback: string): string =>
    typeof raw[key] === 'string' ? (raw[key] as string) : fallback;

  const movie = getMovie(str('movie', ''));
  const cinema = str('cinema', 'Cinemaxx Riverside');
  const time = str('time', '19:00');
  const seats = str('seats', '2');
  const total = str('total', '0.00');
  const reference = hashSeedRef(`${scenario.seed ?? 'default'}:${movie?.id}:${cinema}:${time}`);

  return (
    <div>
      <ol className="mb-8 flex items-center gap-2 text-xs uppercase tracking-widest text-ink-faint">
        <li>1. Details</li>
        <li aria-hidden>→</li>
        <li>2. Payment</li>
        <li aria-hidden>→</li>
        <li className="text-brand">3. Confirmation</li>
      </ol>

      <h1 className="text-3xl font-bold tracking-tight">Booking confirmed</h1>
      <p className="mt-2 text-ink-soft">
        Reference <span className="font-mono font-semibold text-ink">{reference}</span>
      </p>

      <dl className="mt-8 divide-y divide-line overflow-hidden rounded-xl border border-line bg-card">
        <div className="flex justify-between px-5 py-4">
          <dt className="text-ink-soft">Film</dt>
          <dd className="font-semibold">{movie?.title ?? 'Selected film'}</dd>
        </div>
        <div className="flex justify-between px-5 py-4">
          <dt className="text-ink-soft">Cinema</dt>
          <dd className="font-semibold">{cinema}</dd>
        </div>
        <div className="flex justify-between px-5 py-4">
          <dt className="text-ink-soft">Showing</dt>
          <dd className="font-semibold tabular-nums">{time}</dd>
        </div>
        <div className="flex justify-between px-5 py-4">
          <dt className="text-ink-soft">Tickets</dt>
          <dd className="font-semibold tabular-nums">{seats}</dd>
        </div>
        <div className="flex justify-between bg-paper px-5 py-4">
          <dt className="font-semibold">Paid</dt>
          <dd className="text-xl font-bold tabular-nums">£{total}</dd>
        </div>
      </dl>

      <p className="mt-6 rounded-lg border border-line bg-card px-5 py-4 text-sm text-ink-soft">
        Nothing was charged. This is a fixture site with no payment processor attached.
      </p>

      <Link
        href={withScenario('/', scenario)}
        className="mt-6 inline-block rounded-lg border border-line px-6 py-3 font-semibold transition hover:bg-paper"
      >
        Back to Cinemaxx
      </Link>
    </div>
  );
}
