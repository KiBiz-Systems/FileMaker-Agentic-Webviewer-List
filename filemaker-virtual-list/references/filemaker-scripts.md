# FileMaker scripts: templates

Five read-only scripts. The templates use a worked example — an `Invoice` table, occurrence
`Invoice`, layout `dev_Invoice` — with these fields; replace them with the solution's own:

| Field | Type | Used for |
|---|---|---|
| `ID` | text, indexed | row id |
| `ID_Company` | text, indexed | base filter (one tenant / store / company) |
| `InvoiceDate` | date, indexed | base filter (date range) |
| `CreatedTimestamp` | timestamp, indexed | default sort, newest first |
| `Total` | number, indexed | sort by amount |
| `CustomerName` | text, indexed | search, and sort through its key |
| `CustomerNameSortKey_calc` | number, stored, indexed | sort key (see `sort-columns.md`) |
| `Status` | text, indexed | filter chips and value-group sort |

Value lists: `Invoice_Total_All` (field `Total`), `Invoice_CustomerNameSortKey_All`
(field `CustomerNameSortKey_calc`), `Invoice_Status_All` (field `Status`).

Conventions in the templates:
- Every script takes one JSON parameter and exits with
  `{ errorCode, message, data }` — `0` success, negative app outcomes (`-1` bad input, `-4` not
  found, `-9` a guard stopped a loop), positive FileMaker errors. Adapt to the solution's own
  result function if it has one (the templates spell it out with `JSONSetElement`).
- `$now` stands for `Get ( CurrentTimeUTCMilliseconds )`.
- Variable names are chosen so no two differ only by case: FileMaker treats `$m` and `$M` as
  one variable.
- Lines starting `#` are comments; keep them — they say *why* each block exists.

If the agent has a tool that writes FileMaker scripts directly (Claris ADK's `filemaker` CLI,
an MCP server, an XML clipboard tool), translate these templates into that tool's step format.
Otherwise give the user the script text to enter in Script Workspace, one script at a time,
starting with `Count Records` and testing each one before the next.

---

## 1. `Count Records ( countJSON )`

One indexed find. The caller sends the **base requests** (an array of find requests, each an
object of `"Table::Field": "criterion"`), plus optionally one more `field` + `criterion` added to
every request (that is how bisection counts a range). The found set stays for the caller.

Parameter: `{ requests: [ { "Invoice::ID_Company": "==ABC", "Invoice::InvoiceDate": "1/1/2026...1/31/2026" }, … ], field: "Invoice::Total", criterion: "10...20" }`
Returns: `{ count }`. A find with no match is `count: 0`, not an error.

