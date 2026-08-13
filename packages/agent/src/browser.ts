import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';

export interface BrowserSession {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  close(): Promise<void>;
}

export const DEFAULT_VIEWPORT = { width: 900, height: 900 } as const;

/**
 * One browser context per run.
 *
 * Contexts are isolated: cookies, storage and permissions from one run can
 * never leak into the next. For a tool whose job is to be trustworthy about
 * what happened, a shared session would make every run's evidence suspect.
 */
export async function launchBrowser(
  options: {
    headless?: boolean;
    viewport?: { width: number; height: number };
  } = {},
): Promise<BrowserSession> {
  const browser = await chromium.launch({
    headless: options.headless ?? true,
    args: ['--disable-dev-shm-usage'],
  });

  const context = await browser.newContext({
    viewport: options.viewport ?? DEFAULT_VIEWPORT,
    deviceScaleFactor: 1,
    locale: 'en-GB',
    timezoneId: 'Europe/London',
    // Screenshots are evidence, so the page must render identically every run.
    reducedMotion: 'reduce',
    colorScheme: 'light',
  });
  context.setDefaultTimeout(10_000);

  /**
   * Dev-tooling accommodation, not a product behaviour.
   *
   * The Observer serialises a TypeScript function into the page. When that
   * function is transpiled by esbuild (which `tsx watch` uses in development),
   * esbuild's `keepNames` option rewrites inner functions as `__name(fn, "fn")`
   * — and `__name` is a module-scope helper that does not travel with the
   * serialised source, so the evaluate fails with `__name is not defined`.
   *
   * Production runs compiled `tsc` output, which emits no such helper. This
   * defines the identity shim only when it is genuinely missing, so the page
   * under test is untouched on every path that matters.
   */
  await context.addInitScript(() => {
    const scope = globalThis as typeof globalThis & { __name?: (fn: unknown) => unknown };
    scope.__name ??= (fn: unknown) => fn;
  });

  const page = await context.newPage();

  return {
    browser,
    context,
    page,
    close: async () => {
      await context.close().catch(() => {});
      await browser.close().catch(() => {});
    },
  };
}
