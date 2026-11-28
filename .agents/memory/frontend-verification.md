---
name: Frontend verification boundaries
description: Avoid false build failures when checking private project-model UI in isolation.
---

Prefer the application's normal module-resolution pipeline for isolated frontend checks. A standalone bundler is not automatically equivalent to the running Vite application.

**Why:** An isolated browser harness initially failed on raw-document imports and case-overlapping component/helper names that the application's normal resolver handles. Those were harness failures, not evidence of a broken application.

**How to apply:** Keep private UI authorization intact. When testing components outside the authenticated page, use canonical fixture builders and clearly distinguish isolated UI verification from verification of the signed-in application.

Native copy unit tests should inject an in-memory clipboard writer, not read and
restore the system's general pasteboard.

**Why:** An independent Mac audit reported a 174-second tap-to-copy test that
accessed the general pasteboard. OS clipboard behavior must not determine a
deterministic unit test's timing or require unrelated clipboard data.

**How to apply:** Assert the copied value through the injected writer; keep actual
device clipboard verification separate from offline native tests.

The documented browser-testing subagent kind may be unavailable in this environment.

**Why:** The runtime rejected the testing kind despite its skill being present. An isolated browser check was still possible with the preinstalled Chromium, without installing project dependencies.

**How to apply:** Treat runtime capability errors as environment limits, not application failures. Keep any fallback browser test isolated from production and report its engine; Chromium success is not Safari/iPhone or actual provider-callback verification.

An isolated PostgreSQL rehearsal does not verify production-only read queries skipped by its test mode.

**Why:** A green rehearsal and full mocked test suite missed a company-page SQL query against nonexistent production columns because that read was disabled for the retained test copy. The page then returned a sanitized 503.

**How to apply:** Audit the skipped production branches against the real schema with read-only queries before claiming readiness. Exercise their SQL contract in regression tests, and do not treat a generic owner-only error footer as evidence of an authentication failure.

Imports into an existing editable document must also pass an ordinary editor save round-trip, not only storage readback or MCP retrieval.

**Why:** A compact imported book could be read correctly while the editor regenerated duplicated Markdown and exceeded its document-size limit on the next small edit. Readability alone did not preserve editability.

**How to apply:** Test a near-limit existing document through the shared editor serializer and save command, retaining every canonical field and history. Compress duplicated presentation, never silently trim source content.

Future empty teams belong in a separate «Планы» block; the future secretary team must not borrow the living Katya's portrait.

**Why:** The owner explicitly separated future teams from actual employees.

**How to apply:** Keep this a display distinction, without removing model records. The current review and ZIP requirements are in [Правила v3 — порядок проверки](stage-review-policy.md).

Backward-compatible API fields do not prove that an older installed client can
complete the whole chat → proposal → confirmation workflow.

**Why:** The decoder tolerated additive fields, yet production rejected model
proposals before returning any card. Successful short model dialogues did not
establish readiness for an existing long conversation.

**How to apply:** Separate wire compatibility from server generation and task
creation. Check persisted action/status and sanitized validation evidence before
recommending an iOS rebuild or claiming that the end-to-end path works.

An installation reporting success is not proof that a DOM test dependency supports the current Node runtime.

**Why:** A newer DOM package installed successfully but its transitive HTTP library failed before Vitest could start the browser-like worker.

**How to apply:** Check the actual Node version against package engines and lock a compatible maintained major. Do not upgrade the application's runtime merely to add an isolated UI test. Treat a worker-start failure as no test result, not a passing suite.

Passing native assertions do not establish that screenshot attachments show the
tested screen, correct theme, or every off-screen section.

**Why:** A Mac report found blank Settings attachments and a white dark-mode
capture despite passing layout tests. Changing the Settings capture from layer
rendering to drawHierarchy produced usable images; a real light-theme title
contrast issue then became visible.

**How to apply:** Inspect actual attachments before accepting visual coverage.
Distinguish capture defects from app defects and assertions from visible
evidence. Preserve any Mac-only test correction before preparing the next delta.

A navigation-title screenshot immediately after changing the window theme can
capture a transient, unreadable title rather than the settled interface.

**Why:** A Mac diagnosis reproduced the missing light Settings title shortly
after a dark-to-light switch; opening in light mode or allowing the transition
to settle produced a readable title.

**How to apply:** Establish the intended theme before presenting the screen, or
wait for the actual theme/render transition before capture. Do not classify a
single transient screenshot as a confirmed app regression.

Validate the existing Mac checkout by its HEAD ancestry and source delta, not
by requiring its local branch name to equal the permanent remote branch.

**Why:** The Mac report confirmed the expected code and a clean working copy
under a differently named local branch; a literal branch-name gate would
incorrectly block the next handoff.

**How to apply:** Keep fetching the permanent iOS remote branch, require a clean
copy and fast-forward ancestry, and preserve local work. Do not rename branches
or replace the checkout just to satisfy a name check.
