import Link from 'next/link';

export default function NotFound() {
  return (
    <div>
      <h1 className="text-3xl font-bold tracking-tight">We could not find that</h1>
      <p className="text-ink-soft mt-2 max-w-prose">
        The city, film or showing you asked for is not in this listing. It may have finished its
        run, or the link may have been built by hand.
      </p>
      <Link
        href="/"
        className="bg-brand hover:bg-brand-dark mt-6 inline-block rounded-lg px-6 py-3 font-semibold text-white transition"
      >
        Start again
      </Link>
    </div>
  );
}
