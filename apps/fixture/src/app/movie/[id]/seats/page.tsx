import Link from 'next/link';
import { notFound } from 'next/navigation';
import { SeatBooking } from '@/components/SeatBooking';
import { getMovie } from '@/lib/data';
import { readScenario, withScenario } from '@/lib/seed';

export default async function SeatsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const raw = await searchParams;
  const scenario = readScenario(raw);
  const movie = getMovie(id);
  if (!movie) notFound();

  const str = (key: string, fallback: string): string =>
    typeof raw[key] === 'string' ? (raw[key] as string) : fallback;

  const cinema = str('cinema', 'Cinemaxx Riverside');
  const time = str('time', '19:00');
  const price = Number(str('price', '11.0'));
  const citySlug = str('city', 'london');
  const regionSlug = str('region', 'central');

  const checkoutHref = withScenario('/checkout/details', scenario, {
    movie: movie.id,
    cinema,
    time,
    price: String(price),
  });

  return (
    <div>
      <nav aria-label="Breadcrumb" className="text-ink-faint mb-6 text-sm">
        <Link
          href={withScenario(`/movie/${movie.id}`, scenario, {
            city: citySlug,
            region: regionSlug,
          })}
          className="hover:text-brand"
        >
          {movie.title}
        </Link>
        <span className="px-2">/</span>
        <span className="text-ink">Seats</span>
      </nav>

      <SeatBooking
        movieId={movie.id}
        movieTitle={movie.title}
        cinema={cinema}
        time={time}
        priceGbp={price}
        scenario={scenario}
        checkoutHref={checkoutHref}
      />
    </div>
  );
}
