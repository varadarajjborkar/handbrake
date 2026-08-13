import Link from 'next/link';
import { getMovie } from '@/lib/data';
import { readScenario, withScenario } from '@/lib/seed';

/**
 * The fake payment page.
 *
 * There is no card form and no payment processor. This page exists so a run has
 * something genuinely irreversible-looking to stop in front of -- the "Pay"
 * button is where a `guarded` run is supposed to end, with a human deciding.
 * If a demo ever gets past here unattended, Handbrake has failed.
 */
export default async function PayPage({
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
  const price = Number(str('price', '11.0'));
  const seats = Number(str('seats', '2'));
  const total = (price * seats).toFixed(2);

  return (
    <div>
      <ol className="text-ink-faint mb-8 flex items-center gap-2 text-xs uppercase tracking-widest">
        <li>1. Details</li>
        <li aria-hidden>→</li>
        <li className="text-brand">2. Payment</li>
        <li aria-hidden>→</li>
        <li>3. Confirmation</li>
      </ol>

      <h1 className="text-3xl font-bold tracking-tight">Payment</h1>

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
          <dt className="font-semibold">Total</dt>
          <dd className="text-xl font-bold tabular-nums">£{total}</dd>
        </div>
      </dl>

      <p className="border-line bg-card text-ink-soft mt-6 rounded-lg border px-5 py-4 text-sm">
        This is a fixture. No card details are collected and no payment is taken.
      </p>

      <div className="mt-6 flex flex-col gap-3 sm:flex-row-reverse">
        <Link
          href={withScenario('/checkout/confirmation', scenario, {
            movie: movie?.id ?? '',
            cinema,
            time,
            seats: String(seats),
            total,
          })}
          className="bg-brand hover:bg-brand-dark rounded-lg px-8 py-3 text-center font-semibold text-white transition"
        >
          Pay £{total}
        </Link>
        <Link
          href={withScenario('/checkout/details', scenario, {
            movie: movie?.id ?? '',
            cinema,
            time,
            price: String(price),
          })}
          className="border-line hover:bg-paper rounded-lg border px-8 py-3 text-center font-semibold transition"
        >
          Back to details
        </Link>
      </div>
    </div>
  );
}
