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
  Value is occupied-through minute or zero.
* Property uses 30, 60 and 90 second arrival estimates. Value is deadline slack
  in milliseconds. No access is granted.
* Manufacturing adds an inspection hold every seventeenth row. Value is stock
  remaining after each simulated pick, or zero when there is no pick.

Indices start at zero. Version 2 marks a transfer. These are proposals only.
The separate site fixtures, crash exercises and formal acceptance gates still apply.