```
# Purpose: count the records matching the base find requests plus one optional criterion; the found set is left for the caller.
# Context: a layout on the list's table occurrence, in the caller's off-screen window.
# Parameters: { requests: [ { "<TO>::<Field>": "<criterion>", … } ], field, criterion }
# Returns: { errorCode, message, data: { count } }
Allow User Abort [ Off ]
Set Error Capture [ On ]
Set Variable [ $param ; Get ( ScriptParameter ) ]
Set Variable [ $requests ; JSONGetElement ( $param ; "requests" ) ]
Set Variable [ $extraField ; JSONGetElement ( $param ; "field" ) ]
Set Variable [ $extraCriterion ; JSONGetElement ( $param ; "criterion" ) ]
Set Variable [ $requestCount ; ValueCount ( JSONListKeys ( $requests ; "" ) ) ]
# Exit: no requests, or more than a list should ever need (each one is a find request)
If [ $requestCount < 1 or $requestCount > 50 ]
  Exit Script [ JSONSetElement ( "{}" ; [ "errorCode" ; -1 ; JSONNumber ] ; [ "message" ; "Bad list request." ; JSONString ] ; [ "data.detail" ; "Count Records: " & $requestCount & " find requests (1 to 50)" ; JSONString ] ; [ "data.where" ; "Count Records" ; JSONString ] ) ]
End If
Enter Find Mode [ Pause: Off ]
# LOOP · find requests. Bounded by $requestCount (checked above, at most 50)
Set Variable [ $requestIndex ; 0 ]
Loop
  Exit Loop If [ $requestIndex >= $requestCount ]
  If [ $requestIndex > 0 ]
    New Record/Request
  End If
  Set Variable [ $request ; JSONGetElement ( $requests ; "[" & $requestIndex & "]" ) ]
  Set Variable [ $fieldNames ; JSONListKeys ( $request ; "" ) ]
  # LOOP · fields of this request. Bounded by its key count (at most 20)
  If [ ValueCount ( $fieldNames ) > 20 ]
    Enter Browse Mode [ Pause: Off ]
    Exit Script [ JSONSetElement ( "{}" ; [ "errorCode" ; -1 ; JSONNumber ] ; [ "message" ; "Bad list request." ; JSONString ] ; [ "data.where" ; "Count Records" ; JSONString ] ) ]
  End If
  Set Variable [ $fieldIndex ; 0 ]
  Loop
    Set Variable [ $fieldIndex ; $fieldIndex + 1 ]
    Exit Loop If [ $fieldIndex > ValueCount ( $fieldNames ) ]
    Set Variable [ $fieldName ; GetValue ( $fieldNames ; $fieldIndex ) ]
    Set Field By Name [ $fieldName ; JSONGetElement ( $request ; $fieldName ) ]
  End Loop
  If [ not IsEmpty ( $extraField ) ]
    Set Field By Name [ $extraField ; $extraCriterion ]
  End If
  Set Variable [ $requestIndex ; $requestIndex + 1 ]
End Loop
Perform Find [ ]
Set Variable [ $findError ; Get ( LastError ) ]
# No match (401) is a count of 0; any other error is passed up
If [ $findError = 401 ]
  Exit Script [ JSONSetElement ( "{}" ; [ "errorCode" ; 0 ; JSONNumber ] ; [ "message" ; "" ; JSONString ] ; [ "data.count" ; 0 ; JSONNumber ] ) ]
Else If [ $findError ]
  Enter Browse Mode [ Pause: Off ]
  Exit Script [ JSONSetElement ( "{}" ; [ "errorCode" ; $findError ; JSONNumber ] ; [ "message" ; "The list could not be read." ; JSONString ] ; [ "data.where" ; "Count Records" ; JSONString ] ) ]
End If
Exit Script [ JSONSetElement ( "{}" ; [ "errorCode" ; 0 ; JSONNumber ] ; [ "message" ; "" ; JSONString ] ; [ "data.count" ; Get ( FoundCount ) ; JSONNumber ] ) ]
```

Notes:
- Criteria are **text** in the solution's own date/number format (the entry script builds them
  with `GetAsText`). For an exact text match use `==value`; for "empty" use `=`; for a range
  `low...high`.
- **Search as separate requests.** To search several fields ("Ann" in name *or* email), the
  entry script copies each base request once per search field (`"Invoice::CustomerName": "Ann"`,
  `"Invoice::CustomerEmail": "Ann"`). Requests are OR'ed; criteria inside one request AND'ed.
  That keeps every criterion on an index. Contains (`*ann*`) is slower; prefer word-start.
- Never put a user's raw text in a criterion without escaping find operators
  (`= == ! < > … // ? @ # * " ~`), or a typed `*` matches everything. A simple rule: allow
  letters, digits, spaces, `@ . - _` and drop the rest.

---

## 2. `Bisect Range ( rangeJSON )`

Narrows a range of whole-number values until it holds a given row position (0-based, counted
from the lowest value) and at most `maxWindow` records. Each step counts only inside the half
that is left, so the finds get cheaper as they go.

Parameter:
```
{ requests, field: "Invoice::Total", kind: "time" | "number" | "key", scale: 100,
  low, high,           // whole numbers: seconds, value × scale, or the sort key
  before,              // records with values below `low`
  inRange,             // records with values in low..high
  position,            // the row wanted, 0-based from the lowest value
  maxWindow: 300, deadline }
```
Returns: `{ low, high, before, inRange, steps }` — the narrowed range that holds `position`.

