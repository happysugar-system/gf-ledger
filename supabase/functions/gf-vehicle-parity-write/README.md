# Staged GAS-parity registration / editing API

The new endpoint and RPC are **not deployed**. No production schema, staff access, or
ledger data was changed. The client preview continues to refuse all writes.
The migration has not been executed against an isolated Postgres database; the SQL
integration test is supplied for that environment and remains unexecuted.

The candidate implements GAS registration validation (plate OR VIN, selected group
and status), checks staff at the edge AND via a private authorization helper, uses
a persistent request journal rather than only the most recent request, compares
every changed value to its expected original, and serializes identity checks and
updates. RPC access is exclusively granted to service_role. It queues changed data
using the existing pending fields/revision contract.

Before activating GF_VEHICLE_PARITY_WRITE_ENABLED:
- Verify the staged migration and integration test in an isolated database and
  review grants, locks, date parsing, and old concurrent writers.
- The existing sync worker is not yet confirmed to handle all GAS-editable fields,
  formula cells, or new row group/status. It must write literal values and reject
  changed cells using the sheet baseline, not blindly overwrite them.
- Complete missing formula metadata, coordinate all legacy writers, confirm two-way
  sync and new registration without duplicate rows, then test real staff sessions.
- Connect the preview write contract, preserve request IDs across network retries,
  and implement assignment/undo/cancel/revive parity separately.
