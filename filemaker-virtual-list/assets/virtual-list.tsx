// A paged, virtualised list over a FileMaker table, for a web viewer.
//
// - FileMaker returns one page at a time (offset/limit, sorted server-side) plus the total.
// - The scroll area is sized for the whole total, but only the rows on screen (plus a few)
//   exist in the DOM (TanStack Virtual).
// - Page size follows the screen: ~1.25 screens of rows, steps of 5, 10 to 50.
// - Pages are requested only once scrolling pauses, plus the next page; a row whose page
//   hasn't arrived shows a placeholder in its own shape.
//
// Requires: react 18+, @tanstack/react-query 5, @tanstack/react-virtual 3.
// Usage at the bottom of this file.
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";

/** One row's height in px, including the gap under it. Keep rows a fixed height. */
export const ROW_PX = 54;
/** Request pages once the visible range has stayed put this long (a fling asks for nothing). */
const SETTLE_MS = 70;
const OVERSCAN = 6;
const STALE_MS = 30_000;
/** A page scrolled away from leaves memory after this long. */
const DROP_AFTER_MS = 60_000;
/** Wait this long after a resize or zoom before changing the page size. */
const RESIZE_SETTLE_MS = 300;
/** Height taken by everything above and below the list (app bar, filters). Adjust. */
const CHROME_PX = 230;

/** What FileMaker's `List Records` returns for one page. */
export interface ListPage<Row> {
  total: number;
  offset: number;
  limit: number;
  rows: Row[];
  /** First page only: e.g. count per status for filter chips. */
  counts?: Record<string, number>;
  /** How long FileMaker took, for the developer stats line. */
  ms?: number;
}

/** Everything that changes which records are listed, or their order. */
export type ListFilter = Record<string, string | number | boolean>;

export type FetchPage<Row> = (
  filter: ListFilter,
  offset: number,
  limit: number
) => Promise<ListPage<Row>>;

/** Rows per request for this screen: ~1.25 screens, steps of 5, 10 to 50. */
export const pageSizeFor = (viewportHeight: number) => {
  const visible = Math.ceil(
    Math.max(viewportHeight - CHROME_PX, ROW_PX) / ROW_PX
  );
  const size = Math.ceil((visible * 1.25) / 5) * 5;
  return Math.min(50, Math.max(10, size));
};

/** Rows per request that follow the window, recalculated once a resize or zoom settles. */
export const useAutoPageSize = () => {
  const [size, setSize] = useState(() => pageSizeFor(window.innerHeight));
  useEffect(() => {
    let timer = 0;
    const onResize = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        setSize(pageSizeFor(window.innerHeight));
      }, RESIZE_SETTLE_MS);
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("resize", onResize);
    };
  }, []);
  return size;
};

/** One cache entry per list + filter + page size + page number. */
const pageKey = (
  listName: string,
  filter: ListFilter,
  size: number,
  page: number
) => [listName, filter, size, page] as const;

/**
 * Page 0 (it carries the total and the first-page extras) and any other page the list asks
 * for. `rowAt` answers from whatever has arrived.
 */
export const usePagedList = <Row,>(
  listName: string,
  filter: ListFilter,
  size: number,
  fetchPage: FetchPage<Row>
) => {
  const queryClient = useQueryClient();
  const [wanted, setWanted] = useState<number[]>([]);

  // A new filter or page size starts from the top: forget the pages asked for before.
  const filterKey = JSON.stringify([filter, size]);
  useEffect(() => {
    setWanted([]);
  }, [filterKey]);

  const first = useQuery({
    // Keep showing the previous list while a new filter's first page loads.
    placeholderData: (previous) => previous,
    queryFn: () => fetchPage(filter, 0, size),
    queryKey: pageKey(listName, filter, size, 0),
    staleTime: STALE_MS,
  });
  const pages = useQueries({
    queries: wanted
      .filter((page) => page > 0)
      .map((page) => ({
        gcTime: DROP_AFTER_MS,
        queryFn: () => fetchPage(filter, page * size, size),
        queryKey: pageKey(listName, filter, size, page),
        staleTime: STALE_MS,
      })),
  });

  const rowAt = (index: number): Row | undefined => {
    const page = Math.floor(index / size);
    const data =
      page === 0
        ? first.data
        : queryClient.getQueryData<ListPage<Row>>(
            pageKey(listName, filter, size, page)
          );
    return data?.rows[index - page * size];
  };
  const lastMs =
    pages.findLast((p) => p.data)?.data?.ms ?? first.data?.ms ?? 0;
  return { first, lastMs, rowAt, setWanted, size };
};

