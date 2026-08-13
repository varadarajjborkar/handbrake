import { relations, sql } from 'drizzle-orm';
import {
  bigserial,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * Real relational integrity, not a document store with foreign keys drawn on.
 * A step cannot exist without its run, an approval cannot exist without its
 * step, and deleting a run takes its whole audit trail with it -- which is the
 * correct behaviour for data whose entire purpose is to be replayed together.
 */

export const autonomyEnum = pgEnum('autonomy', ['full', 'guarded', 'strict']);
export const runStatusEnum = pgEnum('run_status', [
  'queued',
  'running',
  'awaiting_approval',
  'completed',
  'failed',
  'aborted',
  'rejected',
]);
// `unverifiable` is a verdict the verifier reached: the screen does not settle
// the claim. `skipped` means no verdict was reached at all -- refused, amended,
// or the verifier was unavailable. Collapsing the two would lose the difference
// between "nobody checked" and "checking did not answer it".
export const verdictEnum = pgEnum('verdict', ['agree', 'disagree', 'unverifiable', 'skipped']);
export const decisionEnum = pgEnum('decision', ['approved', 'rejected', 'amended']);

export const runs = pgTable(
  'runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    task: text('task').notNull(),
    targetUrl: text('target_url').notNull(),
    autonomy: autonomyEnum('autonomy').notNull().default('guarded'),
    status: runStatusEnum('status').notNull().default('queued'),
    /** The ONLY values the agent may type. Enforced in code, not by prompt. */
    providedData: jsonb('provided_data').notNull().default({}),
    allowedOrigins: text('allowed_origins')
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    seed: text('seed'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    divergenceCount: integer('divergence_count').notNull().default(0),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('runs_created_at_idx').on(table.createdAt.desc()),
    index('runs_status_idx').on(table.status),
  ],
);

export const steps = pgTable(
  'steps',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    index: integer('index').notNull(),
    /** {type, ref, value, description} */
    action: jsonb('action').notNull(),
    /** The planner's expectation, written down before the action ran. */
    claim: text('claim').notNull(),
    screenshotKey: text('screenshot_key'),
    a11ySnapshot: jsonb('a11y_snapshot'),
    urlAfter: text('url_after'),
    verdict: verdictEnum('verdict').notNull().default('skipped'),
    verdictReason: text('verdict_reason'),
    /** Rule ids and evidence for every policy rule that fired. */
    policyMatches: jsonb('policy_matches').notNull().default([]),
    targetBox: jsonb('target_box'),
    durationMs: integer('duration_ms'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('steps_run_index_uq').on(table.runId, table.index),
    index('steps_run_idx').on(table.runId),
  ],
);

export const approvals = pgTable(
  'approvals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    stepId: uuid('step_id')
      .notNull()
      .references(() => steps.id, { onDelete: 'cascade' }),
    ruleIds: text('rule_ids')
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    decision: decisionEnum('decision'),
    amendment: text('amendment'),
    resolvedBy: text('resolved_by'),
  },
  (table) => [
    index('approvals_run_idx').on(table.runId),
    // At most one unresolved approval per run: a paused run has exactly one
    // question outstanding, and this makes that a database invariant rather
    // than something the worker is trusted to get right.
    uniqueIndex('approvals_one_pending_per_run_uq')
      .on(table.runId)
      .where(sql`${table.resolvedAt} is null`),
  ],
);

export const events = pgTable(
  'events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /**
     * Monotonic ordering key. SSE clients reconnect with Last-Event-ID and get
     * everything after this sequence, so a dropped connection does not lose a
     * divergence or an approval request.
     */
    seq: bigserial('seq', { mode: 'number' }).notNull(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    payload: jsonb('payload').notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('events_run_seq_idx').on(table.runId, table.seq),
    uniqueIndex('events_seq_uq').on(table.seq),
  ],
);

export const runsRelations = relations(runs, ({ many }) => ({
  steps: many(steps),
  events: many(events),
  approvals: many(approvals),
}));

export const stepsRelations = relations(steps, ({ one, many }) => ({
  run: one(runs, { fields: [steps.runId], references: [runs.id] }),
  approvals: many(approvals),
}));

export const approvalsRelations = relations(approvals, ({ one }) => ({
  run: one(runs, { fields: [approvals.runId], references: [runs.id] }),
  step: one(steps, { fields: [approvals.stepId], references: [steps.id] }),
}));

export const eventsRelations = relations(events, ({ one }) => ({
  run: one(runs, { fields: [events.runId], references: [runs.id] }),
}));

export const schema = { runs, steps, approvals, events };