```
# Purpose: narrow a range of whole-number values until it holds the wanted row position and at most maxWindow records.
# Context: the list's off-screen window; finds there with Count Records and never navigates.
# Parameters: see above
# Returns: { errorCode, message, data: { low, high, before, inRange, steps } }
Allow User Abort [ Off ]
Set Error Capture [ On ]
Set Variable [ $param ; Get ( ScriptParameter ) ]
Set Variable [ $requests ; JSONGetElement ( $param ; "requests" ) ]
Set Variable [ $field ; JSONGetElement ( $param ; "field" ) ]
Set Variable [ $kind ; JSONGetElement ( $param ; "kind" ) ]
Set Variable [ $scale ; Let ( s = GetAsNumber ( JSONGetElement ( $param ; "scale" ) ) ; If ( s > 0 ; s ; 1 ) ) ]
Set Variable [ $low ; GetAsNumber ( JSONGetElement ( $param ; "low" ) ) ]
Set Variable [ $high ; GetAsNumber ( JSONGetElement ( $param ; "high" ) ) ]
Set Variable [ $before ; GetAsNumber ( JSONGetElement ( $param ; "before" ) ) ]
Set Variable [ $inRange ; GetAsNumber ( JSONGetElement ( $param ; "inRange" ) ) ]
Set Variable [ $position ; GetAsNumber ( JSONGetElement ( $param ; "position" ) ) ]
Set Variable [ $maxWindow ; Let ( k = GetAsNumber ( JSONGetElement ( $param ; "maxWindow" ) ) ; If ( k < 1 ; 300 ; k ) ) ]
Set Variable [ $deadline ; Let ( d = GetAsNumber ( JSONGetElement ( $param ; "deadline" ) ) ; If ( d < 1 ; Get ( CurrentTimeUTCMilliseconds ) + 5000 ; d ) ) ]
# Exit: input that can't be bisected (no field, an empty range, or the position outside it)
If [ IsEmpty ( $field ) or IsEmpty ( FilterValues ( $kind ; "time¶number¶key" ) ) or $low > $high or $position < $before or $position >= $before + $inRange ]
  Exit Script [ JSONSetElement ( "{}" ; [ "errorCode" ; -1 ; JSONNumber ] ; [ "message" ; "Bad list request." ; JSONString ] ; [ "data.where" ; "Bisect Range" ; JSONString ] ; [ "data.input" ; $param ; JSONString ] ) ]
End If
# LOOP · bisection. Exit when the range is small enough or a single value.
# Guards: at most 64 steps, the deadline, and the range must shrink every step.
Set Variable [ $steps ; 0 ]
Loop
  Exit Loop If [ $inRange <= $maxWindow or $low >= $high ]
  If [ $steps >= 64 ]
    Exit Script [ JSONSetElement ( "{}" ; [ "errorCode" ; -9 ; JSONNumber ] ; [ "message" ; "The list could not be read." ; JSONString ] ; [ "data.where" ; "Bisect Range" ; JSONString ] ; [ "data.detail" ; "step limit at " & $low & "..." & $high ; JSONString ] ) ]
  End If
  If [ Get ( CurrentTimeUTCMilliseconds ) > $deadline ]
    Exit Script [ JSONSetElement ( "{}" ; [ "errorCode" ; -9 ; JSONNumber ] ; [ "message" ; "The list took too long. Try a narrower filter." ; JSONString ] ; [ "data.where" ; "Bisect Range" ; JSONString ] ) ]
  End If
  Set Variable [ $steps ; $steps + 1 ]
  Set Variable [ $mid ; Floor ( ( $low + $high ) / 2 ) ]
  # Count the lower half low..mid, written as the field's own kind of value
  Set Variable [ $criterion ; Case (
      $kind = "time" ; GetAsText ( GetAsTimestamp ( $low ) ) & "..." & GetAsText ( GetAsTimestamp ( $mid ) ) ;
      $kind = "number" ; GetAsText ( $low / $scale ) & "..." & GetAsText ( $mid / $scale ) ;
      $low & "..." & $mid ) ]
  Perform Script [ "Count Records ( countJSON )" ; Parameter: JSONSetElement ( "{}" ; [ "requests" ; $requests ; JSONArray ] ; [ "field" ; $field ; JSONString ] ; [ "criterion" ; $criterion ; JSONString ] ) ]
  Set Variable [ $sub ; Get ( ScriptResult ) ]
  If [ JSONGetElement ( $sub ; "errorCode" ) ≠ 0 ]
    Exit Script [ JSONSetElement ( $sub ; "data.where" ; "Bisect Range > " & JSONGetElement ( $sub ; "data.where" ) ; JSONString ) ]
  End If
  Set Variable [ $lowerCount ; GetAsNumber ( JSONGetElement ( $sub ; "data.count" ) ) ]
  If [ $lowerCount < 0 or $lowerCount > $inRange ]
    Exit Script [ JSONSetElement ( "{}" ; [ "errorCode" ; -9 ; JSONNumber ] ; [ "message" ; "The list could not be read." ; JSONString ] ; [ "data.where" ; "Bisect Range" ; JSONString ] ; [ "data.detail" ; "count " & $lowerCount & " outside " & $inRange ; JSONString ] ) ]
  End If
  Set Variable [ $was ; $low & "|" & $high ]
  If [ $before + $lowerCount > $position ]
    # The position is in the lower half
    Set Variable [ $high ; $mid ]
    Set Variable [ $inRange ; $lowerCount ]
  Else
    # The position is in the upper half
    Set Variable [ $before ; $before + $lowerCount ]
    Set Variable [ $inRange ; $inRange - $lowerCount ]
    Set Variable [ $low ; $mid + 1 ]
  End If
  If [ $was = $low & "|" & $high ]
    Exit Script [ JSONSetElement ( "{}" ; [ "errorCode" ; -9 ; JSONNumber ] ; [ "message" ; "The list could not be read." ; JSONString ] ; [ "data.where" ; "Bisect Range" ; JSONString ] ; [ "data.detail" ; "range stopped shrinking at " & $was ; JSONString ] ) ]
  End If
End Loop
Exit Script [ JSONSetElement ( "{}" ; [ "errorCode" ; 0 ; JSONNumber ] ; [ "message" ; "" ; JSONString ] ; [ "data.low" ; $low ; JSONNumber ] ; [ "data.high" ; $high ; JSONNumber ] ; [ "data.before" ; $before ; JSONNumber ] ; [ "data.inRange" ; $inRange ; JSONNumber ] ; [ "data.steps" ; $steps ; JSONNumber ] ) ]
```

