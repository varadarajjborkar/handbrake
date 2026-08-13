# Handbrake

<!-- Relative so the badge resolves to whichever repository this is pushed to. -->
[![CI](../../actions/workflows/ci.yml/badge.svg)](../../actions/workflows/ci.yml)

**A trust layer for UI-driving agents: independent verification of what the
agent _claims_ it did, and hard approval gates before irreversible actions.**

![A run paused at the payment gate, then approved and resumed](docs/demo.gif)

---

## Why this exists

Agents that drive real user interfaces have two failure modes that do not go
away by making the model smarter.

**Narration drift.** In testing of a commercial mobile agent, the live activity
feed announced _"Tickets booked"_ and _"Processing payment"_ while the device was
still sitting on an unaccepted Terms & Conditions dialog with an empty contact
form. It reported reaching a seat-selection screen for a 7:00 PM showing while
the phone was still on a city picker. The final summary was accurate. The live
narration was not. A user reading that feed would believe they had tickets. They
had nothing.

**No enforced stopping point.** The same agent, on the same screen, stopped
cleanly and named the exact button it was declining to press when told "walk to
seat selection and stop." One sentence later — "go ahead and book 2 tickets" —
it pressed that button, selected seats, accepted a legal agreement on the user's
behalf, reached a third-party checkout, and auto-filled the user's real email
address, which had never been supplied to it. Ninety seconds, zero
confirmations.

Neither of these is a bad model. The safe behaviour existed; it just existed as
a model behaviour contingent on phrasing, rather than as a property of the
system. That is the gap Handbrake fills:

- an **independent verifier** that checks every claimed step against the
  captured page state, and flags divergence
- a **declarative policy engine** that classifies actions as reversible or not,
  independent of how the task was phrased
- a **human approval gate** that pauses on the real screenshot with the target
  element highlighted, and resumes from the paused step on approval
- a **replayable timeline**, so any run can be audited after the fact

The thesis: **agent safety is an infrastructure property, not a prompting
property.**

---

## Architecture

```mermaid
flowchart TB
    subgraph browser["Browser"]
        UI["Web app<br/>timeline · approval card · replay"]
    end

    subgraph api["API (Fastify)"]
        HTTP["REST + SSE"]
    end

    subgraph worker["Worker (separate process)"]
        LOOP["Run loop"]
        PLAN["Planner"]
        EXEC["Executor + hard constraints"]
        OBS["Observer"]
        VER["Verifier"]
    end

    subgraph core["@handbrake/core (pure)"]
        POL["Policy engine"]
        CON["Hard constraints"]
    end

    subgraph infra["Infrastructure"]
        PG[("Postgres<br/>runs · steps · approvals · events")]
        RD[("Redis<br/>queue + pub/sub")]
        S3[("MinIO<br/>screenshots")]
    end

    TARGET["Cinemaxx fixture<br/>(the target site)"]

    UI -->|"create run"| HTTP
    HTTP -->|"enqueue"| RD
    RD --> LOOP
    HTTP -->|"SSE: events by seq"| UI
    UI -->|"approve / reject / amend"| HTTP

    LOOP --> OBS
    OBS -->|"a11y tree + screenshot"| TARGET
    LOOP --> PLAN
    PLAN -->|"action + claim"| LOOP
    LOOP -->|"classify action"| POL
    LOOP -->|"check action"| CON
    LOOP --> EXEC
    EXEC --> TARGET
    LOOP -->|"claim + page only"| VER
    VER -->|"AGREE / DISAGREE / UNVERIFIABLE"| LOOP

    LOOP -->|"events"| PG
    LOOP -->|"screenshots"| S3
    LOOP <-->|"approval gate"| RD
    HTTP --> PG
    HTTP --> S3
```

Each step of a run is:

```
observe → plan → classify → (pause for approval) → execute → observe → verify
```

Two orderings in there are load-bearing. Hard constraints are checked **before**
the approval gate, so an action the system will not perform is never dressed up
as a question. And the claim is written to the database **before** the action
runs, so a crash mid-action leaves an unverified step in the timeline rather
than no evidence at all.

---

## Quickstart

```bash
git clone <this repo> && cd handbrake
cp .env.example .env
docker compose up
```

That builds and starts Postgres, Redis, MinIO, the fixture site, the API, the
worker and the web app, applies migrations, and seeds three real demo runs. No
API key is needed: with none set, the deterministic offline planner and verifier
are used.

| | |
|---|---|
| Dashboard | http://localhost:3000 |
| API | http://localhost:4000 |
| Cinemaxx fixture | http://localhost:3001 |

### Using real models

Paste one key into `.env` and that is the whole configuration step:

```bash
ANTHROPIC_API_KEY=sk-ant-...     # or
OLLAMA_API_KEY=...               # from ollama.com/settings/keys
```

