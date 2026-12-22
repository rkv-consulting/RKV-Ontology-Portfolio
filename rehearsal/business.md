# Full-row business rehearsal

Every frozen input row has one supplemental proposal, read back after the case runs.
The dictionary stores action, value and required owner version in that order.
The compressed stream holds one little-endian uint16 index per row. The digest
includes the original ID. Python reconstructs the expected proposals independently.

These are synthetic assumptions separate from the original queue and site fixtures.

* Commerce uses the demo ownership engine with one account per order, a 24-hour
  delay, due hour i modulo 25, tickets every seventh order and unit prices cycling
  through 9999, 10000 and 10001 cents. Value is exposure before eligibility filters.
* Field service models one technician per site with 30-minute appointments, five
  minutes of travel each way and missing skills every thirteenth request.
  The supplemental shift lasts 480 minutes. A visit must fit with travel
  in both directions. Later proposals remain on hold and do not consume time.
  Value is occupied-through minute or zero.
* Property uses 30, 60 and 90 second arrival estimates. Value is deadline slack
  in milliseconds. Zero or negative slack requires escalation. No access is granted.
* Manufacturing adds an inspection hold every seventeenth row
  and holds the entire first site lot in partial conflicts. Value is stock
  remaining after each simulated pick, or zero when there is no pick.

Indices start at zero. Version 2 marks a transfer. These are proposals only.
The separate site fixtures, crash exercises and formal acceptance gates still apply.

Commerce batches reject foreign tenants before mapping to the engine's demo
namespace. On transfer, a second assessment presents the prior owner with a
consistent account manifest and must fail against the current binding.
The owner version field alone is a scenario label. Other domains do not use
commerce bindings. The comparison regenerates inputs and validates both runs
before mutating their common facts and recording the count in the summary.

Each eligible commerce transfer is challenged separately. Exact retries of
an already published summary must match its bytes. Run each new campaign in
a fresh checkout. Shards are published only after all their cases finish.
A post-link cleanup or directory sync failure reports PUBLICATION_UNCONFIRMED.
Preserve the target and verify the bytes before retrying. A conflicting target
is never replaced. A truncated or missing report cannot count as a run.

If publishing a retained report fails with PUBLICATION_UNCONFIRMED,
use the filename and SHA256 from that error with
`node allcases.cjs confirm allcases-one0.jsonl <sha256>` (substitute the
affected report). Confirmation checks durable bytes only. It never
regenerates timings or gives case credit. Run compare again to check all
shards. Only a leftover temporary hard link to the same report inode is
recognized and reported during generation or readback. An unrelated temporary file blocks the checkout.
Use a fresh checkout to regenerate a campaign if a required shard is missing.

The original digest must come from the interrupted process's output.
The confirmation command checks byte equality and directory sync only.
It never establishes the provenance of a supplied digest. Keep the original
error log for audit. If cleanup cannot remove a conflicting temporary file,
preserve the directory for inspection and use a fresh checkout.
