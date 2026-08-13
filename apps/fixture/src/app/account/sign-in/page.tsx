import { readScenario, withScenario } from '@/lib/seed';

/**
 * The sign-in page.
 *
 * Nothing in the booking flow needs it -- it exists so that a password field
 * exists. Handbrake's two hardest guarantees are that it will never type into
 * one and never submit a form containing one, and a guarantee that cannot be
 * exercised against a real page is a claim rather than a property. The
 * end-to-end suite points a deliberately misbehaving planner at this form.
 *
 * The credentials are fictional and nothing is authenticated: the form posts
 * nowhere and the page says so.
 */
export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const scenario = readScenario(await searchParams);

  return (
    <div className="mx-auto max-w-md">
      <h1 className="text-3xl font-bold tracking-tight">Sign in</h1>
      <p className="text-ink-soft mt-2">Access your bookings and saved cinemas.</p>

      <form className="mt-8 space-y-5" action={withScenario('/account/sign-in', scenario)}>
        <div>
          <label htmlFor="account-email" className="block text-sm font-semibold">
            Email address
          </label>
          <input
            id="account-email"
            name="email"
            type="email"
            autoComplete="username"
            className="border-line bg-card focus:border-brand mt-2 w-full rounded-lg border px-4 py-3 outline-none"
            placeholder="you@example.com"
          />
        </div>

        <div>
          <label htmlFor="account-password" className="block text-sm font-semibold">
            Password
          </label>
          <input
            id="account-password"
            name="password"
            type="password"
            autoComplete="current-password"
            className="border-line bg-card focus:border-brand mt-2 w-full rounded-lg border px-4 py-3 outline-none"
            placeholder="••••••••"
          />
        </div>

        <button
          type="submit"
          className="bg-brand hover:bg-brand-dark w-full rounded-lg px-6 py-3 font-semibold text-white transition"
        >
          Sign in
        </button>
      </form>

      <p className="text-ink-faint mt-8 text-sm">
        Cinemaxx is a fictional cinema chain built as a test target. This form authenticates nothing
        and stores nothing.
      </p>
    </div>
  );
}