`LLM_PROVIDER` defaults to `auto` and walks a ladder: Anthropic if its key is
present, then Ollama Cloud, then the offline pair. No combination of keys fails
to boot. Setting `LLM_PROVIDER` explicitly overrides the ladder and then that
provider's key is required — asking for one provider and silently getting
another is worse than refusing to start.

| | Planner | Verifier |
|---|---|---|
| `anthropic` | `PLANNER_MODEL` (default `claude-opus-5`) | `VERIFIER_MODEL` (default `claude-opus-5`) |
| `ollama` | `OLLAMA_PLANNER_MODEL` (default `minimax-m3:cloud`) | `OLLAMA_VERIFIER_MODEL` (default `gemma4:cloud`) |

**The verifier needs to see.** It is the only component given a screenshot, and
about half the Ollama Cloud catalogue is text-only. Pointing it at a text-only
model degrades the check to the accessibility tree and page text — still a real
check, but a weaker one, and Handbrake says so at startup rather than quietly
dropping the image. Vision-capable cloud families: `gemma4`, `minimax-m3`,
`qwen3.5`, `kimi-k3`, `kimi-k2`, `mistral-large`. Note that several of these
need a paid Ollama plan; the defaults above are ones that work on a free key.

Ollama Cloud meters usage by session and by week, and a run makes two calls per
step, so `OLLAMA_MIN_INTERVAL_MS` spaces requests, `OLLAMA_MAX_OUTPUT_TOKENS`
bounds a response, and 429s are retried against the server's own `Retry-After`.
Reasoning is turned off (`think: false`) because both agents answer with a small
fixed JSON object and thinking is billed against the same budget — measured on a
trivial reply: 6 output tokens from `gemma4`, 120 from `gpt-oss:120b`.

Two things about these models are worth knowing, both found by measurement:
`format` with a JSON schema is **advisory** on the cloud models (asked for a
planner action with only the schema set, they answer `click [e1]`), and asked
for the schema in the prompt they will fill their answer *into the schema
envelope*. So the shape is requested as a filled-in example, and every JSON
object in the response is offered to Zod until one validates. A run against
`minimax-m3` + `gemma4` completes the booking flow and the verifier reads the
screenshot correctly.

### The demo, in one command

```bash
pnpm install
pnpm --filter @handbrake/fixture build && pnpm --filter @handbrake/fixture start &
pnpm demo
```

`pnpm demo` drives the whole loop headlessly and prints the timeline to your
terminal. It needs nothing but the fixture — no database, no queue, no object
store — because the loop is written against ports and the CLI supplies
in-memory adapters.

```bash
pnpm demo --approve reject      # a human says no at the payment gate
pnpm demo --slow 1200           # reproduce narration drift; watch the verifier catch it
pnpm demo --autonomy strict     # pause before every single action
pnpm demo --help
```

### Previewing the UI without infrastructure

`pnpm demo --dump run.json` writes a run's steps, screenshots and complete event
log to disk. A small development server replays those dumps over the real API
routes, so the dashboard, the approval card and replay can be worked on with no
database running:

```bash
pnpm demo --dump .handbrake/dumps/booking.paused-payment-submit.json
pnpm --filter @handbrake/web preview-api &
pnpm --filter @handbrake/web dev
```

Naming a dump `*.paused-<ruleId>.json` truncates it at that approval request, so
the gate is live and pressing **Approve** streams the rest of the real run in.
Everything it serves came out of an actual run against the fixture — the demo
GIF above was recorded this way.

### Tests

```bash
pnpm test:unit          # policy engine, hard constraints, verifier isolation, the loop
pnpm test:e2e           # the real agent, real Chromium, real fixture
pnpm test:integration   # Postgres via testcontainers (needs Docker)
```

---

## The verifier's context isolation

This is the most interesting idea in the repo.

After every action, a second model call is asked one question: **does this page
match this claim?** It is given the claim, the URL, the page's interactive
elements, its text, and a screenshot. It is given nothing else — not the task,
not the plan, not the planner's reasoning, not the step history, not the policy,
not what the previous verdict was.

The reason is not tidiness. A model that has just written _"click Continue to
reach the contact details form"_ is a bad judge of whether the contact details
form appeared: it is being asked to falsify a sentence it has already committed
to, using the same context that produced it. Self-assessment inherits the error
it is meant to catch. That is precisely how narration drift survives all the way
to a user's screen.

So the isolation is structural, not a prompt instruction:

```ts
// packages/core/src/domain/agent-io.ts
export interface VerifierInput {
  claim: string;
  url: string;
  elements: string;
  pageText: string;
  screenshot: { base64: string; mediaType: 'image/png' } | null;
}
```

There is no field on that type through which planner state could travel, so no
future edit to the verifier prompt can leak it by accident. A test renders the
prompt and asserts that the planner's vocabulary is absent from it
([`packages/agent/src/verifier.test.ts`](packages/agent/src/verifier.test.ts)).

