# Decisions

Each entry is a decision, what else was on the table, and why this one won.

---

## 1. The verifier gets the page, and nothing else

**Decision.** The Verifier is a separate model call whose input type is
`{ claim, url, elements, pageText, screenshot }`. It never receives the task,
the plan, the planner's reasoning, or the step history.

**Alternatives.** The obvious cheaper design is one call: ask the planner to
act and then to self-assess. A middle option is one model with two prompts,
sharing the conversation.

**Why.** A model that just wrote "click Continue to reach the contact form" is
being asked whether the contact form appeared. It has already committed to that
sentence, and the same context that produced the claim is the context being
asked to falsify it. Self-assessment inherits the error it is supposed to catch.
Isolating the verifier costs a second call per step and buys an opinion formed
without knowing what answer was expected.

The isolation is enforced by the shape of `VerifierInput`
([packages/core/src/domain/agent-io.ts](packages/core/src/domain/agent-io.ts)),
not by prompt discipline — there is no field a future edit could smuggle
planner state through. A test reads the rendered prompt and asserts the planner
vocabulary is absent
([packages/agent/src/verifier.test.ts](packages/agent/src/verifier.test.ts)).

---

## 2. Policy matches on the page, never on the task

**Decision.** Rules in [policies/default.yaml](policies/default.yaml) match on
element role, accessible name, nearby text, input field semantics, and URL. The
task string is not an input to the policy engine.

**Alternatives.** Ask a model "is this action risky?", or match on intent
extracted from the task.

**Why.** If the guarantee depends on the task text, then rephrasing the task
changes the guarantee — and the person rephrasing is usually not thinking about
safety at all. "Book me tickets" and "just have a look around" must both stop at
the same Pay button. Matching on what the element *is* makes the pause a
property of the run's configuration rather than of its prompt, which is the
whole thesis. It also means the rules are reviewable by someone who does not
read TypeScript, and a policy change reads as a policy change in the diff.

The engine is pure functions with no I/O
([packages/core/src/policy/engine.ts](packages/core/src/policy/engine.ts)) and
was fully tested before anything touched an LLM.

---

## 3. Hard constraints live in code, above the policy layer

**Decision.** Four things are refused in the executor regardless of policy,
autonomy or approval: typing into a password field, submitting a form
containing one, entering a value that was not supplied with the run, and
navigating outside the allowed origins
([packages/core/src/constraints.ts](packages/core/src/constraints.ts)).

**Alternatives.** Express them as critical-severity policy rules, so everything
is uniform.

**Why.** A policy rule can be edited, disabled, or approved past. These four
cannot be, and that difference is the point — "the agent will never type your
password" is not a claim you want mediated by a YAML file someone can change.
Making them a separate layer also fixes their ordering: constraints are checked
*before* the approval gate, so an action the system will not perform is never
dressed up as a question. There is no Approve button on typing a password,
because pressing it would not make it happen.

---

## 4. Everything is an event; the UI is a projection

**Decision.** The `events` table is the source of truth. Run history, the live
timeline and replay are all folds over it
([apps/web/src/lib/projection.ts](apps/web/src/lib/projection.ts)). The SSE
stream sends the row's `seq` as the SSE event id, so a reconnecting client sends
`Last-Event-ID` and resumes exactly where it stopped.

**Alternatives.** Keep mutable `runs`/`steps` rows as the truth and treat events
as notifications.

**Why.** An audit tool whose screen state cannot be reconstructed from its
database is not much of an audit tool. Because the live view and replay fold the
same events, they cannot disagree, and "what the reviewer saw when they approved
this" is answerable months later. The cost is that a step's current state is a
reduction rather than a row read; the `steps` table is still maintained for
cheap queries, but nothing in the UI depends on it being right.

---

## 5. A deterministic offline planner and verifier, used by default

**Decision.** `LLM_PROVIDER=scripted` selects a hand-written planner/verifier
pair ([packages/agent/src/llm/scripted.ts](packages/agent/src/llm/scripted.ts)).
It is the default in `.env.example`, in CI, and in the demo.

**Alternatives.** Require an API key to run anything. Or stub the verifier to
return a fixed verdict.

**Why.** Two reasons, and the second is the important one. First, `docker
compose up` and `pnpm test` work with no key and no network. Second — and this
is why the scripted verifier is a real classifier rather than a stub — a seeded
run that says `verdict: disagree` proves nothing, because anyone can write that
into a fixture. The offline verifier classifies the screen from the page's own
structure, sees only the claim and the page, and genuinely disagrees when they
do not match. The narration-drift scenario in the demo is caught, not staged.

Swapping in `LLM_PROVIDER=anthropic` changes the two implementations behind the
`Planner` and `Verifier` interfaces and nothing else.

---

## 6. No server-side model fallbacks for the verifier

**Decision.** The Anthropic calls do not enable server-side model fallbacks. A
verifier that cannot answer raises `VerifierUnavailableError`, and the step is
recorded with verdict `skipped`.

**Alternatives.** Configure a fallback model so a capacity error transparently
reroutes and the run keeps moving.

