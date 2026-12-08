# Testing and measuring

Test the FileMaker side on its own first (run `List Records` with a JSON parameter from Script
Workspace, the Data API, or any script runner), then the page.

## Order of tests — smallest first

1. **One small day** (tens of records): first page, each sort, both directions. Check `total`
   against a plain find, and the rows by eye.
2. **Error paths**: unknown sort, offset past the end (empty page, not an error), a limit of 0
   and 301 (refused), dates the wrong way round, a search containing `*` or `==` (cleaned, not
   "everything").
3. **A busy day** (hundreds to a few thousand): first, middle, last page per sort.
4. **The biggest range allowed** (a month, a quarter): same pages; watch `ms` and
   `trace.finds`.

Run one call at a time. A loop bug on a big set can lock FileMaker Pro until it is
force-quit; on Server it holds a session. That is what the guards and the deadline are for —
if a guard fires, read `data.where` and `data.detail` before changing anything.

## Compare with SQL once per sort column

On a test set of up to ~10,000 records (SQL gets slow above that), compare each page with:

```
ExecuteSQL (
  "SELECT \"ID\" FROM \"Invoice\" WHERE \"ID_Company\" = ? AND \"InvoiceDate\" BETWEEN ? AND ?
   ORDER BY \"Total\" DESC, \"ID\" OFFSET " & $offset & " ROWS FETCH FIRST " & $limit & " ROWS ONLY" ;
  "" ; "¶" ; $company ; $from ; $to )
```

Pages should match **row for row** for numbers and timestamps. Rows with equal values may come
in a different order (SQL breaks ties by `ID` here, the list by creation order) — compare those
as sets. For text columns compare by the real text; differences can only appear among names that
are identical in their first 8 letters/digits. Check offset 0, the middle, and the last page, in
both directions.

## What good looks like

Measured on 60,000 records in one month, FileMaker Pro peer-to-peer on a laptop:

| Request | Time |
|---|---|
| First page of a busy day (~2,000 records) | ~0.2 s |
| Any page of the month, by time | 0.4–0.7 s |
| Base count alone | ~0.2 s |
| Bisection steps per page | ~10–20 finds |

Reference points: `ExecuteSQL COUNT(*)` took 285 ms and `ORDER BY … OFFSET` 400 ms at only 10k
records, and both grow with the match; the indexed count took 12 ms.

Record these per list (first page, middle page, each sort) when you build it, so later changes
can be compared.

## Sample data

Lists only show their problems at size. Load a realistic volume into a **copy** of the file
(never the live one): e.g. 1,000 records a day for 60 days, spread over the day, with real-looking
names (some empty, some sharing their first 8 letters), a few statuses in realistic proportions,
and totals including zero and negatives. Generate them with a script that creates records in a
loop with a hard count limit, inside a transaction or in batches of a few thousand.

## On the page

- Scroll slowly through the first pages: rows fill in place, no jumps.
- Fling to the middle and stop: only the pages around where it stopped are requested
  (watch the stats line or the network/bridge log).
- Change filter or sort mid-scroll: the list returns to the top with the new total, no stale rows.
- Resize the window or zoom: page size changes after the resize settles; the list keeps working.
- Watch memory over a long scroll: loaded pages should stay a small number.
