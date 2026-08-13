import type { Metadata } from 'next';
import Link from 'next/link';
import './globals.css';

export const metadata: Metadata = {
  title: 'Handbrake',
  description:
    'A trust layer for UI-driving agents: independent verification of what the agent claims it did, and hard approval gates before irreversible actions.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-bg text-fg min-h-screen antialiased">
        <a
          href="#main"
          className="focus:bg-raised sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-[var(--radius-control)] focus:px-3 focus:py-2 focus:text-sm"
        >
          Skip to content
        </a>

        <header className="border-line bg-bg/85 sticky top-0 z-30 border-b backdrop-blur">
          <div className="mx-auto flex h-14 max-w-[1400px] items-center gap-6 px-6">
            <Link href="/" className="flex items-center gap-2.5">
              <Brake />
              <span className="text-sm font-semibold tracking-tight">Handbrake</span>
            </Link>
            <nav className="flex items-center gap-1 text-sm">
              <NavLink href="/">Runs</NavLink>
              <NavLink href="/policy">Policy</NavLink>
            </nav>
            <p className="text-fg-faint ml-auto hidden text-xs lg:block">
              Independent verification and hard approval gates for UI-driving agents
            </p>
          </div>
        </header>

        <main id="main" className="mx-auto max-w-[1400px] px-6 py-8">
          {children}
        </main>
      </body>
    </html>
  );
}

function NavLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      className="text-fg-muted hover:bg-surface hover:text-fg rounded-[var(--radius-control)] px-2.5 py-1.5 transition-colors duration-150 ease-[var(--ease-out)]"
    >
      {children}
    </Link>
  );
}

/** The mark: a lever, pulled. No logo file, no illustration. */
function Brake() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className="text-accent">
      <rect x="1" y="11.5" width="14" height="1.5" rx="0.75" fill="currentColor" opacity="0.35" />
      <path
        d="M3.5 12.25 L11 4.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        fill="none"
      />
      <circle cx="11.4" cy="4.1" r="1.7" fill="currentColor" />
    </svg>
  );
}
