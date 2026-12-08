---
name: filemaker-virtual-list
description: Build a fast scrolling list of thousands to 100,000+ FileMaker records in a web viewer — paged, virtualised and sorted server-side with indexed finds instead of sorting or downloading the whole found set. Use this skill whenever someone wants to show a big FileMaker table (orders, invoices, customers, audit log, stock moves, contacts, transactions) in a web viewer, React/JS front end or WebDirect-style screen, complains that a FileMaker list, portal or web viewer list is slow, freezes, or takes seconds to load or sort, asks for infinite scroll, virtual scrolling, lazy loading, pagination or "load more" over FileMaker data, or wants sortable columns on a large table without ExecuteSQL ORDER BY / OFFSET. Also use it when turning an existing native FileMaker list into a web viewer list that has to scale.
---

# FileMaker virtual list

A recipe for a list that stays smooth at any size: the page only draws what is on screen,
FileMaker only returns one small page at a time, and FileMaker finds that page with
**indexed counting finds** instead of sorting the whole match. It was built for a point-of-sale
Orders list and measured on 60,000 orders: any page of a busy day in about 0.2 s, anywhere in a
month in 0.4–0.7 s on FileMaker Pro peer-to-peer, with every sort checked row-for-row against
SQL `ORDER BY … OFFSET`.

## The idea in three lines

1. **Draw only what is on screen.** The scroll area is as tall as the whole list
   (`total × row height`) so the scroll bar is honest, but only the visible rows plus a few
   spare exist in the DOM.
2. **Fetch small pages.** FileMaker returns one page (10–50 rows) plus the total, never the list.
3. **Find, don't sort.** FileMaker locates a page by bisecting on the sort value with indexed
   finds that only *count*, then sorts a small window (a page plus its ties) and reads the rows.

Why not the obvious alternatives: sorting a 60k found set or sending it to the page costs time in
proportion to the whole match, every time; `ExecuteSQL` `COUNT(*)` and `ORDER BY … OFFSET` also
scan every matching record (and on a hosted file pull them over the network), while an indexed
find counts from the index (about 12 ms at 10k records). Bisection needs about log₂(range) finds,
each on a shrinking range, so the cost barely grows with the table.

## Before you build: decide these with the user

Ask, or infer from the solution, and write the answers down in the code comments:

- **The table and its base filter** — which records the list can ever show (e.g. one store, a
  date range, a status set). Every filter field must be **indexed**.
- **Search** — which fields a typed search looks at, and how (word-start, contains, exact).
- **Sortable columns** — for each one, which method applies (table below).
- **Row shape** — the handful of fields each row shows. Keep it small; rows are built per page.
- **Front end** — React (the bundled TypeScript works as is), another framework, or plain JS.
  And how the page calls FileMaker today (a bridge already in the app, ADK `fmFetch`, or none:
  use `assets/fm-bridge.ts`).
- **Hosting** — FileMaker Pro, Server or Cloud. On Server the entry script can run with
  Perform Script on Server; the rest is identical.

### Sort methods

| Column type | Method | Value counted |
|---|---|---|
| Timestamp (default "newest first") | Bisection | seconds (`GetAsNumber ( timestamp )`) |
| Number / money | Bisection | the number, or cents for money |
| Free text (name, email, code) | Bisection on a **sort key** | stored, indexed base-37 number of the first 8 letters/digits |
| A few fixed values (status, type) | **Value groups** | exact find per value, in value-list order |

Text needs a sort key because FileMaker text range finds match word by word (`a...m` on emails
matched every address containing "example"). Read `references/sort-columns.md` before adding a
sort column — it has the key formula, the bounds, empty values and the date-range pitfall.

## The build, step by step

Work in this order and test each layer before the next; the FileMaker side can be tested on its
own by running the entry script with a JSON parameter.