Why whole numbers: the midpoint must be a value FileMaker can write as a find criterion and
the range must strictly shrink. Seconds, `value × scale` (cents) and the base-37 key all are.
If a single value holds more than `maxWindow` records (`$low = $high`), the loop stops there:
the window is just bigger, and `Read Page` refuses windows over 3,000.

---

## 3. `Read Rows ( rowsJSON )`

Reads up to `take` records of the current found set into row JSON, starting at a record number
and stepping forward (`dir: 1`) or back (`dir: -1`). Walking records with Go to Record is fast;
`GetNthRecord` on a record in the middle of a big found set was much slower.

```
# Purpose: read up to `take` records from the current found set as list rows.
# Context: the list's off-screen window, on the found set the caller left; moves only that window's current record.
# Parameters: { start (1-based record number), dir: 1 | -1, take (1-300), rows (optional array to append to) }
# Returns: { errorCode, message, data: { rows, read } }
Allow User Abort [ Off ]
Set Error Capture [ On ]
Set Variable [ $param ; Get ( ScriptParameter ) ]
Set Variable [ $recordNumber ; GetAsNumber ( JSONGetElement ( $param ; "start" ) ) ]
Set Variable [ $direction ; If ( GetAsNumber ( JSONGetElement ( $param ; "dir" ) ) < 0 ; -1 ; 1 ) ]
Set Variable [ $take ; GetAsNumber ( JSONGetElement ( $param ; "take" ) ) ]
Set Variable [ $rows ; Let ( a = JSONGetElement ( $param ; "rows" ) ; If ( Left ( a ; 1 ) = "[" ; a ; "[]" ) ) ]
Set Variable [ $rowIndex ; ValueCount ( JSONListKeys ( $rows ; "" ) ) ]
# Exit: a page bigger than allowed, or a start outside the found set
If [ $take < 0 or $take > 300 or ( $take > 0 and ( $recordNumber < 1 or $recordNumber > Get ( FoundCount ) ) ) ]
  Exit Script [ JSONSetElement ( "{}" ; [ "errorCode" ; -1 ; JSONNumber ] ; [ "message" ; "Bad list request." ; JSONString ] ; [ "data.where" ; "Read Rows" ; JSONString ] ) ]
End If
# LOOP · rows. Exit after `take` rows or at either end of the found set. Bounded by take (≤ 300).
Set Variable [ $taken ; 0 ]
Loop
  Exit Loop If [ $taken >= $take or $recordNumber < 1 or $recordNumber > Get ( FoundCount ) ]
  Go to Record/Request/Page [ $recordNumber ] [ No dialog ]
  # The row: keep it to the fields the list shows
  Set Variable [ $rows ; JSONSetElement ( $rows ;
      [ "[" & $rowIndex & "].id" ; Invoice::ID ; JSONString ] ;
      [ "[" & $rowIndex & "].created" ; GetAsText ( Invoice::CreatedTimestamp ) ; JSONString ] ;
      [ "[" & $rowIndex & "].customerName" ; Invoice::CustomerName ; JSONString ] ;
      [ "[" & $rowIndex & "].status" ; Invoice::Status ; JSONString ] ;
      [ "[" & $rowIndex & "].total" ; Invoice::Total ; JSONNumber ] ) ]
  Set Variable [ $rowIndex ; $rowIndex + 1 ]
  Set Variable [ $taken ; $taken + 1 ]
  Set Variable [ $recordNumber ; $recordNumber + $direction ]
End Loop
Exit Script [ JSONSetElement ( "{}" ; [ "errorCode" ; 0 ; JSONNumber ] ; [ "message" ; "" ; JSONString ] ; [ "data.rows" ; $rows ; JSONArray ] ; [ "data.read" ; $taken ; JSONNumber ] ) ]
```