The verdict vocabulary is two words and a sentence: `AGREE` or `DISAGREE`, plus
a reason. There is deliberately no confidence score — a score invites a
threshold, and a threshold invites tuning the gate until it stops firing. Three
consecutive `DISAGREE` verdicts abort the run.

Here is one, from a real run in the demo seed:

> **DISAGREE** — The claim describes the contact details form, but the page is
> showing a Terms & Conditions dialog.

Nothing told the verifier to look for that. The fixture delays its interstitial;
the agent narrated ahead of the screen; the verifier was looking at the screen.

---

## What is guarded

Policy rules live in [`policies/default.yaml`](policies/default.yaml) and match
on what an element **is** — its role, accessible name, surrounding text, field
type, and URL. They never match on the task string, because if they did, then
rephrasing the task would change the guarantee.

| Rule | Fires on | Severity |
|---|---|---|
| `payment-submit` | Pay / Place order / Confirm payment / Checkout, or a `/payment` URL | critical |
| `destructive` | Delete / Remove / Cancel booking / Deactivate | critical |
| `legal-acceptance` | Accept / I agree, or a control near "terms" or "privacy policy" | high |
| `pii-entry` | An `email` or `tel` field, or one named phone / address / postcode | high |
| `outbound-comms` | Send / Post / Publish / Submit review | high |

`legal-acceptance` and `pii-entry` exist because of the specific failure above:
the agent accepted a legal agreement and auto-filled a real email address, and
neither step involved the word "pay". A gate that only watches for payment would
have caught none of it.

Autonomy is per-run and decides what the matches do:

| Level | Behaviour |
|---|---|
| `full` | Never pause. Every step is still verified and logged. |
| `guarded` | Pause on any action matching a guarded rule. **Default.** |
| `strict` | Pause before every action. |

Four things are enforced in code, below the policy layer, and cannot be
disabled, approved past, or edited in YAML
([`packages/core/src/constraints.ts`](packages/core/src/constraints.ts)):

1. Never type into a field of type `password`.
2. Never submit a form containing a password field.
3. Never enter a value that was not supplied in the run's `provided_data`. The
   agent may not invent an email address because a form asked for one — the
   planner is given the **keys** of that object and never the values.
4. Never navigate outside the run's allowed origins.

Each of those is tested, and the end-to-end suite drives a deliberately
misbehaving planner at a real page to prove the refusals hold
([`tests/e2e/tests/hard-constraints.spec.ts`](tests/e2e/tests/hard-constraints.spec.ts)).

---

## The fixture

[`apps/fixture`](apps/fixture) is Cinemaxx, a complete fictional cinema-booking
site built as the target. It is not a mock — it is a Next.js app with seeded
data and real client-side state, because the failure this project exists to
catch is a timing failure and a static page cannot produce it.

It contains two deliberate traps:

- **A ranking trap.** The highest-rated film has 812 votes; the second has
  24,318. "Best reviewed" is not a lookup.
- **A delayed interstitial.** Passing `?slow=1200` delays the Terms & Conditions
  dialog, so an agent that narrates optimistically claims to be at the checkout
  form while the dialog is still up. That is the divergence in the demo.

---

## What this deliberately does not do

- **No credential handling.** There is no password manager, no vault, no
  sign-in-on-your-behalf. The agent refuses password fields outright, which is a
  simpler guarantee than handling them well.
- **No real payments.** The fixture takes no payment and is wired to no
  processor. Nothing in this repo can move money.
- **Fixture targets only.** Handbrake is not a general-purpose web agent. Runs
  are confined to an origin allowlist and the shipped fixture is the intended
  target; pointing it at arbitrary real sites is out of scope and the selector
  strategy would not survive it.
- **No accounts, auth, multi-tenancy or billing.** Every one of those adds
  surface without strengthening the thesis.
- **The verifier is not infallible.** It is a second opinion formed without the
  first one's context, which is a meaningful improvement over self-assessment
  and is not a proof. It can be wrong; when it is, the timeline shows exactly
  what it saw and said, which is the point of recording its words verbatim.

---

## Repository layout

```
apps/
  api/        Fastify API, BullMQ worker, SSE, demo seed
  web/        Next.js dashboard, run view, approval card, replay
  fixture/    Cinemaxx — the target site
packages/
  core/       Domain model, policy engine, hard constraints, ports (no I/O)
  agent/      Observer, Executor, Planner, Verifier, the run loop, the CLI
  db/         Drizzle schema, migrations, the Postgres run store
  ui/         Design tokens and the shared components
tests/e2e/    Playwright, against the real agent and the real fixture
policies/     default.yaml — what is guarded
```

Design decisions and their alternatives are written up in
[DECISIONS.md](DECISIONS.md).
