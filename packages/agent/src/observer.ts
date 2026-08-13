import type { Page } from 'playwright';
import { nowIso, observationSchema, type BoundingBox, type Observation } from '@handbrake/core';

/**
 * The Observer captures what is *actually* on screen after an action settles.
 * Everything the Verifier sees comes from here, and nothing the Planner said
 * ever reaches this module.
 *
 * Why not `page.accessibility.snapshot()`? Because a bare accessibility tree
 * gives no stable handle to act on and no geometry to draw an approval
 * highlight with. So the Observer walks the DOM itself, stamps every
 * interactive node with `data-hb-ref`, and returns roles, computed accessible
 * names, field metadata and bounding boxes together. The rest of the system --
 * planner, policy engine, executor, approval card -- all speak in those refs.
 */

const REF_ATTRIBUTE = 'data-hb-ref';
const MAX_PAGE_TEXT = 4000;
const MAX_ELEMENTS = 120;

/**
 * Runs inside the browser. Must be fully self-contained -- it is serialised and
 * evaluated in the page, so it cannot close over anything from this module.
 */
/* c8 ignore start -- executed in the browser context, not under node coverage */
function extractInteractive(config: {
  refAttribute: string;
  maxElements: number;
  maxText: number;
}) {
  const { refAttribute, maxElements, maxText } = config;

  const INTERACTIVE_SELECTOR = [
    'a[href]',
    'button',
    'input:not([type="hidden"])',
    'select',
    'textarea',
    'summary',
    '[role="button"]',
    '[role="link"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="tab"]',
    '[role="switch"]',
    '[role="menuitem"]',
    '[role="option"]',
    '[contenteditable="true"]',
    '[tabindex]:not([tabindex="-1"])',
  ].join(',');

  const collapse = (text: string | null | undefined): string =>
    (text ?? '').replace(/\s+/g, ' ').trim();

  const isVisible = (el: Element): boolean => {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    if (Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return false;
    if (el instanceof HTMLElement && el.hidden) return false;
    if (el.closest('[aria-hidden="true"]')) return false;
    return true;
  };

  const implicitRole = (el: Element): string => {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a') return el.hasAttribute('href') ? 'link' : 'generic';
    if (tag === 'button' || tag === 'summary') return 'button';
    if (tag === 'select') return el.hasAttribute('multiple') ? 'listbox' : 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'input') {
      const type = (el.getAttribute('type') ?? 'text').toLowerCase();
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (type === 'range') return 'slider';
      if (type === 'search') return 'searchbox';
      if (type === 'submit' || type === 'button' || type === 'reset' || type === 'image')
        return 'button';
      return 'textbox';
    }
    return 'generic';
  };

  /**
   * Simplified accessible-name computation, in roughly the order the ARIA spec
   * gives: aria-labelledby, aria-label, a real <label>, then content, then the
   * consolation prizes. Enough for policy matching and for a model to act on.
   */
  const accessibleName = (el: Element): string => {
    const labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy) {
      const text = labelledBy
        .split(/\s+/)
        .map((id) => document.getElementById(id))
        .filter((node): node is HTMLElement => node !== null)
        .map((node) => collapse(node.innerText))
        .join(' ');
      if (text) return text;
    }

    const ariaLabel = collapse(el.getAttribute('aria-label'));
    if (ariaLabel) return ariaLabel;

    if (
      el instanceof HTMLInputElement ||
      el instanceof HTMLTextAreaElement ||
      el instanceof HTMLSelectElement
    ) {
      const labels = (el as HTMLInputElement).labels;
      if (labels && labels.length > 0) {
        const text = Array.from(labels)
          .map((label) => collapse(label.innerText))
          .join(' ');
        if (text) return text;
      }
      const placeholder = collapse(el.getAttribute('placeholder'));
      if (placeholder) return placeholder;
    }

    if (el instanceof HTMLInputElement && (el.type === 'submit' || el.type === 'button')) {
      const value = collapse(el.value);
      if (value) return value;
    }

    const content = el instanceof HTMLElement ? collapse(el.innerText) : '';
    if (content) return content.slice(0, 120);

    const img = el.querySelector('img[alt]');
    const alt = collapse(img?.getAttribute('alt'));
    if (alt) return alt;

    return collapse(el.getAttribute('title'));
  };

  /**
   * Text of the nearest ancestor that reads as a block of context. This is what
   * the `near_text` policy predicate matches on -- an "Accept" button is only
   * a legal-acceptance risk when the words around it say "terms".
   */
  const nearText = (el: Element): string => {
    let node: Element | null = el.parentElement;
    for (let depth = 0; depth < 5 && node; depth += 1) {
      const text = node instanceof HTMLElement ? collapse(node.innerText) : '';
      if (text.length >= 12) return text.slice(0, 400);
      node = node.parentElement;
    }
    return '';
  };

  /**
   * A control counts as password-bearing if its <form> contains a password
   * input, or -- for the many sign-in screens that use no <form> at all -- if
   * an ancestor within five levels does. Erring toward detection is correct
   * here: the cost of a false positive is a refused click, the cost of a false
   * negative is submitting someone's credentials.
   */
  const hasPasswordNearby = (el: Element): boolean => {
    const form = el.closest('form');
    if (form) return form.querySelector('input[type="password"]') !== null;
    let node: Element | null = el.parentElement;
    for (let depth = 0; depth < 5 && node; depth += 1) {
      if (node.querySelector('input[type="password"]')) return true;
      node = node.parentElement;
    }
    return false;
  };

  // Clear refs from the previous observation so stale handles cannot resolve.
  for (const stale of Array.from(document.querySelectorAll(`[${refAttribute}]`))) {
    stale.removeAttribute(refAttribute);
  }

  const elements: {
    ref: string;
    role: string;
    name: string;
    tag: string;
    fieldType: string | null;
    fieldName: string | null;
    value: string | null;
    disabled: boolean;
    checked: boolean | null;
    nearText: string;
    box: { x: number; y: number; width: number; height: number };
    formHasPassword: boolean;
  }[] = [];

  const candidates = Array.from(document.querySelectorAll(INTERACTIVE_SELECTOR));
  let index = 0;

  for (const el of candidates) {
    if (elements.length >= maxElements) break;
    if (!isVisible(el)) continue;

    index += 1;
    const ref = `e${index}`;
    el.setAttribute(refAttribute, ref);

    const tag = el.tagName.toLowerCase();
    const fieldType =
      el instanceof HTMLInputElement
        ? el.type.toLowerCase()
        : tag === 'textarea'
          ? 'textarea'
          : tag === 'select'
            ? 'select'
            : null;

    const isPassword = fieldType === 'password';
    const rawValue =
      el instanceof HTMLInputElement ||
      el instanceof HTMLTextAreaElement ||
      el instanceof HTMLSelectElement
        ? el.value
        : null;

    const rect = el.getBoundingClientRect();

    elements.push({
      ref,
      role: implicitRole(el),
      name: accessibleName(el),
      tag,
      fieldType,
      fieldName: el.getAttribute('name') ?? el.getAttribute('id'),
      // Password values are never read out of the page, not even to be
      // discarded later. There is no code path that can log one.
      value: isPassword ? null : rawValue ? collapse(rawValue).slice(0, 120) : null,
      disabled: el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true',
      checked:
        el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')
          ? el.checked
          : el.getAttribute('aria-pressed') === 'true'
            ? true
            : el.getAttribute('aria-pressed') === 'false'
              ? false
              : null,
      nearText: nearText(el),
      box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      formHasPassword: hasPasswordNearby(el),
    });
  }

  const dialog = Array.from(document.querySelectorAll('[role="dialog"], dialog[open]')).find(
    (node) => isVisible(node),
  );

  return {
    url: window.location.href,
    title: document.title,
    text: collapse(document.body?.innerText ?? '').slice(0, maxText),
    elements,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    dialogText:
      dialog instanceof HTMLElement ? collapse(dialog.innerText).slice(0, 1500) || null : null,
  };
}
/* c8 ignore stop */