Send timestamps and dates in ISO form (`YYYY-MM-DD HH:MM:SS`) rather than `GetAsText` if the
page parses them; `GetAsText` follows the file's locale. Unstored calculations and related
fields in the row cost per row — fine for 50 rows, but keep them out of finds and sorts.

---

## 4. `Read Page ( pageJSON )`

Reads one page in the chosen order without sorting the whole match.

Parameter: `{ requests, sort, asc: 1|0, offset, pageSize, total, deadline }`
Returns: `{ rows, trace: { finds, ms, mode } }`

The sort map is the one place a column is defined. For the example:

| `sort` | mode | field | kind | bounds |
|---|---|---|---|---|
| `created` | bisect | `Invoice::CreatedTimestamp` | time | the filter's first and last timestamps (seconds) |
| `total` | bisect | `Invoice::Total` | number, scale 100 | first / last value of `Invoice_Total_All` × 100 |
| `customerName` | bisect | `Invoice::CustomerNameSortKey_calc` | key | first / last value of `Invoice_CustomerNameSortKey_All` |
| `status` | groups | `Invoice::Status` | — | values of `Invoice_Status_All` in order |

### Bisect mode, the arithmetic

Let `total` = records in the base match, `emptyCount` = records whose sort value is empty
(only possible for key columns; count them with criterion `=`), `valued = total - emptyCount`.
Empty values form their own group: first when ascending, last when descending.

