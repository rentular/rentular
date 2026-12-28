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

---

## FIXED, same day, 2026-12-28

Owner said "fix it". Done on m1.

`/root/scripts/db-backup.sh` (mode 0700, root) now does the job, and root's crontab runs it **daily at 03:20**. The broken line is commented out in place with a note saying why, so the box owner can see what changed. Root's crontab was backed up first to `/root/crontab-root-20261228-161712.bak`, and every other line in it is byte-identical afterwards, verified by diff. No active crontab line contains a `%` any more.

Two files per run, into `/backup/m1/db/` (the sshfs mount to `bigbak`, so off-box):

- `all-databases-DATE.sql.gz`, what the old job intended, about 192M
- `rentular-DATE.sql.gz`, about 752K, so one site can be restored without unpicking the big one

Flags: `--single-transaction --hex-blob --routines --events --default-character-set=utf8mb4`. Files are written `.part` and renamed only after the `Dump completed` marker is confirmed, so a dump killed halfway cannot be mistaken for a good one; a markerless file is kept as `.bad`. Mode 0600, since the all-databases dump holds every tenant's data. Retention 30 days, scoped with `-maxdepth 1 -name '*.sql.gz'` so it cannot reach the monthly tarballs in `/backup/m1`.

### The reporting gap, which was the same bug again

Cron mail on this box goes to `/var/mail/root`. There is no root alias and the file does not even exist, so a failure reported that way would have been exactly as invisible as the bug being fixed. The script therefore reports for itself: every run writes to syslog under the tag `db-backup`, a success also writes `/backup/m1/db/LAST-RUN`, and a failure mails `jnuyens@gmail.com` from `noreply@rentular.com`, the same pattern the deliverability check already uses on this box.

Check it with:

```
journalctl -t db-backup --since '2 days ago'
cat /backup/m1/db/LAST-RUN
```

### Both paths were tested, not assumed

- **Success:** ran three times, exit 0 in about 35 seconds. Syslog line and `LAST-RUN` written. 32 `CREATE DATABASE` statements in the all-databases dump, both `longblob` columns and all three phase 14 tables in the rentular dump, `gzip -t` clean on both.
- **Restore:** the produced `rentular-*.sql.gz` was loaded into a scratch database as a throwaway user granted rights on that database alone, so a stray `USE rentular` could not reach production. Row counts came back payments 100, users 7, leases 14, properties 17, tenants 22, lease_documents 0, all matching production, and `lease_documents` restored with its 29 columns and both `longblob`s. Scratch database and user dropped, 0 remaining.
- **Failure:** a copy of the script aimed at a non-existent database exited 1, logged `FAILED: mysqldump failed for ...` at `user.err`, and queued mail to the admin address from `noreply@rentular.com`. Artifacts removed.

### Still worth doing, not done here

The monthly `/root/scripts/backup.sh` tars `/var`, which includes `/var/lib/mysql`. That is a copy of a live InnoDB datadir taken over hours and is not restorable with confidence. It is harmless to keep, but it should not be counted as a database backup now that a real one exists. Trimming `/var/lib/mysql` out of its tar would save `bigbak` a couple of GB a month. That is the box owner's call, on a shared box, and was left alone.
