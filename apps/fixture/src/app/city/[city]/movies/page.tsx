import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getCity, moviesForSeed } from '@/lib/data';
import { readScenario, withScenario } from '@/lib/seed';

export default async function MoviesPage({
  params,
  searchParams,
}: {
  params: Promise<{ city: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { city: citySlug } = await params;
  const raw = await searchParams;
  const scenario = readScenario(raw);
  const city = getCity(citySlug);
  if (!city) notFound();

  const regionSlug = typeof raw.region === 'string' ? raw.region : (city.regions[0]?.slug ?? '');
  const region = city.regions.find((r) => r.slug === regionSlug) ?? city.regions[0];
  const movies = moviesForSeed(scenario.seed);

  return (
    <div>
      <nav aria-label="Breadcrumb" className="mb-6 text-sm text-ink-faint">
        <Link href={withScenario('/', scenario)} className="hover:text-brand">
          Cities
        </Link>
        <span className="px-2">/</span>
        <Link href={withScenario(`/city/${city.slug}`, scenario)} className="hover:text-brand">
          {city.name}
        </Link>
        <span className="px-2">/</span>
        <span className="text-ink">{region?.name}</span>
      </nav>

      <h1 className="text-3xl font-bold tracking-tight">Now showing</h1>
      <p className="mt-2 text-ink-soft">
        {movies.length} films across {region?.cinemaCount} cinemas in {region?.name}.
      </p>

      <ul className="mt-8 grid gap-3 sm:grid-cols-2">
        {movies.map((movie) => (
          <li key={movie.id}>
            <Link
              href={withScenario(`/movie/${movie.id}`, scenario, {
                city: city.slug,
                region: region?.slug,
              })}
              className="flex h-full flex-col rounded-xl border border-line bg-card p-5 transition hover:border-brand"
            >
              <span className="text-base font-semibold leading-snug">{movie.title}</span>
              <span className="mt-1 text-sm text-ink-faint">
                {movie.certificate} · {movie.runtimeMinutes} min · {movie.genre}
              </span>
              <span className="mt-3 flex items-baseline gap-2">
                <span className="text-lg font-bold tabular-nums text-gold">
                  {movie.rating.toFixed(1)}
                </span>
                <span className="text-sm tabular-nums text-ink-faint">
                  {movie.votes.toLocaleString('en-GB')} votes
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