Positions are counted on the valued records **in ascending order** (0-based):

- Ascending: the empties take page positions `0 … emptyCount-1`.
  Valued rows wanted: `firstAsc = Max ( offset ; emptyCount ) - emptyCount`,
  `endAsc = offset + pageSize - emptyCount` (exclusive).
- Descending: the valued rows come first, highest value first. Desc position `p` is asc position
  `valued - 1 - p`, so `firstAsc = valued - Min ( offset + pageSize ; valued )`,
  `endAsc = valued - offset`.

Then:
1. Bisect from the full bounds for position `firstAsc` → `low₁ … high₁`, with `before₁` records
   below `low₁`.
2. If `before₁ + inRange₁ < endAsc` (the page runs past that range), bisect again for
   `endAsc - 1`, starting from `high₁ + 1 … upperBound` with `before = before₁ + inRange₁`.
   The window is `low₁ … high` (the second result's high, or `high₁`).
3. Count the window with criterion `low₁…high` → `windowCount` records. Refuse more than 3,000.
4. Sort the found set (the window) by the real field (or real text for keys) in the requested
   direction — `Sort Window ( sortJSON )`, a small script with one `Sort Records [ Restore ;
   No dialog ]` per column and direction, because Sort Records cannot take a field by name.
5. Read the rows:
   - ascending: start at record `firstAsc - before₁ + 1`, read `endAsc - firstAsc` forward;
   - descending: start at record `offset - ( valued - before₁ - windowCount ) + 1` (the window
     sorted high to low), read `endAsc - firstAsc` forward.
6. Add empties where the page covers them: ascending before the valued rows, descending after
   (find with `=`, read in creation order or by a tiebreak sort).

### Groups mode

For a column with a few fixed values (status, type), walk the groups in value-list order
(reversed for descending, with the empty group first ascending / last descending):

```
# LOOP · groups. Exit once the page is full or the groups run out; bounded by the group count (≤ 20) and the deadline
Set Variable [ $groupStart ; 0 ]          # list position of the group's first row
Loop
  …next $groupValue; Exit Loop If [ no more groups or rows read = pageSize ]
  Count Records with field = the column, criterion If ( $groupValue = "|empty|" ; "=" ; "==\"" & $groupValue & "\"" )
  If [ $groupCount > 0 and $groupStart + $groupCount > offset + rowsRead ]
    # The page starts or continues inside this group: read from position offset + rowsRead - $groupStart
    Read Rows from that record, newest first (dir -1 from the end of the creation-ordered found set),
      take Min ( pageSize - rowsRead ; $groupCount - that position )
  End If
  Set Variable [ $groupStart ; $groupStart + $groupCount ]
End Loop
```

An unsorted found set is in creation order, so reading backwards from the end gives "newest
first" inside a group without sorting it. If the group needs another order, sort just that
group (only if it is small) or add a second key.

### Read Page skeleton

```
# Purpose: read one page of the list in the chosen order without sorting the whole match.
# Context: the list's off-screen window; only finds, sorts and reads there.
# Parameters: { requests, sort, asc, offset, pageSize, total, deadline }
# Returns: { errorCode, message, data: { rows, trace: { finds, ms, mode } } }
Allow User Abort [ Off ]
Set Error Capture [ On ]
Set Variable [ $startedMs ; Get ( CurrentTimeUTCMilliseconds ) ]
… read the parameter; $pageSize = Max ( 0 ; Min ( limit ; total - offset ) )
# Exit: a sort that isn't on the fixed list (never take a field name from the page)
If [ IsEmpty ( FilterValues ( $sort ; "created¶total¶customerName¶status" ) ) ] … Exit Script [ -1 ]
If [ $pageSize < 1 ] … Exit Script [ 0 with rows [] ]
If [ $sort = "status" ]
  … groups mode
Else
  … bisect mode: kind, field, bounds from the sort map
  # Exit: bounds that don't make a range
  … emptyCount (key columns only), firstAsc / endAsc, Bisect Range (1 or 2 calls), window count (≤ 3000)
  Perform Script [ "Sort Window ( sortJSON )" ; Parameter: { sort, asc } ]
  Perform Script [ "Read Rows ( rowsJSON )" ; Parameter: { start, dir: 1, take, rows } ]
  … empties
End If
Exit Script [ { rows, trace: { finds, ms: Get ( CurrentTimeUTCMilliseconds ) - $startedMs, mode } } ]
```

After every `Perform Script`, check the subscript's `errorCode` and pass it up with
`data.where` prefixed (`"Read Page > Bisect Range"`), so a failure says where it happened.

---

## 5. `List Records ( filterJSON )` — the entry point

The only script the page calls (directly, or through the solution's request handler).

Parameter (from the page): `{ status, text, dateFrom, dateTo, sort, asc, offset, limit }`
Returns: `{ total, offset, limit, rows, counts (first page only), ms, trace }`

```
# Purpose: one page of the Invoices list: the total that matches the filter, the page's rows in the chosen order, and (on the first page) the count per status.
# Context: any; works in its own off-screen window on dev_Invoice and closes it on every exit.
# Parameters: { status, text, dateFrom, dateTo (YYYY-MM-DD), sort, asc, offset, limit (1-300) }
# Returns: { errorCode, message, data: { total, offset, limit, rows, counts, ms, trace } }
Allow User Abort [ Off ]
Set Error Capture [ On ]
Set Variable [ $startedMs ; Get ( CurrentTimeUTCMilliseconds ) ]
Set Variable [ $deadline ; $startedMs + 8000 ]
… read and validate every input against fixed lists and limits:
    status in the value list (or "all"); dates valid and at most ~92 days apart;
    offset ≥ 0; limit 1–300; sort in the sort map; text cleaned of find operators.
# Exit: bad input
# The base find requests: the filter every page shares (tenant, dates, status), one request per search field
Set Variable [ $requests ; … build the JSON array … ]
Freeze Window
New Window [ Style: Document ; Name: "List" ; Using layout: "dev_Invoice" ; Top: -10000 ; Left: -10000 ; Width: 400 ; Height: 400 ]
# The total: one indexed count
Perform Script [ "Count Records ( countJSON )" ; Parameter: JSONSetElement ( "{}" ; "requests" ; $requests ; JSONArray ) ]
… on error: Close Window [ Current Window ] then Exit Script with the error and data.where
Set Variable [ $total ; … data.count ]
# Chip counts: first page only (offset 0); one indexed count per status value
If [ $offset = 0 ]
  # LOOP · statuses. Bounded by the value list (≤ 20 values) and the deadline
  …
End If
If [ $offset < $total ]
  Perform Script [ "Read Page ( pageJSON )" ; Parameter: { requests, sort, asc, offset, pageSize: limit, total, deadline } ]
  … on error: Close Window, Exit Script with the error
End If
Close Window [ Current Window ]
Exit Script [ { total, offset, limit, rows, counts, ms: now - $startedMs, trace } ]
```

Notes:
- **Off-screen window**: negative top/left (or a "Hidden" window style where available) keeps
  the user's window, found set and record untouched; close it on every exit path.
- **Deadline**: 8 s from the start, passed to every subscript. A page that cannot be read in
  time returns a plain message ("Try a narrower filter") instead of hanging.
- **Permissions**: the script runs with the user's privileges; if record-level access limits
  what they may see, counts and pages respect it automatically (finds only see allowed records).
- **FileMaker Server**: `Perform Script on Server [ Wait for completion ]` with the same
  parameter, returning the same result, moves the finds next to the data. The off-screen
  window then is the server session's own; skip `Freeze Window`. Test both paths.
- **A request handler**: if the page talks to one handler script (`Handle Web Request ( action ;
  payload )`), add `listRecords` to its fixed action list instead of letting the page name the
  script.
