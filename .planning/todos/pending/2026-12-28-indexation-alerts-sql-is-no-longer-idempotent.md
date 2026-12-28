# indexation-alerts.sql is no longer idempotent and would drop two enum values

**Found:** 2026-12-28, while applying the waiting DDL to m1 for plan 14-21.

`packages/db/sql/indexation-alerts.sql` carries this in its header:

> Idempotent: safe to run more than once.

That was true when it was written. It is false now. The file contains:

```sql
ALTER TABLE communications
  MODIFY COLUMN channel ENUM('email','sms','letter','whatsapp')
```

m1's `communications.channel` is currently:

```
enum('email','sms','letter','whatsapp','signal','internal')
```

`'signal'` and `'internal'` were added later, by another phase or quick task, and this file does not know about them. Re-running it would rewrite the column without those two values. MariaDB turns an out-of-range enum value into the empty string on such a MODIFY, so any `communications` row on the signal or internal channel would be silently blanked, not rejected.

The same risk applies to its `MODIFY COLUMN type` list, which should be checked against the live enum before the file is ever run again.

It was not re-run on 2026-12-28: a column-presence check proved it already applied, so it was skipped. The next person to work through `packages/db/sql/` in order, trusting the header, will not be so lucky.

## Why this class of file is dangerous

A `MODIFY COLUMN ... ENUM(...)` is idempotent only against the schema it was written for. Every later enum addition makes an older file destructive. There are other files in `packages/db/sql/` using the same pattern, including `holosign-signing.sql`, whose `ALTER TABLE webhook_events MODIFY COLUMN status` restates the full list. That one is current as of today, and will rot the same way.

## Options

1. Edit the header of `indexation-alerts.sql` to say it is spent and must not be re-run, and leave the statements alone. Cheapest, and honest about the file being history rather than a tool.
2. Rewrite the two MODIFY statements to the enum lists that are live today. Keeps the file runnable, but only until the next addition, and it quietly stops being the record of what that phase did.
3. Add a check to the DDL parity test that every `MODIFY COLUMN ... ENUM` in `packages/db/sql/` is a superset of the matching drizzle column's enum. This catches the whole class at CI time rather than one file. It needs the drizzle enum lists, which `holosignDdl.test.ts` already knows how to read.

Option 1 plus option 3 together is the real fix: mark the spent file, and stop the next one rotting unnoticed.
