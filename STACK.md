# RKV technology stack

Saved as agreed. This is a staged selection guide. The local exercise has no cloud account, API keys or external packages.

| Layer | Target tools | When to use them |
| --- | --- | --- |
| Executable lab | JavaScript, HTML, Node.js 24, SQLite | Reproducible fixtures, browser report, local approval and replay |
| Core languages | Python, TypeScript, SQL | Policy, data pipeline, typed interfaces and queries |
| App | Next.js, React, TypeScript | Review the evidence, authorize a specific proposal, show resulting state |
| API | FastAPI, Pydantic, Python functions | Validate inputs, calculate impacts, authorize and recheck every action |
| Business records | PostgreSQL, foreign keys, relationship tables | Default source of canonical IDs, links, policies, snapshots, decisions, receipts and outcomes |
| Data intake | Custom API connectors, webhooks, Airbyte | One client export or API first. Use a bulk sync tool for repeatable reads where justified. Keep external writes in a narrow adapter. |
| Transformations | Polars, dbt | Polars for file processing. Add dbt when SQL models, tests and lineage span many tables. |
| Long-running actions | Temporal | Adopt for retries, human approvals, scheduled rechecks and recovery across process restarts |
| AI | OpenAI or Claude, LangGraph, MCP | Start with one provider for structured extraction and summaries. Add LangGraph for branching reasoning or MCP to expose narrow tools to multiple clients. Keep policy, money and permissions outside the model. |
| Simulation | SimPy, Google OR-Tools | Add event queues for arrivals and service durations, constrained optimization for calendars or routes. Current ranking assumes constant cost and effort. |
| Deployment | Docker, AWS | Reproduce a local environment, then isolate and deploy each pilot under agreed client controls |
| Enterprise identity | WorkOS or enterprise SSO | Authenticated user and role, scoped client identity, database isolation and explicit approval policy before live use |
| Monitoring | OpenTelemetry, Grafana | Trace source lag, decisions, retries, failures, read-back mismatches and resolution time |
| Tests | Pytest, Playwright | Test policy, API, tenant isolation and browser flows in the production candidate. The included lab uses node:test with a minimal DOM stand-in. |
| Graph, optional | Neo4j | Benchmark only if deep dependency traversals have become hard to express or operate in SQL |
| Analytics, optional | ClickHouse | Add if repeated analytical workloads interfere with operational transactions |
| Streaming, optional | Kafka or Redpanda | Add for replayable event streams when simpler scheduled reads and queues miss an agreed freshness goal |

## Keep the result portable

The first production candidate should use one app, one API, PostgreSQL, one read connector and one destination. Pin the current test fixtures. Require both the Python policy and this JavaScript baseline to return the exact same impacted IDs and integer-cent amounts before switching. Have the API own one authoritative policy once migrated. Version the business configuration and store the source snapshot ID with every decision.

A new industry requires entity mappings, the true dependency path, timing semantics, response policy, role limits, outcome source and a test pack. If one order line can depend on two resources, use a link table and count each affected line only once. Do not treat the demo tenant string, a CLI flag or an AI prompt as an identity check.
