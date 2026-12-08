# Sort columns: methods, keys, bounds and pitfalls

Each sortable column needs one of two methods. Pick by what the column holds.

## Bisection columns

Bisection needs a **whole-number value per record that orders the same way as the column**, an
index on it, and a lowest and highest possible value (the bounds).

### Timestamps

- Value: `GetAsNumber ( Table::CreatedTimestamp )` — seconds since 1/1/0001.
- Criterion written back as `GetAsText ( GetAsTimestamp ( seconds ) )`, so FileMaker reads it in
  the file's own date format.
- Bounds: the filter's date range, from the first day at 00:00:00 to the last day at 23:59:59.

**Pitfall — the filter date and the sort timestamp are different fields.** If records are
filtered by a business date (a sale at 00:30 still belongs to yesterday because the store's day
ends at 04:00) but sorted by their creation timestamp, records created after midnight fall
outside "last day 23:59:59". The total counts them, bisection can't find them, and the page
position goes negative. Make the time bounds cover every timestamp the date filter can match
— e.g. end at the **day after** the last date, 23:59:59 — and let the base find (on the date
field) keep the match exact.

### Numbers and money

- Value: the number times a scale that makes it whole (`scale: 100` for money → cents).
- Criterion: `low / scale … high / scale`.
- Bounds: first and last value of a **field value list** on that number field
  (`ValueListItems ( Get ( FileName ) ; "Invoice_Total_All" )`, values 1 and last). A
  value list on an indexed number field reads the index and is in numeric order, without
  opening records. Do not use `Evaluate ( "Min ( …list… )" )` — it fails on thousands of values.
- Negative values (refunds, credits) are fine: bisection works on any whole-number range.
- If the value list is very large, fixed generous bounds (`-100000000 … 100000000` cents) also
  work; each empty half costs one cheap count, about 2–3 extra finds.

### Free text: the base-37 sort key

Text range finds match word by word: `a...m` on email addresses matched every address
containing the word "example". So text columns sort through a stored number that orders like
the text:

```
Let ( [
  t = Lower ( Left ( Trim ( Invoice::CustomerName ) ; 8 ) ) ;
  c = "0123456789abcdefghijklmnopqrstuvwxyz"
] ;
  If ( IsEmpty ( t ) ; "" ;
    While ( [ i = 0 ; k = 0 ] ; i < 8 ; [ i = i + 1 ; k = k * 37 + Position ( c ; Middle ( t ; i ; 1 ) ; 1 ; 1 ) ] ; k )
  )
)
```

- Field: `CustomerNameSortKey_calc`, calculation, **number**, **stored**, indexed.
- Each of the first 8 characters becomes a base-37 digit: 0 for a character that isn't a letter
  or digit (spaces, punctuation, accented letters) or past the end of the text, 1–10 for `0–9`,
  11–36 for `a–z`. Shorter texts pad with 0, so "ann" sorts before "anna" as in a dictionary.
- The largest key is 37⁸ − 1 ≈ 3.5 × 10¹², well inside FileMaker's exact number range.
- Bounds: first and last value of a field value list on the key field. Starting from the real
  bounds matters here: from `0 … 3.5×10¹²` bisection would spend ~40 steps crossing empty space.
- Records with the same key (same first 8 characters) land in the same window, and the window
  is sorted by the **real text field**, so the visible order is right; only a page boundary
  can differ from FileMaker's own sort for names identical in their first 8 letters/digits.
- Want accented letters to sort with their base letter? Wrap `t` in a function that folds
  accents first (a custom function, or `Substitute` for the solution's languages).

### Empty values

Records with an empty sort value can't be found by a range. Count them with the criterion `=`
(empty), treat them as one group — first when ascending, last when descending (FileMaker's
own order) — and read them in creation order. Timestamps and totals that are never empty skip
this.

## Value-group columns

For a column with a handful of fixed values (status, type, priority):

- Order: the values of a field value list on the column (or a custom list in the business's
  own order — "Open, Paid, Refunded" — rather than alphabetical).
- Each group is counted with an exact find (`=="Paid"`), and the page is read from the groups
  it overlaps. Guard the group loop (≤ 20 values) and the deadline.
- Inside a group, rows come in creation order (read backwards for newest first). That is
  usually what people expect from "sort by status".

If a column has many distinct values (hundreds of categories), give it a sort key instead.

## Checklist per new column

- [ ] Field (or key field) stored and **indexed** ("All" indexing for text, number for keys).
- [ ] Value list for bounds (bisection) or order (groups).
- [ ] Row in the `Read Page` sort map, and a `Sort Records` pair (asc/desc) in `Sort Window`.
- [ ] The page's column header sends the new `sort` name; the cache key includes it.
- [ ] Compared once with SQL `ORDER BY` on a test set (see `testing.md`), both directions,
      first, middle and last page.
