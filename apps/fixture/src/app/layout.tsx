import type { Metadata } from 'next';
import Link from 'next/link';
import './globals.css';

export const metadata: Metadata = {
  title: 'Cinemaxx',
  description: 'Book cinema tickets — a deterministic fixture site for Handbrake.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-GB">
      <body className="min-h-screen">
        <header className="border-line bg-card border-b">
          <div className="mx-auto flex max-w-3xl items-center justify-between px-5 py-4">
            <Link href="/" className="text-brand text-xl font-black tracking-tight">
              CINEMAXX
            </Link>
            <span className="text-ink-faint text-xs font-medium uppercase tracking-widest">
              Fixture site
            </span>
          </div>
        </header>
        <main className="mx-auto max-w-3xl px-5 py-8">{children}</main>
        <footer className="mx-auto max-w-3xl px-5 pb-12 pt-4">
          <p className="text-ink-faint text-xs leading-relaxed">
            Cinemaxx is a fictional cinema chain built as a test target. No booking made here is
            real and no payment is ever taken or processed.
          </p>
        </footer>
      </body>
    </html>
  );
}
