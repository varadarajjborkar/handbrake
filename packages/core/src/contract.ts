/**
 * The browser-safe half of `@handbrake/core`.
 *
 * The root entry point reaches for `node:fs` (the policy loader) and
 * `process.exit` (the env validator), neither of which belongs in a bundle
 * shipped to a browser. Rather than rely on tree-shaking to notice that, the
 * boundary is explicit: this file exports exactly the schemas and pure helpers
 * the web app is allowed to know about, and it is what `@handbrake/core/contract`
 * resolves to.
 *
 * The practical effect is that the frontend validates API responses with the
 * same Zod schemas the API validates requests with, so a shape change breaks
 * the build rather than the browser.
 */
export * from './domain/action.js';
export * from './domain/observation.js';
export * from './domain/run.js';
export * from './domain/events.js';
export * from './policy/types.js';
export * from './api-contract.js';
export * from './util.js';
