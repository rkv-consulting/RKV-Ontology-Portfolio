# RKV engineering team

**Start with the [current T3 execution plan](PLAN.md).** [Read the run history](ITERATIONS.md) before assigning work.

## Historical setup

**Archived Kanban exercise.** The visits implementation and tests already exist on the Phase 2 team branch. Use [T3 setup](T3-HOST.md) and [the current work log](ITERATIONS.md). Do not enqueue the historical visits cards alongside another scheduler. The following describes the original task contract and alternative setup.

Use one always-on Mac or Linux host and a dedicated unprivileged account. Hermes schedules work and holds the conversation about each task. Claude Code writes a patch. A separate Hermes profile writes tests. Codex CLI reviews both patches. GitHub carries reviewed changes back to ChatGPT. The CLI workers start their own sessions. This setup cannot import your open chats or wake this ChatGPT thread in the background.

## 1. Prepare the host once

Use Node 24, a recent Git, GitHub CLI and current [Hermes](https://hermesagent.com/docs/user-guide/features/kanban-tutorial), [Claude Code](https://code.claude.com/docs/en/cli-reference) and [Codex CLI](https://developers.openai.com/codex/noninteractive/). Authenticate the CLIs with your approved accounts on the same host. Make sure the **gateway service** can see the same executables and working directories as your terminal. A remote Hermes VPS cannot see a checkout or CLI login on a laptop.

Use the dedicated clone only for this project. Check the PR and team scripts before starting. Use a repository-scoped read credential, no customer secrets, and no deployment privileges. Git worktrees isolate edits but share Git configuration, refs and the operating system user. A worker with terminal access can exceed a prompt's instructions. Use a disposable VM with restricted credentials and egress for unattended work.

```sh
gh repo clone rkv-consulting/RKV-Ontology RKV-Team
cd RKV-Team
gh pr checkout 3
node team/board.cjs plan
node --test
```

The plan is offline. Inspect the three tasks, base commit, directories and branch names. If the draft has since merged, use the reviewed commit containing these scripts.

## 2. Create a board and three worker profiles

Skip creations that already exist. These examples keep provider keys out of inherited profiles. Run each setup and configure only approved providers. Set account spending limits, including those for Claude Code and Codex, before starting. Configure terminal access only on the isolated host. Check that each worker can run its assigned command without an interactive login.

```sh
hermes kanban init
hermes kanban boards create rkv-ontology --name "RKV Ontology"
hermes profile create rkv-build --no-credentials --description "Run Claude Code on a scoped patch"
hermes profile create rkv-qa --no-credentials --description "Author independent synthetic contract tests"
hermes profile create rkv-review --no-credentials --description "Run a read-only Codex review"
hermes -p rkv-build setup
hermes -p rkv-qa setup
hermes -p rkv-review setup
node team/board.cjs doctor
```

Choose a lower-cost model already approved for your synthetic test data for QA. Kimi or DeepSeek can fill this role if configured in Hermes. The two orchestration profiles need reliable tool calling. The CLI tools have their own model selection and billing. The doctor checks executable versions, clean origin, profile names and board access. It cannot verify model entitlements, actual permissions, billing, daemon PATH or tool policies. If a command differs, check the installed CLI help before proceeding.

## 3. Start one bounded run

Enqueue only after confirming the plan. A running gateway may start work immediately. Starting a shared gateway can also process unrelated queued jobs. Use a dedicated Hermes home or inspect other boards first.

```sh
node team/board.cjs enqueue
hermes kanban --board rkv-ontology list
hermes gateway start
hermes dashboard
```

Skip the gateway start if it is already running. Open the local dashboard at [127.0.0.1:9119](http://127.0.0.1:9119) and choose the RKV board. Do not expose the dashboard publicly. Keep the host awake. The gateway polls eligible work continuously. When the queue is empty, it waits. This launcher creates one three-card experiment per base commit. It does not spawn new feature requests indefinitely.

- **Build and QA run in parallel.** Each has a separate branch and a sibling worktree. The task body asks Hermes to run the scoped CLI wrapper for build. QA authors tests independently.
- **Review waits for both.** The reviewer reads both parents and uses Codex in read-only mode to inspect two Git diffs. Check the cards for actual CLI output and commit IDs. Hermes is responsible for invoking the wrapper, so an assigned card alone proves nothing.
- **Stop and recover.** Use the dashboard to block work and check for running workers. To stop a dedicated gateway, use `hermes gateway stop` and verify subprocesses have exited. Blocking a card does not reverse writes. Each task requests 30 minutes and one retry. Runtime limits are separate from spend limits. If enqueue fails midway, inspect existing cards and branches first. Task keys protect repeat creates on a board. The launcher refuses to reuse a dirty or advanced worktree.

## 4. Bring the result back here

Check out a new integration branch from the exact base, inspect both patches, then apply only locally reviewed commits. Run the complete suite in isolation before publishing. For example, substitute the actual SHAs from the cards below.

```sh
git switch -c review/visits BASE_SHA
git cherry-pick BUILD_SHA QA_SHA
node --test
git diff --stat BASE_SHA
```

After review, push that integration branch and open a **draft** pull request against the corresponding base branch. The launcher never pushes, merges or messages anyone. Give ChatGPT the pull request number and ask it to review the diff, failed checks and next acceptance test. Keep a short handoff in each PR with the base, head, owner, test results, remaining risk and blocked decision. No agent needs your chat cookies, API keys in task text or access to all personal files.

For the next approved feature, write a different contract, update card titles, CLI prompts and task keys in a reviewed commit, then inspect the plan again. For ad hoc work use the dashboard with the same branch and review rules. Do not run the visits exercise against every commit automatically.

## First task contract for the workers

Test whether a second industry can reuse the decision engine. Implement an offline CommonJS export `mapVisits(visits, tenant, origin)` in `adapters/visits.cjs`. Return one engine row per uncovered, scheduled visit assigned to a technician who is unavailable. No network, state changes or desk calls. Use the same input order. Return an empty list when no visits need attention.

Inputs are an array of objects with `tenant, visitId, customerId, technicianId, status, technicianAvailable, coverage, plannedAt, dueAt, amountCents, ticketOpen`. Require unique visit IDs, identifiers matching the reader's validId, matching tenant, booleans, safe whole cents in [0, 10000000000], and canonical UTC ISO strings with milliseconds. Times must fall on whole-hour offsets from origin with 0 ≤ planned ≤ due. Reject the entire input on malformed or foreign rows, even if a row would be excluded. Valid statuses are scheduled, completed and cancelled. Valid coverage values are none, partial and full. Exclude full coverage and available technicians. Partial coverage alone is insufficient.

Output fields are `tenant, id, customer, resource, planned, due, amount, state, ticket`. Use the visit ID, customer ID, technician ID, hours relative to origin, cents, state open and the supplied ticket flag. Include a midnight crossover, cancelled visit, duplicate ID, wrong tenant, partial coverage, fractional offset and open ticket in independent tests. Keep ticketed visits in the mapping so policy can hold them later. This is a coding exercise for the next phase, not a live connector.

## References

[Hermes task lifecycle](https://hermesagent.com/docs/user-guide/features/kanban) · [Profiles](https://hermesagent.com/docs/user-guide/profiles) · [Claude Code worker](https://hermesagent.com/docs/user-guide/skills/bundled/autonomous-ai-agents/autonomous-ai-agents-claude-code) · [Codex worker](https://hermesagent.com/docs/user-guide/skills/bundled/autonomous-ai-agents/autonomous-ai-agents-codex) · [Optional agent mailboxes](https://github.com/Dicklesworthstone/mcp_agent_mail)

The repository tests cover isolated Git worktrees, command construction, dependency order, rejection of malformed replies and a fake Hermes runner. A live three-provider run still needs an authenticated host.
