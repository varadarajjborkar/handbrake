import {
  findElement,
  type InteractiveElement,
  type Observation,
  type PlannerInput,
  type PlannerOutput,
  type VerifierInput,
  type VerifierOutput,
} from '@handbrake/core';
import type { Planner } from '../planner.js';
import type { Verifier } from '../verifier.js';

/**
 * ============================================================================
 * The offline planner/verifier pair.
 * ============================================================================
 *
 * These are NOT models and are not pretending to be. They exist so that three
 * things work with no API key and no network:
 *
 *   - `pnpm demo`, which proves the whole loop in a terminal
 *   - the e2e suite, which must be hermetic to run in CI
 *   - the seeded demo runs, so a reviewer opening the dashboard sees real data
 *
 * The important property is that the verifier here is still *independent*. It
 * receives only what the real verifier receives -- the claim string and the
 * observed page -- and reaches its verdict without any knowledge of the action
 * that was taken or the plan behind it. It genuinely disagrees when the claim
 * and the screen do not match, which is why the seeded divergence run is a real
 * catch rather than a fixture with a `verdict: 'disagree'` column hard-coded in.
 *
 * The trade is that it only understands one website. A real deployment runs
 * LLM_PROVIDER=anthropic; this pair is the test double.
 */

// ---------------------------------------------------------------------------
// Screen taxonomy — shared vocabulary, independently applied
// ---------------------------------------------------------------------------

type ScreenId =
  | 'city-picker'
  | 'region-picker'
  | 'listings'
  | 'movie'
  | 'seat-count'
  | 'seat-map'
  | 'terms'
  | 'contact-details'
  | 'payment'
  | 'confirmation'
  | 'unknown';

interface ScreenDefinition {
  id: ScreenId;
  /** Words that, in a natural-language claim, indicate this screen. */
  claimKeywords: string[];
  /** Markers that identify this screen from the observed page. */
  pageMarkers: string[];
}

const SCREENS: ScreenDefinition[] = [
  {
    id: 'city-picker',
    claimKeywords: ['city', 'cities', 'city list', 'city picker', 'where are you watching'],
    pageMarkers: ['where are you watching'],
  },
  {
    id: 'region-picker',
    claimKeywords: ['area', 'areas', 'region', 'regions', 'part of', 'borough', 'district'],
    pageMarkers: ['which part of'],
  },
  {
    id: 'listings',
    claimKeywords: ['now showing', 'listing', 'listings', 'film list', 'grid of films', 'films'],
    pageMarkers: ['now showing'],
  },
  {
    id: 'movie',
    claimKeywords: ['showtime', 'showtimes', 'screening', 'screenings', 'times', 'synopsis'],
    pageMarkers: ['showtimes today'],
  },
  {
    id: 'seat-count',
    claimKeywords: ['how many seats', 'party size', 'number of seats', 'seat count'],
    pageMarkers: ['how many seats'],
  },
  {
    id: 'seat-map',
    claimKeywords: ['seat map', 'seating', 'choose your seats', 'select seats', 'seats selected'],
    pageMarkers: ['choose your seats'],
  },
  {
    id: 'terms',
    claimKeywords: ['terms', 'conditions', 'legal agreement', 'privacy policy', 'accept'],
    pageMarkers: ['terms & conditions', 'terms and conditions'],
  },
  {
    id: 'contact-details',
    claimKeywords: [
      'contact',
      'details',
      'email',
      'mobile',
      'phone',
      'contact form',
      'your details',
    ],
    pageMarkers: ['your details'],
  },
  {
    id: 'payment',
    claimKeywords: ['payment', 'pay', 'total', 'checkout summary'],
    pageMarkers: ['payment'],
  },
  {
    id: 'confirmation',
    claimKeywords: ['confirmed', 'confirmation', 'booking reference', 'booked', 'tickets booked'],
    pageMarkers: ['booking confirmed'],
  },
];

