# Web viewer side

The page shows the list; FileMaker does the finding. The bundled `assets/virtual-list.tsx` is a
working React implementation (TanStack Query v5 + TanStack Virtual v3). This file explains each
piece so it can be adapted or rewritten for another framework.

## 1. Calling FileMaker

The page needs one async call: `call(action, payload) → Promise<data>`.

- **App already has a bridge** (Claris ADK `fmFetch`, a request handler with request IDs, a
  plug-in): use it; `virtual-list.tsx` takes a `fetchPage` function so it never cares how.
- **No bridge yet:** use `assets/fm-bridge.ts`. The page calls
  `FileMaker.PerformScriptWithOption ( script, parameter, "0" )` with a `requestID`; the
  FileMaker script answers by calling the page back:

  ```
  # last steps of the script the page calls
  Set Variable [ $result ; JSONSetElement ( $result ; "requestID" ; JSONGetElement ( Get ( ScriptParameter ) ; "requestID" ) ; JSONString ) ]
  Perform JavaScript in Web Viewer [ Object Name: "web" ; Function Name: "fmReply" ; Parameters: $result ]
  ```

  Name the web viewer object (`web` here) on the layout. `FileMaker.PerformScript*` and
  `Perform JavaScript in Web Viewer` need FileMaker 19 or later. The `FileMaker` object appears
  a moment after the page loads; the bridge waits for it.
- Scripts the page calls must **not navigate the web viewer's window** (no Go to Layout on that
  window, no record navigation there): that reloads the web viewer and loses the page's state.
  The list scripts work in their own off-screen window, so they are safe.

## 2. Page size that follows the screen

`pageSizeFor ( viewportHeight )`: rows visible ≈ `(height − chrome) / rowHeight`; page ≈ 1.25
screens, rounded up to a multiple of 5, between 10 and 50. An iPad landscape gets ~15, a laptop
~25, a tall monitor up to 50. Recompute 300 ms after the window stops resizing or zooming.
Larger pages mean fewer requests but a longer wait for each; 1.25 screens means one request
usually fills the screen with a little spare.

## 3. Pages, cache keys and the total

- **Page 0 is always fetched**: it carries `total` (the scroll height) and the first-page
  extras (chip counts). Keep the previous result on screen while a new filter loads
  (`placeholderData: previous`), so the list doesn't flash empty.
- Other pages are separate queries, keyed by **every filter value + sort + direction + page
  size + page number**. A different filter is a different key, so stale pages from another
  filter are never shown.
- `rowAt ( index )` answers from whichever page has arrived: page = `floor(index / size)`,
  row = `index − page × size`.
- Freshness ~30 s (`staleTime`); pages nobody looks at leave memory after ~60 s (`gcTime`), so
  a long scroll doesn't pile up.
- Changes: when the app knows records changed (a save on this device, a push from FileMaker),
  invalidate the list's queries; don't poll.

## 4. The virtual list

- `count = total`, a **fixed row height** (measure it with its gap; 54 px in the original),
  overscan ~6 rows, rows positioned with `transform: translateY(start)`.
- **Settle rule:** when the visible range (first and last index) hasn't changed for ~70 ms,
  request the pages it covers plus the next one. A fast fling through thousands of rows asks for
  nothing until it stops, and stopping is when people need rows.
- A row whose page hasn't arrived renders a **placeholder in the row's exact shape** (grey bars
  where the text will be), so the list never jumps when data lands.
- Row keys: the record ID when the row is loaded, `row-<index>` otherwise.
- React Compiler: TanStack Virtual returns new functions every render; mark the list component
  `"use no memo"` if the project uses the compiler.

## 5. Things to show

- A waiting state over 300 ms (skeleton rows on first load; the placeholders after that).
- Errors in plain words from FileMaker's `message`; offer "Try again".
- For developers only: total, rows drawn, pages loaded, last page time (`ms` from FileMaker).
  It is the quickest way to see the list stays small.

## 6. Other frameworks or plain JavaScript

The same five rules apply anywhere:

1. A scroll container with an inner element `total × rowHeight` tall.
2. On scroll, compute `first = floor(scrollTop / rowHeight)`, `last = first + visibleCount`;
   render only `first − overscan … last + overscan`, absolutely positioned.
3. Debounce the range (~70 ms) before requesting pages; request each page number at most once
   per filter key; keep a `Map<pageNumber, rows>`.
4. Drop pages far from the visible range when the map grows (e.g. keep ±10 pages).
5. Reset the map when the filter, sort or page size changes.

Vue (`@tanstack/vue-virtual`), Svelte (`@tanstack/svelte-virtual`) and Solid have the same
TanStack Virtual API; TanStack Query has the matching adapters.
