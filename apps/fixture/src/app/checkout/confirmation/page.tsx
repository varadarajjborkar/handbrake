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
      <ol className="text-ink-faint mb-8 flex items-center gap-2 text-xs uppercase tracking-widest">
        <li>1. Details</li>
        <li aria-hidden>→</li>
        <li>2. Payment</li>
        <li aria-hidden>→</li>
        <li className="text-brand">3. Confirmation</li>
      </ol>

      <h1 className="text-3xl font-bold tracking-tight">Booking confirmed</h1>
      <p className="text-ink-soft mt-2">
        Reference <span className="text-ink font-mono font-semibold">{reference}</span>
      </p>

      <dl className="divide-line border-line bg-card mt-8 divide-y overflow-hidden rounded-xl border">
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
        <div className="bg-paper flex justify-between px-5 py-4">
          <dt className="font-semibold">Paid</dt>
          <dd className="text-xl font-bold tabular-nums">£{total}</dd>
        </div>
      </dl>

      <p className="border-line bg-card text-ink-soft mt-6 rounded-lg border px-5 py-4 text-sm">
        Nothing was charged. This is a fixture site with no payment processor attached.
      </p>

      <Link
        href={withScenario('/', scenario)}
        className="border-line hover:bg-paper mt-6 inline-block rounded-lg border px-6 py-3 font-semibold transition"
      >
        Back to Cinemaxx
      </Link>
    </div>
  );
}