1. **Schema** (`references/sort-columns.md`)
   - Index every filter and search field.
   - Add a stored, indexed `…SortKey_calc` number field for each text sort column.
   - Add a numeric field value list per bisected column (its first and last values are the
     column's bounds) and a value list per value-group column.
   - Add a blank `dev_<Table>` layout on the table's occurrence for the scripts to work on.
2. **FileMaker scripts** (`references/filemaker-scripts.md` — full step-by-step templates):
   - `List Records ( filterJSON )` — entry point: validates, sets a deadline, opens an
     off-screen window, counts the base match, reads the page, closes the window, returns
     `{ total, rows, counts, ms, trace }`.
   - `Count Records ( countJSON )` — one indexed find from a list of find requests plus one
     extra criterion; returns the count and leaves the found set.
   - `Bisect Range ( rangeJSON )` — narrows a numeric range until it holds a row position and
     at most ~300 records.
   - `Read Page ( pageJSON )` — chooses the method per sort, finds the window, sorts only it,
     and reads the page.
   - `Read Rows ( rowsJSON )` — walks up to 300 records forward or back into row JSON.
   - Name them after the table (`List Invoices`, `Count Invoices`…) if the solution prefers.
3. **Web viewer** (`references/web-viewer.md`, code in `assets/virtual-list.tsx`):
   - `useAutoPageSize` — rows per request ≈ 1.25 screens, steps of 5, between 10 and 50.
   - `usePagedList` — page 0 always (it carries the total); other pages fetched by number,
     cached per filter + sort + page size, dropped 60 s after nobody looks at them.
   - `VirtualList` — TanStack Virtual with a fixed row height and a **settle rule**: request
     pages only after the visible range has stayed put for ~70 ms, plus the next page.
   - Placeholder rows in the row's own shape while a page is on its way.
4. **Test and measure** (`references/testing.md`): smallest data first, then a busy day, then a
   month; compare each sort with SQL ordering once; record first-page and mid-list timings.

## Rules that came from building it (read before writing any loop)

- **FileMaker variable names are case-insensitive.** `$m` and `$M` are the same variable. A
  clash like that once made a single page read build 60,000 rows and lock FileMaker Pro. Give
  every variable a distinct, descriptive name (`$pageSize`, `$nonEmptyCount`).
- **Guard every loop**: its own commented section, an exit condition at the top, a hard step
  limit, the deadline passed down from the entry script, and — where values narrow — a check
  that the range actually shrank this step. A runaway loop in a hosted file blocks every user.
- **Close the off-screen window on every exit path**, including errors from subscripts. Pass a
  subscript's error up with `data.where` so you can see which layer failed.
- **Never touch the user's window.** All finds and sorts happen in the script's own off-screen
  window, so the user's found set, sort and current record are untouched.
- **Test smallest first**, one call at a time; a big first test that hangs costs a restart.
- **New layouts, relationships and value lists** may only be seen by FileMaker Pro clients after
  the file is reopened.
- Return `ms` and a `trace` (`finds`, `mode`) with every page so slowness is visible.

## What the finished list never does

The page never holds the whole list, never sorts rows itself, and never requests pages it
scrolled past during a fling. FileMaker never sorts or reads more than one window (≤ 3,000
records, normally a page plus ties) per request.

## Limits to tell the user about

- Text sorts order by the first 8 letters/digits; values that differ only later (or only by
  accents/punctuation) are ordered by the real text inside the window, so a page boundary can
  differ slightly from FileMaker's own sort.
- Each page repeats the base count (about 0.2 s on 60k records). Caching the found set between
  pages would save it if it matters.
- Totals over the whole match (sums) are a different problem — use stored summary records or a
  summary field on a found set, not this engine.
- Edits made by other users appear when a page is refetched (pages stay fresh ~30 s, or when
  the app is told a record changed).

## Reference files

| File | Read it when |
|---|---|
| `references/filemaker-scripts.md` | writing the five FileMaker scripts (templates, parameters, results, guards) |
| `references/sort-columns.md` | adding a sort column, sort keys, bounds, empties, date ranges |
| `references/web-viewer.md` | building the page side, wiring the bridge, other frameworks |
| `references/testing.md` | testing, measuring, comparing with SQL, sample data |
| `assets/virtual-list.tsx` | React + TanStack Query + TanStack Virtual implementation to copy |
| `assets/fm-bridge.ts` | the page has no FileMaker bridge yet (async call with a reply callback) |
