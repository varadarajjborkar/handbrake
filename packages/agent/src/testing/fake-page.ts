import type { Page } from 'playwright';
import type { InteractiveElement, Observation } from '@handbrake/core';

/**
 * A minimal stand-in for a Playwright `Page`, covering exactly the surface the
 * run loop touches.
 *
 * This exists so the loop's own logic -- divergence counting, the approval
 * pause and resume, refusal handling -- can be tested deterministically in
 * milliseconds, without a browser and without the fixture site running. The
 * real browser path is covered separately by the e2e suite; what is under test
 * here is control flow, and a real browser would only make that slower and
 * flakier to assert on.
 */

export function fakeElement(partial: Partial<InteractiveElement> = {}): InteractiveElement {
  return {
    ref: 'e1',
    role: 'button',
    name: 'Continue',
    tag: 'button',
    fieldType: null,
    fieldName: null,
    value: null,
    disabled: false,
    checked: null,
    nearText: '',
    box: { x: 10, y: 20, width: 120, height: 40 },
    formHasPassword: false,
    ...partial,
  };
}

export function fakeObservation(partial: Partial<Observation> = {}): Observation {
  return {
    url: 'http://fixture.test/',
    title: 'Fixture',
    text: 'A page',
    elements: [fakeElement()],
    viewport: { width: 900, height: 900 },
    capturedAt: new Date().toISOString(),
    dialogText: null,
    ...partial,
  };
}

export interface FakePageOptions {
  /**
   * Observations handed out in order, one per `observe()` call. The loop
   * observes twice per executed step (before planning, after acting), so a
   * scenario supplies its screens in that order. The last entry repeats.
   */
  observations: Observation[];
}

export class FakePage {
  /** Every action performed, in order, for assertions. */
  readonly actions: string[] = [];
  private index = 0;

  constructor(private readonly options: FakePageOptions) {}

  private next(): Observation {
    const observation =
      this.options.observations[Math.min(this.index, this.options.observations.length - 1)];
    this.index += 1;
    if (!observation) throw new Error('FakePage was given no observations');
    return observation;
  }

  /** Current observation without consuming one, for url(). */
  private current(): Observation {
    const at = Math.min(Math.max(this.index - 1, 0), this.options.observations.length - 1);
    const observation = this.options.observations[at];
    if (!observation) throw new Error('FakePage was given no observations');
    return observation;
  }

  async goto(url: string): Promise<null> {
    this.actions.push(`goto ${url}`);
    return null;
  }

  async evaluate(): Promise<unknown> {
    const observation = this.next();
    // `observe()` re-parses this through the Zod schema, so it must be the raw
    // shape rather than the parsed object -- `capturedAt` is added by observe.
    const { capturedAt: _capturedAt, ...raw } = observation;
    return raw;
  }

  async screenshot(): Promise<Buffer> {
    return Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  }

  async waitForLoadState(): Promise<void> {}

  url(): string {
    return this.current().url;
  }

  viewportSize(): { width: number; height: number } {
    return { width: 900, height: 900 };
  }

  readonly mouse = {
    wheel: async (): Promise<void> => {
      this.actions.push('scroll');
    },
  };

  locator(selector: string) {
    const record = (verb: string) => this.actions.push(`${verb} ${selector}`);
    const handle = {
      first: () => handle,
      scrollIntoViewIfNeeded: async () => {},
      boundingBox: async () => ({ x: 10, y: 20, width: 120, height: 40 }),
      click: async () => record('click'),
      fill: async (value: string) => record(`fill(${value})`),
      selectOption: async (value: unknown) => record(`select(${JSON.stringify(value)})`),
    };
    return handle;
  }

  /** The loop is typed against Playwright's Page; this is the single cast. */
  asPage(): Page {
    return this as unknown as Page;
  }
}
