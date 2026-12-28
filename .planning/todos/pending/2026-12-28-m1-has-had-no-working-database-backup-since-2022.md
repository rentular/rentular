# m1's scheduled database backup has never produced a file

**Found:** 2026-12-28, answering plan 14-21 task 3 step 1 ("check how the regular backup of the rentular database is taken").

Root's crontab on m1:

```
0 7 1,3,5 * * mysqldump --all-databases --user root | gzip -c - > /backup/all-databases-$(date +%Y%m%d).sql.gz > /dev/null 2>&1
```

cron treats an unescaped `%` as the end of the command line and feeds everything after it to the command's stdin. There are three bare `%` here and no escaped ones, verified with `od -c` on the crontab line. The command cron actually hands to the shell therefore ends at:

```
mysqldump --all-databases --user root | gzip -c - > /backup/all-databases-$(date +
```

An unterminated `$(` is a syntax error, so nothing runs and nothing is written. Output went to `/dev/null` as well, so the failure was never visible.

Evidence that it has never worked: a filesystem-wide search for `*all-databases*` returns exactly one file, `/root/scripts/all-databases-20220403.sql`, dated **April 2022**. `/backup/` contains no `all-databases` file.

## Why this matters now

Phase 14 puts signed rental agreements and key receipts in the database as `longblob` columns on `lease_documents`. Those PDFs are the signed originals. Before this phase, a lost database meant lost bookkeeping that could be reconstructed from bank statements and email. After it, a lost database means lost signed contracts.

## Scope

m1 is shared: about 40 unrelated databases belong to other sites on the same box. The missing backup is theirs too. The fix is a server-wide change and belongs to the box owner, not to this phase, so nothing was changed. One manual backup of `rentular` alone was taken on 2026-12-28 and sits in `/home/jnuyens/db-backups/`.

## The fix, when the box owner wants it

Escape the percent signs, or better, move the command into a script so cron never has to parse it:

```
0 7 * * * /root/scripts/db-backup.sh
```

with the script doing roughly:

```sh
#!/bin/sh
set -eu
out="/backup/all-databases-$(date +%Y%m%d).sql.gz"
mysqldump --all-databases --single-transaction --hex-blob --routines --events \
  | gzip -c > "$out.part"
mv "$out.part" "$out"
find /backup -name 'all-databases-*.sql.gz' -mtime +30 -delete
```

Four changes worth making at the same time:

1. `--single-transaction`, so InnoDB tables are consistent and unlocked during the dump.
2. `--hex-blob`, the documented flag for binary columns. A round-trip test on 2026-12-28 showed this MariaDB restores a 23 KB PDF byte-exact even without it, so this is belt and braces rather than a defect.
3. Daily rather than the 1st, 3rd and 5th of the month.
4. Write to `.part` and rename, so a dump killed halfway cannot be mistaken for a good one, and do not send stderr to `/dev/null`: let cron mail the failure.

A restore should then be tested once, not assumed. The check in `14-21-SUMMARY.md` under "Task 3" is the pattern: restore into a scratch database, compare stored length and sha256, drop the scratch.