export type PagedList<Row> = ReturnType<typeof usePagedList<Row>>;

/** The pages a range of rows needs, with the next one fetched ahead. */
const pagesFor = (start: number, end: number, size: number, total: number) => {
  const last = Math.max(0, Math.ceil(total / size) - 1);
  const from = Math.floor(Math.max(0, start) / size);
  const to = Math.min(last, Math.floor((end + size / 2) / size));
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
};

export const VirtualList = <Row extends { id: string }>({
  paged,
  renderRow,
  renderLoading,
  className,
}: {
  paged: PagedList<Row>;
  renderRow: (row: Row, index: number) => ReactNode;
  /** A placeholder in the row's own shape, shown until its page arrives. */
  renderLoading: (index: number) => ReactNode;
  className?: string;
}) => {
  // TanStack Virtual returns new functions on every render; opt out of React Compiler.
  "use no memo";
  const scrollRef = useRef<HTMLDivElement>(null);
  const total = paged.first.data?.total ?? 0;
  const virtualizer = useVirtualizer({
    count: total,
    estimateSize: () => ROW_PX,
    getItemKey: (index) => paged.rowAt(index)?.id ?? `row-${index}`,
    getScrollElement: () => scrollRef.current,
    overscan: OVERSCAN,
  });
  const items = virtualizer.getVirtualItems();
  const start = items[0]?.index ?? 0;
  const end = items.at(-1)?.index ?? 0;
  const { setWanted, size } = paged;

  // Ask for the pages on screen once the range has stayed put for a moment.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setWanted(pagesFor(start, end, size, total));
    }, SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [start, end, size, total, setWanted]);

  return (
    <div
      className={className}
      ref={scrollRef}
      style={{ contain: "strict", height: "100%", overflowY: "auto" }}
    >
      <ul
        style={{
          height: `${virtualizer.getTotalSize()}px`,
          listStyle: "none",
          margin: 0,
          padding: 0,
          position: "relative",
        }}
      >
        {items.map((item) => {
          const row = paged.rowAt(item.index);
          return (
            <li
              data-index={item.index}
              key={item.key}
              style={{
                height: `${ROW_PX}px`,
                left: 0,
                position: "absolute",
                right: 0,
                top: 0,
                transform: `translateY(${item.start}px)`,
              }}
            >
              {row ? renderRow(row, item.index) : renderLoading(item.index)}
            </li>
          );
        })}
      </ul>
    </div>
  );
};

/* ------------------------------------------------------------------ usage

import { fmCall } from "./fm-bridge"; // or the app's own bridge

interface InvoiceRow { id: string; created: string; customerName: string; status: string; total: number }

const fetchInvoices: FetchPage<InvoiceRow> = (filter, offset, limit) =>
  fmCall<ListPage<InvoiceRow>>("List Records ( filterJSON )", { ...filter, offset, limit });

export const InvoiceList = ({ filter }: { filter: ListFilter }) => {
  const size = useAutoPageSize();
  const paged = usePagedList("invoices", filter, size, fetchInvoices);
  if (paged.first.isError) return <p>{String(paged.first.error)}</p>;
  return (
    <div style={{ height: "70vh" }}>
      <p>{paged.first.data?.total.toLocaleString() ?? "…"} invoices</p>
      <VirtualList
        paged={paged}
        renderLoading={() => <div className="row row--placeholder" />}
        renderRow={(row) => (
          <div className="row">
            <span>{row.customerName || "—"}</span>
            <span>{row.status}</span>
            <span>{row.total.toFixed(2)}</span>
          </div>
        )}
      />
    </div>
  );
};

// Filter, sort and direction all live in `filter`, e.g.
// { status: "all", text: "", dateFrom: "2026-01-01", dateTo: "2026-01-31", sort: "created", asc: 0 }
// Changing any of them starts a new list from the top.
------------------------------------------------------------------------ */
