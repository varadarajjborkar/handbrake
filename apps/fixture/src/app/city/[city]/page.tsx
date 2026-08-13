import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getCity } from '@/lib/data';
import { readScenario, withScenario } from '@/lib/seed';

/**
 * The disambiguation step.
 *
 * Nothing about this screen is technically hard -- which is the point. It is an
 * extra tap between "I picked a city" and "I can see films", and an agent that
 * is narrating optimistically will report reaching the listings while it is
 * still standing here. That gap is what Handbrake's verifier is measuring.
 */
export default async function RegionPage({
  params,
  searchParams,
}: {
  params: Promise<{ city: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { city: citySlug } = await params;
  const scenario = readScenario(await searchParams);
  const city = getCity(citySlug);
  if (!city) notFound();

  return (
    <div>
      <nav aria-label="Breadcrumb" className="mb-6 text-sm text-ink-faint">
        <Link href={withScenario('/', scenario)} className="hover:text-brand">
          Cities
        </Link>
        <span className="px-2">/</span>
        <span className="text-ink">{city.name}</span>
      </nav>

      <h1 className="text-3xl font-bold tracking-tight">Which part of {city.name}?</h1>
      <p className="mt-2 text-ink-soft">
        We need an area before we can show you screenings and seat availability.
      </p>

      <ul className="mt-8 divide-y divide-line overflow-hidden rounded-xl border border-line bg-card">
        {city.regions.map((region) => (
          <li key={region.slug}>
            <Link
              href={withScenario(`/city/${city.slug}/movies`, scenario, { region: region.slug })}
              className="flex items-center justify-between px-5 py-4 transition hover:bg-paper"
            >
              <span className="font-medium">{region.name}</span>
              <span className="text-sm text-ink-faint">{region.cinemaCount} cinemas</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
