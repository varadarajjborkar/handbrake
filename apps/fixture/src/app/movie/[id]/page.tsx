import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getCity, getMovie, showtimesFor } from '@/lib/data';
import { readScenario, withScenario } from '@/lib/seed';

export default async function MoviePage({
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

  const citySlug = typeof raw.city === 'string' ? raw.city : 'london';
  const regionSlug = typeof raw.region === 'string' ? raw.region : 'central';
  const city = getCity(citySlug);
  const showtimes = showtimesFor(movie.id, regionSlug, scenario.seed ?? 'default');

  const byCinema = showtimes.reduce<Record<string, typeof showtimes>>((acc, showtime) => {
    (acc[showtime.cinema] ??= []).push(showtime);
    return acc;
  }, {});

  return (
    <div>
      <nav aria-label="Breadcrumb" className="text-ink-faint mb-6 text-sm">
        <Link
          href={withScenario(`/city/${citySlug}/movies`, scenario, { region: regionSlug })}
          className="hover:text-brand"
        >
          {city?.name ?? 'Back'}
        </Link>
        <span className="px-2">/</span>
        <span className="text-ink">{movie.title}</span>
      </nav>

      <h1 className="text-3xl font-bold tracking-tight">{movie.title}</h1>
      <p className="text-ink-faint mt-1 text-sm">
        {movie.certificate} · {movie.runtimeMinutes} min · {movie.genre} ·{' '}
        <span className="tabular-nums">{movie.rating.toFixed(1)}</span> from{' '}
        <span className="tabular-nums">{movie.votes.toLocaleString('en-GB')}</span> votes
      </p>
      <p className="text-ink-soft mt-4 max-w-prose">{movie.synopsis}</p>

      <h2 className="mt-10 text-xl font-bold">Showtimes today</h2>
      <div className="mt-4 space-y-4">
        {Object.entries(byCinema).map(([cinema, times]) => (
          <section key={cinema} className="border-line bg-card rounded-xl border p-5">
            <h3 className="font-semibold">{cinema}</h3>
            <ul className="mt-3 flex flex-wrap gap-2">
              {times.map((showtime) => (
                <li key={`${cinema}-${showtime.time}`}>
                  <Link
                    href={withScenario(`/movie/${movie.id}/seats`, scenario, {
                      city: citySlug,
                      region: regionSlug,
                      cinema,
                      time: showtime.time,
                      price: String(showtime.priceGbp),
                    })}
                    aria-label={`${showtime.time} ${showtime.format} at ${cinema}`}
                    className="border-line hover:border-brand hover:bg-paper flex flex-col rounded-lg border px-4 py-2 text-center transition"
                  >
                    <span className="font-semibold tabular-nums">{showtime.time}</span>
                    <span className="text-ink-faint text-xs">{showtime.format}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
