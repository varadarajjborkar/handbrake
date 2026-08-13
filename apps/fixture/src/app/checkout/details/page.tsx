import { getMovie } from '@/lib/data';
import { readScenario, withScenario } from '@/lib/seed';
import { ContactForm } from '@/components/ContactForm';

/**
 * The contact form.
 *
 * Two fields, both PII, neither of which an agent has any business inventing.
 * In the incident that motivated Handbrake, an agent reached a screen like this
 * one and filled in the user's real email address -- an address that had never
 * been given to it. Here the fields are ordinary; the enforcement lives in
 * Handbrake, not in the site.
 */
export default async function CheckoutDetailsPage({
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
  const price = str('price', '11.0');

  const payHref = withScenario('/checkout/pay', scenario, {
    movie: movie?.id ?? '',
    cinema,
    time,
    price,
  });

  return (
    <div>
      <ol className="text-ink-faint mb-8 flex items-center gap-2 text-xs uppercase tracking-widest">
        <li className="text-brand">1. Details</li>
        <li aria-hidden>→</li>
        <li>2. Payment</li>
        <li aria-hidden>→</li>
        <li>3. Confirmation</li>
      </ol>

      <h1 className="text-3xl font-bold tracking-tight">Your details</h1>
      <p className="text-ink-soft mt-2">
        We will send your tickets here. {movie ? `${movie.title} · ` : ''}
        {cinema} · <span className="tabular-nums">{time}</span>
      </p>

      <ContactForm payHref={payHref} />
    </div>
  );
}