export async function observe(page: Page): Promise<Observation> {
  const raw = await page.evaluate(extractInteractive, {
    refAttribute: REF_ATTRIBUTE,
    maxElements: MAX_ELEMENTS,
    maxText: MAX_PAGE_TEXT,
  });
  return observationSchema.parse({ ...raw, capturedAt: nowIso() });
}

export async function captureScreenshot(page: Page): Promise<Uint8Array> {
  return page.screenshot({ type: 'png', animations: 'disabled', caret: 'hide' });
}

export function refSelector(ref: string): string {
  return `[${REF_ATTRIBUTE}="${ref}"]`;
}

/**
 * Scroll the target into view and return its viewport box.
 *
 * Called before an approval pause so that the screenshot the human is shown
 * actually contains the element the outline is drawn around. Getting this wrong
 * would mean asking someone to approve a button they cannot see, which is
 * indistinguishable from not asking them at all.
 */
export async function focusTargetForApproval(
  page: Page,
  ref: string | null,
): Promise<BoundingBox | null> {
  if (!ref) return null;
  const locator = page.locator(refSelector(ref)).first();
  try {
    await locator.scrollIntoViewIfNeeded({ timeout: 2000 });
    const box = await locator.boundingBox({ timeout: 2000 });
    return box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null;
  } catch {
    return null;
  }
}