**Why.** The product is the audit verdict, and the verdict's provenance is part
of it. Silently rerouting to a different model changes which model produced the
finding without changing what the record says produced it. Recording `skipped`
is worse for the run and better for the log: it is visible, and it is true. The
one thing never done on failure is defaulting to AGREE — a verifier that
approves when it is broken is worse than no verifier, because it manufactures
confidence.

---

## 7. The worker is a separate process from the API

**Decision.** `apps/api/src/server.ts` and `apps/api/src/worker.ts` are separate
containers sharing one image. Runs are BullMQ jobs; concurrency is 1 per worker.

**Alternatives.** Run the browser in the API process and stream over the same
connection.

**Why.** A run holds a Chromium instance for its entire lifetime, which may
include twenty minutes paused on a human. A browser that wedges or runs out of
memory must not take the HTTP surface down with it, and a redeploy of the API
must not kill in-flight runs. The queue is also what makes a run survive a
restart. The cost is that the worker and the API have to talk: Redis pub/sub
carries the nudge, Postgres carries the truth, and the approval gate polls the
database as a fallback so a dropped message costs latency rather than a stranded
run.

---

## 8. The fixture is a real site, not a mock

**Decision.** [apps/fixture](apps/fixture) is a full Next.js cinema-booking site
with seeded data, a deliberate ranking trap (a 9.4-rated film with 812 votes
against a 9.1 with 24,318), a delayed Terms & Conditions interstitial, and a
sign-in page whose only purpose is to have a password field.

**Alternatives.** Point the agent at a static HTML page, or at a real website.

**Why.** A static page cannot produce the failure this project exists to catch.
The narration-drift bug is a *timing* bug — the agent claims to have reached the
checkout form during the window where the interstitial has not yet appeared —
and it only reproduces against something with real client-side state. Pointing
at a real website, meanwhile, would make the demo non-deterministic, make the
tests flaky, and involve driving a browser through someone else's checkout. The
fixture is deliberately written as though by a third party: it duplicates its
seeding helpers rather than importing them from `@handbrake/core`, because from
Handbrake's point of view it is not part of the system.

---

## 9. Zod 3 with hand-written JSON Schema for structured outputs

**Decision.** The Anthropic SDK's `zodOutputFormat` helper requires Zod 4. The
repo is on Zod 3, so the two output schemas are written out as explicit JSON
Schema in
[packages/agent/src/llm/structured.ts](packages/agent/src/llm/structured.ts) and
the responses are parsed with the Zod schemas afterwards.

**Alternatives.** Migrate the monorepo to Zod 4.

**Why.** Zod schemas are load-bearing in five packages — the domain model, the
API contract, the env validator, the policy document, the event payloads. A
migration for the benefit of two call sites is a large diff through the most
safety-relevant code in the repo, reviewed under time pressure, to save about
forty lines. The forty lines are duplicated structure and are the weaker
version; that is the trade being made, and it is written down at the call site
so it can be undone deliberately.

---

## 10. One key in `.env`, and a ladder to resolve it

**Decision.** `LLM_PROVIDER` defaults to `auto` and resolves by which key is
present: Anthropic, then Ollama Cloud, then the deterministic offline pair. Both
providers implement the same `Planner` and `Verifier` interfaces and share the
same pure prompt builders.

**Alternatives.** Require the provider to be named. Or support one provider and
tell people to fork.

**Why.** Every configuration a reviewer can get wrong is a reviewer who does not
see the thing work. There is no combination of keys that fails to boot, and no
key at all still gives a complete working system, because the offline pair is a
real implementation rather than a stub. Anthropic sits above Ollama because the
verifier prompt was written and tuned against those models; the ladder is a
preference order, not a claim that they are interchangeable.

The port boundary is what made the second provider ~200 lines. What it does not
get to change is the isolation: `buildVerifierPrompt` is a pure function and
both providers call it, so the verifier sees the same fields either way.

Two things are provider-specific and worth stating. Ollama's client is *shared*
between the planner and the verifier, unlike Anthropic's, because what is shared
is a rate limiter and the quota it protects is per account -- it still carries no
conversation state. And a text-only verifier model is announced loudly at
startup, because the verifier's independence rests on it looking at the page,
and a weaker check that renders identically in the timeline is the kind of
silent degradation this project exists to argue against.

---

## 11. What I would do differently with more time

**Two-model verification for the critical gates.** Right now one verifier looks
at every step. For `critical`-severity actions — the payment submit, the legal
acceptance — I would run two verifiers of different models over the same
`VerifierInput` and treat disagreement between them as its own signal, distinct
from disagreement with the agent. The interesting case is not "did the agent
lie", it is "are two independent observers unsure what this screen is", and
that is exactly the moment a human should be looking. The plumbing supports it
already (the verifier is behind an interface and gets no shared context), so
this is a scheduling and cost question rather than an architectural one. I left
it out because a second verifier doubles the per-step cost for a benefit I could
not demonstrate on a fixture that behaves deterministically — which is itself a
sign that the fixture would need to grow an ambiguous screen before the feature
could be justified.

**Also on that list, honestly:** the `steps` table and the event log encode
overlapping state, and I would collapse the former into a materialised view
rather than maintaining both by hand.
