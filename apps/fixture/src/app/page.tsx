import Link from 'next/link';
import { CITIES } from '@/lib/data';
import { readScenario, withScenario } from '@/lib/seed';

export default async function CityPickerPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const scenario = readScenario(await searchParams);

  return (
    <div>
      <h1 className="text-3xl font-bold tracking-tight">Where are you watching?</h1>
      <p className="mt-2 text-ink-soft">Choose a city to see what is on this week.</p>

      <ul className="mt-8 grid gap-3 sm:grid-cols-2">
        {CITIES.map((city) => (
          <li key={city.slug}>
            <Link
              href={withScenario(`/city/${city.slug}`, scenario)}
              className="block rounded-xl border border-line bg-card px-5 py-4 transition hover:border-brand"
            >
              <span className="block text-lg font-semibold">{city.name}</span>
              <span className="block text-sm text-ink-faint">
                {city.regions.reduce((sum, r) => sum + r.cinemaCount, 0)} cinemas ·{' '}
                {city.regions.length} areas
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