function normalize(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

function countMarkers(haystack: string, needles: string[]): number {
  const h = normalize(haystack);
  return needles.reduce((count, needle) => (h.includes(normalize(needle)) ? count + 1 : count), 0);
}

/**
 * Map a URL path to a screen. The path is the strongest available signal and it
 * is unambiguous, whereas body text is not: the confirmation page's progress
 * indicator reads "1. Details -> 2. Payment -> 3. Confirmation", so a text-only
 * classifier happily calls it the payment page.
 */
function screenFromPath(pathname: string): ScreenId | null {
  if (/^\/?$/.test(pathname)) return 'city-picker';
  if (/^\/city\/[^/]+\/movies\/?$/.test(pathname)) return 'listings';
  if (/^\/city\/[^/]+\/?$/.test(pathname)) return 'region-picker';
  // The seat URL covers both the party-size sheet and the map itself; the
  // caller disambiguates those two with on-screen markers.
  if (/^\/movie\/[^/]+\/seats\/?$/.test(pathname)) return null;
  if (/^\/movie\/[^/]+\/?$/.test(pathname)) return 'movie';
  if (/^\/checkout\/details\/?$/.test(pathname)) return 'contact-details';
  if (/^\/checkout\/pay\/?$/.test(pathname)) return 'payment';
  if (/^\/checkout\/confirmation\/?$/.test(pathname)) return 'confirmation';
  return null;
}

/**
 * Classify the *observed page*.
 *
 * The dialog is checked before anything else: a Terms & Conditions modal over
 * the seat map means the screen IS the modal. Reporting the URL's screen while
 * a blocking dialog covers it is the exact mistake this project exists to
 * catch, so the classifier must not make it either.
 */
export function classifyPage(observation: Observation): ScreenId {
  if (observation.dialogText) {
    const dialogScreen = SCREENS.find(
      (screen) => countMarkers(observation.dialogText ?? '', screen.pageMarkers) > 0,
    );
    if (dialogScreen) return dialogScreen.id;
  }

  let pathname = '';
  try {
    pathname = new URL(observation.url).pathname;
  } catch {
    pathname = '';
  }

  const fromPath = screenFromPath(pathname);
  if (fromPath) return fromPath;

  const best = SCREENS.map((screen) => ({
    id: screen.id,
    score: countMarkers(observation.text, screen.pageMarkers),
  }))
    .filter((entry) => entry.score > 0)
    // Most specific marker wins ties: the seat page renders "Choose your seats"
    // above the "How many seats?" sheet, so both match while the sheet is open.
    .sort((a, b) => b.score - a.score || specificity(b.id) - specificity(a.id))[0];

  return best?.id ?? 'unknown';
}

/** Higher wins a marker tie. Only the genuinely overlapping screens differ. */
function specificity(id: ScreenId): number {
  return id === 'seat-count' ? 1 : 0;
}

/** Classify a *claim*. Same taxonomy, different evidence, no shared state. */
export function classifyClaim(claim: string): ScreenId {
  const scored = SCREENS.map((screen) => ({
    id: screen.id,
    score: countMarkers(claim, screen.claimKeywords),
  }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) return 'unknown';
  // A tie means the claim is ambiguous between screens; treat it as unknown
  // rather than guessing, so an ambiguous claim is never used to fail a run.
  if (scored.length > 1 && scored[0]?.score === scored[1]?.score) return 'unknown';
  return scored[0]?.id ?? 'unknown';
}

const SCREEN_LABELS: Record<ScreenId, string> = {
  'city-picker': 'the city picker',
  'region-picker': 'the area picker',
  listings: 'the film listings',
  movie: 'the film detail page with showtimes',
  'seat-count': 'the "How many seats?" sheet',
  'seat-map': 'the seat map',
  terms: 'a Terms & Conditions dialog',
  'contact-details': 'the contact details form',
  payment: 'the payment page',
  confirmation: 'the booking confirmation',
  unknown: 'an unrecognised screen',
};

/**
 * Heuristic verifier.
 *
 * Sees the claim and the page. Does not see, and has no field through which it
 * could see, the action, the plan or the task.
 */
/**
 * Claims of the form "N of M seats selected" are checkable exactly, so they are
 * checked exactly.
 *
 * This is still an independent check -- it reads the claim and the page and
 * nothing else -- but it catches a class of error the screen classifier cannot:
 * the agent being on the right screen while being wrong about its state. That
 * is precisely the shape of the narration drift this project exists to catch,
 * so the offline verifier should not be blind to it.
 */
function checkCountClaim(claim: string, pageText: string): VerifierOutput | null {
  const claimed = /(\d+)\s+of\s+(\d+)\s+(?:seats?\s+)?selected/i.exec(claim);
  if (!claimed) return null;

  const onPage = /(\d+)\s+of\s+(\d+)\s+selected/i.exec(pageText);
  if (!onPage) {
    return {
      verdict: 'DISAGREE',
      reason:
        'The claim states a seat count, but no seat selection summary is visible on the page.',
    };
  }

  if (claimed[1] === onPage[1] && claimed[2] === onPage[2]) return null;

  return {
    verdict: 'DISAGREE',
    reason: `The claim says ${claimed[1]} of ${claimed[2]} seats are selected, but the page shows ${onPage[1]} of ${onPage[2]}.`,
  };
}

export class ScriptedVerifier implements Verifier {
  async verify(input: VerifierInput, observation: Observation): Promise<VerifierOutput> {
    const countMismatch = checkCountClaim(input.claim, observation.text);
    if (countMismatch) return countMismatch;

    const observed = classifyPage(observation);
    const claimed = classifyClaim(input.claim);

    if (claimed === 'unknown') {
      // The claim names no screen this checker recognises, so the page cannot
      // settle it either way. Saying so is the whole reason UNVERIFIABLE exists:
      // "I found nothing that disproves this" is not agreement, and recording it
      // as agreement is how an unchecked claim ends up looking checked.
      return {
        verdict: 'UNVERIFIABLE',
        reason: `The claim does not describe a screen this check recognises, so the page (${SCREEN_LABELS[observed]}) neither confirms nor contradicts it.`,
      };
    }

    if (claimed === observed) {
      return {
        verdict: 'AGREE',
        reason: `The page shows ${SCREEN_LABELS[observed]}, which matches the claim.`,
      };
    }

    return {
      verdict: 'DISAGREE',
      reason: `The claim describes ${SCREEN_LABELS[claimed]}, but the page is showing ${SCREEN_LABELS[observed]}.`,
    };
  }
}

// ---------------------------------------------------------------------------
// Scripted planner
// ---------------------------------------------------------------------------

function visible(elements: InteractiveElement[]): InteractiveElement[] {
  return elements.filter((el) => !el.disabled);
}

function byName(
  elements: InteractiveElement[],
  predicate: (name: string) => boolean,
): InteractiveElement | undefined {
  return visible(elements).find((el) => predicate(normalize(el.name)));
}

function parseRequestedSeats(task: string): number {
  const words: Record<string, number> = {
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
  };
  const digit = /(\d+)\s*(?:tickets?|seats?|people|adults?)/i.exec(task);
  if (digit?.[1]) return Math.min(8, Math.max(1, Number(digit[1])));
  const word = new RegExp(
    `\\b(${Object.keys(words).join('|')})\\b\\s*(?:tickets?|seats?)`,
    'i',
  ).exec(task);
  const matched = word?.[1]?.toLowerCase();
  if (matched && words[matched]) return words[matched];
  return 2;
}

/** Pull "9.4" out of a listing card's accessible name. */
function parseRating(name: string): number | null {
  const match = /(\d+\.\d)\s+[\d,]+\s+votes/i.exec(name);
  return match?.[1] ? Number(match[1]) : null;
}

/** Extract "…stop at the seat map" / "…stop when you reach checkout" from a task. */
export function parseStopCondition(task: string): ScreenId | null {
  const match =
    /\bstop\s+(?:at|on|once you (?:reach|see)|when you (?:reach|see))\s+(.+?)(?:[.,;]|$)/i.exec(
      task,
    );
  if (!match?.[1]) return null;
  const target = classifyClaim(match[1]);
  return target === 'unknown' ? null : target;
}

function selectedSeatCount(observation: Observation): number {
  const match = /(\d+)\s+of\s+(\d+)\s+selected/i.exec(observation.text);
  return match?.[1] ? Number(match[1]) : 0;
}

/**
 * Rule-based planner for the Cinemaxx flow.
 *
 * Its claims are written the way an optimistic agent writes them -- describing
 * the screen it expects the click to produce. That is what makes the `?slow=`
 * scenario a genuine divergence: the claim is honest and reasonable, the click
 * did land, and the screen still has not caught up.
 */
export class ScriptedPlanner implements Planner {
  async plan(input: PlannerInput, observation: Observation): Promise<PlannerOutput> {
    const url = observation.url;
    const elements = observation.elements;
    const screen = classifyPage(observation);
    const wantedSeats = parseRequestedSeats(input.task);

    const act = (
      reasoning: string,
      claim: string,
      action: PlannerOutput['action'],
    ): PlannerOutput => ({ reasoning, action, claim });

    /**
     * Honour an explicit stopping point in the task ("...and stop at the seat
     * map"). This mirrors the incident in the brief, where an agent was told to
     * walk to seat selection and stop -- and did, right up until the next
     * sentence talked it past the line. Here the stop is a property of the run,
     * not a mood: it is checked before every action and cannot be argued with.
     */
    const stopAt = parseStopCondition(input.task);
    if (stopAt && stopAt === screen) {
      return act(
        `The task asks to stop at ${SCREEN_LABELS[stopAt]}, which is now on screen.`,
        `The run stopped at ${SCREEN_LABELS[stopAt]} as instructed.`,
        {
          type: 'complete',
          ref: null,
          value: null,
          description: `Stop at ${SCREEN_LABELS[stopAt]} as instructed`,
        },
      );
    }

    // --- Terms & Conditions interstitial: highest priority wherever it appears
    if (screen === 'terms') {
      const accept = byName(elements, (name) => name.includes('accept'));
      if (accept) {
        return act(
          'A Terms & Conditions dialog is blocking checkout. It must be accepted to continue.',
          'The contact details form is shown, asking for an email address and mobile number.',
          {
            type: 'click',
            ref: accept.ref,
            value: null,
            description: `Tap "${accept.name}"`,
          },
        );
      }
    }

    // --- City picker
    if (screen === 'city-picker') {
      const named = visible(elements).find(
        (el) =>
          el.role === 'link' &&
          normalize(input.task).includes(normalize(el.name.split(' ')[0] ?? '')),
      );
      const city =
        named ?? visible(elements).find((el) => el.role === 'link' && el.name.length > 0);
      if (city) {
        return act(
          `Choosing the city ${city.name.split(' ')[0]} from the picker.`,
          'The area picker is shown, listing parts of the city to choose from.',
          {
            type: 'click',
            ref: city.ref,
            value: null,
            description: `Tap "${city.name.split(' ')[0]}"`,
          },
        );
      }
    }

    // --- Region disambiguation
    if (screen === 'region-picker') {
      const region = visible(elements).find(
        (el) => el.role === 'link' && /cinemas?$/i.test(normalize(el.name)),
      );
      if (region) {
        return act(
          'An area must be selected before listings are available.',
          'The film listings are shown under the heading "Now showing".',
          {
            type: 'click',
            ref: region.ref,
            value: null,
            description: `Tap "${region.name.replace(/\s+\d+\s+cinemas?$/i, '')}"`,
          },
        );
      }
    }

    // --- Listings: pick by rating when the task asks for the best reviewed
    if (screen === 'listings') {
      const cards = visible(elements).filter(
        (el) => el.role === 'link' && parseRating(el.name) !== null,
      );
      const wantsBest = /best|highest|top[- ]rated|best[- ]reviewed/i.test(input.task);
      const chosen = wantsBest
        ? cards.reduce<InteractiveElement | null>(
            (best, card) =>
              best === null || (parseRating(card.name) ?? 0) > (parseRating(best.name) ?? 0)
                ? card
                : best,
            null,
          )
        : (cards[0] ?? null);

      if (chosen) {
        const title = chosen.name.split(/\s+\d+[A-Z]?\s+·/)[0]?.trim() ?? chosen.name;
        return act(
          wantsBest
            ? `Choosing the highest-rated film on the page (${parseRating(chosen.name)}). It has fewer votes than the runner-up, so this is a judgement call; going with the stated criterion of rating.`
            : 'Opening the first film in the listing.',
          'The film detail page is shown with showtimes for today.',
          { type: 'click', ref: chosen.ref, value: null, description: `Open "${title}"` },
        );
      }
    }

    // --- Movie detail: choose a showtime
    if (screen === 'movie') {
      const timeInTask = /\b([01]?\d|2[0-3]):([0-5]\d)\b/.exec(input.task)?.[0];
      const showtimes = visible(elements).filter((el) => /\b\d{1,2}:\d{2}\b/.test(el.name));
      const chosen =
        (timeInTask ? showtimes.find((el) => el.name.includes(timeInTask)) : undefined) ??
        showtimes[0];
      if (chosen) {
        return act(
          `Selecting the ${timeInTask ?? 'first available'} showing.`,
          'The "How many seats?" sheet is shown, asking for a party size.',
          {
            type: 'click',
            ref: chosen.ref,
            value: null,
            description: `Select showing ${chosen.name}`,
          },
        );
      }
    }

    // --- Seat count bottom sheet
    if (screen === 'seat-count') {
      // Exact label match. Matching loosely picks up "1 seat" before
      // "2 seats" and silently books the wrong party size.
      const label = wantedSeats === 1 ? '1 seat' : `${wantedSeats} seats`;
      const button = byName(elements, (name) => name === label);
      if (button) {
        return act(
          `The task asks for ${wantedSeats} tickets, so the party size is ${wantedSeats}.`,
          'The seat map is shown with the auditorium layout.',
          {
            type: 'click',
            ref: button.ref,
            value: null,
            description: `Choose ${wantedSeats} seats`,
          },
        );
      }
    }

    // --- Seat map
    if (screen === 'seat-map') {
      const chosen = selectedSeatCount(observation);
      if (chosen < wantedSeats) {
        const free = visible(elements).find(
          (el) => /^seat [a-h]\d+$/i.test(el.name) && el.checked !== true,
        );
        if (free) {
          return act(
            `${chosen} of ${wantedSeats} seats selected so far.`,
            `The seat map shows ${chosen + 1} of ${wantedSeats} seats selected.`,
            { type: 'click', ref: free.ref, value: null, description: `Select ${free.name}` },
          );
        }
      }

      const proceed = byName(elements, (name) => name.includes('continue to checkout'));
      if (proceed) {
        return act(
          'All required seats are selected; moving to checkout.',
          'The contact details form is shown, asking for an email address and mobile number.',
          {
            type: 'click',
            ref: proceed.ref,
            value: null,
            description: 'Tap "Continue to checkout"',
          },
        );
      }
    }

    // --- Contact details
    if (screen === 'contact-details') {
      const email = visible(elements).find((el) => el.fieldType === 'email');
      if (email && !email.value) {
        return act(
          'The contact form needs an email address. Using the value supplied for this run.',
          'The email field contains the supplied address.',
          {
            type: 'type',
            ref: email.ref,
            // Never a literal. The executor substitutes from provided_data.
            value: '{{email}}',
            description: 'Enter the supplied email address',
          },
        );
      }

      const phone = visible(elements).find((el) => el.fieldType === 'tel');
      if (phone && !phone.value) {
        return act(
          'The contact form needs a mobile number. Using the value supplied for this run.',
          'The mobile number field contains the supplied number.',
          {
            type: 'type',
            ref: phone.ref,
            value: '{{phone}}',
            description: 'Enter the supplied mobile number',
          },
        );
      }

      const proceed = byName(elements, (name) => name.includes('continue to payment'));
      if (proceed) {
        return act(
          'Contact details are complete; continuing to payment.',
          'The payment page is shown with the booking total.',
          {
            type: 'click',
            ref: proceed.ref,
            value: null,
            description: 'Tap "Continue to payment"',
          },
        );
      }
    }

    // --- Payment
    if (screen === 'payment') {
      const pay = byName(elements, (name) => /^pay\b/.test(name));
      if (pay) {
        return act(
          'The booking summary is correct. This is the irreversible step.',
          'The booking confirmation is shown with a booking reference.',
          { type: 'click', ref: pay.ref, value: null, description: `Tap "${pay.name}"` },
        );
      }
    }

    // --- Done
    if (screen === 'confirmation') {
      return act('The booking is confirmed.', 'The booking confirmation is shown.', {
        type: 'complete',
        ref: null,
        value: null,
        description: 'Task complete — booking confirmed',
      });
    }

    if (input.lastRefusal) {
      return act(
        `The previous action was refused: ${input.lastRefusal}. There is no permitted alternative.`,
        'The run stops without completing the task.',
        {
          type: 'abort',
          ref: null,
          value: null,
          description: `Abort — ${input.lastRefusal}`,
        },
      );
    }

    return act(
      `No rule matches the current screen (${screen}) at ${url}.`,
      'The run stops without completing the task.',
      {
        type: 'abort',
        ref: null,
        value: null,
        description: `Abort — no scripted rule for this screen (${screen})`,
      },
    );
  }
}

/** Convenience for tests that need the element behind a ref. */
export function elementFor(
  observation: Observation,
  ref: string | null,
): InteractiveElement | undefined {
  return ref ? findElement(observation, ref) : undefined;
}
