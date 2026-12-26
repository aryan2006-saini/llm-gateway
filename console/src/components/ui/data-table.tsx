import { type KeyboardEvent, type ReactNode, memo, useCallback, useEffect, useRef, useState } from 'react'
import { cn } from '@/lib/cn'

export interface Column<Row> {
  id: string
  header: string
  cell: (row: Row) => ReactNode
  /** Use `end` for numbers. */
  align?: 'start' | 'end'
  /** Hides the column when the window is narrower than this. Ignored with `narrow`, which shows them all. */
  from?: 'sm' | 'md' | 'lg'
  /**
   * Place in the list form of the table (see `narrow`). `title` and `aside` share the first line and
   * have no label. `wide` takes a whole line. Others are a label and a value, side by side in columns.
   */
  slot?: 'title' | 'aside' | 'wide'
  /** For widths, such as "w-32", or "whitespace-normal" for a cell that may wrap. */
  className?: string
}

interface DataTableProps<Row> {
  /** Names the table for screen readers. */
  label: string
  /** Define columns outside the component or memoise them: unchanged rows then skip rendering. */
  columns: readonly Column<Row>[]
  rows: readonly Row[]
  rowKey: (row: Row) => string
  /** Makes rows selectable by click and keyboard. */
  onSelect?: (row: Row) => void
  selectedKey?: string | null
  /** Shown instead of rows when there are none. */
  empty?: ReactNode
  /**
   * Turns rows into list items with every column when the table itself has less room than this:
   * sm 36rem, md 48rem, lg 60rem, xl 72rem. Cells can adapt with the `table-list:` variant.
   */
  narrow?: 'sm' | 'md' | 'lg' | 'xl'
  /** Scroll container; give it a max height to keep the header in view. */
  className?: string
}

const FROM = { sm: 'max-sm:hidden', md: 'max-md:hidden', lg: 'max-lg:hidden' }

/** Container names that the `table-list` variant in index.css looks for. */
const NARROW = { sm: '@container/table-sm', md: '@container/table-md', lg: '@container/table-lg', xl: '@container/table-xl' }

const columnClass = <Row,>({ align, from, className }: Column<Row>, narrow: boolean) =>
  cn('px-2 first:pl-4 last:pr-4 sm:first:pl-5 sm:last:pr-5 sm:not-first:pl-3 sm:not-last:pr-3', align === 'end' ? 'text-right' : 'text-left', from && !narrow && FROM[from], className)

/**
 * A dense table with a sticky header. With `onSelect` it is one tab stop: arrow keys, Home,
 * End and Page keys move between rows, Enter or Space selects.
 *
 * The list form is the same elements with another `display`. Browsers drop table semantics then,
 * so every part names its role.
 */
export function DataTable<Row>({
  label, columns, rows, rowKey, onSelect, selectedKey = null, empty, narrow, className,
}: DataTableProps<Row>) {
  const body = useRef<HTMLTableSectionElement>(null)
  const [activeKey, setActiveKey] = useState<string | null>(null)

  // The tab stop: the row last focused, else the selected one, else the first.
  const has = (key: string | null) => key !== null && rows.some((row) => rowKey(row) === key)
  const first = rows[0]
  const tabKey = !onSelect || !first ? null
    : has(activeKey) ? activeKey
    : has(selectedKey) ? selectedKey
    : rowKey(first)

  // Stable handlers, so that memoised rows stay memoised.
  const latest = useRef({ rows, rowKey, onSelect })
  useEffect(() => {
    latest.current = { rows, rowKey, onSelect }
  })
  const select = useCallback((key: string) => {
    const { rows, rowKey, onSelect } = latest.current
    const row = rows.find((candidate) => rowKey(candidate) === key)
    if (row) onSelect?.(row)
  }, [])

  const moveFocus = (event: KeyboardEvent<HTMLTableSectionElement>) => {
    if (!onSelect || !(event.target instanceof HTMLTableRowElement)) return
    const elements = Array.from(body.current?.rows ?? [])
    const index = elements.indexOf(event.target)
    const last = elements.length - 1
    const next = {
      ArrowDown: index + 1, ArrowUp: index - 1, PageDown: index + 10, PageUp: index - 10, Home: 0, End: last,
    }[event.key]
    if (next === undefined) return
    event.preventDefault()
    elements[Math.min(last, Math.max(0, next))]?.focus()
  }

  return (
    <div className={cn('relative overflow-auto overscroll-x-contain', narrow && ['data-table', NARROW[narrow]], className)}>
      <table aria-label={label} role={onSelect ? 'grid' : 'table'} className="w-full border-collapse text-sm whitespace-nowrap">
        {/* The rule is a shadow: borders of sticky parts scroll away in collapsed tables. */}
        <thead role="rowgroup" className="sticky top-0 z-10 bg-(--table-head-bg) shadow-[inset_0_-1px_var(--rule)]">
          <tr role="row">
            {columns.map((column) => (
              <th
                key={column.id}
                role="columnheader"
                scope="col"
                className={cn('h-9 font-normal text-ink-muted', columnClass(column, narrow !== undefined))}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup" ref={body} onKeyDown={moveFocus}>
          {rows.map((row) => {
            const key = rowKey(row)
            return (
              <TableRow
                key={key}
                id={key}
                row={row}
                columns={columns as readonly Column<unknown>[]}
                selected={key === selectedKey}
                tabStop={key === tabKey}
                narrow={narrow !== undefined}
                onSelect={onSelect ? select : undefined}
                onFocusRow={setActiveKey}
              />
            )
          })}
        </tbody>
      </table>
      {rows.length === 0 && empty}
    </div>
  )
}

interface TableRowProps {
  id: string
  row: unknown
  columns: readonly Column<unknown>[]
  selected: boolean
  tabStop: boolean
  narrow: boolean
  onSelect: ((key: string) => void) | undefined
  onFocusRow: (key: string) => void
}

const TableRow = memo(function TableRow({
  id, row, columns, selected, tabStop, narrow, onSelect, onFocusRow,
}: TableRowProps) {
  const interactive = onSelect && {
    tabIndex: tabStop ? 0 : -1,
    'aria-selected': selected,
    onFocus: () => onFocusRow(id),
    onClick: () => onSelect(id),
    onKeyDown: (event: KeyboardEvent) => {
      if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return
      event.preventDefault()
      onSelect(id)
    },
  }
  return (
    <tr
      role="row"
      {...interactive}
      className={cn(
        'h-(--row-height) border-b last:border-b-0',
        onSelect &&
          'cursor-pointer hover:bg-(--table-row-hover) focus-visible:-outline-offset-2 aria-selected:bg-(--table-row-selected)',
      )}
    >
      {columns.map((column) => (
        <td
          key={column.id}
          role={onSelect ? 'gridcell' : 'cell'}
          data-label={narrow ? column.header : undefined}
          data-slot={narrow ? column.slot : undefined}
          className={cn('py-1.5', columnClass(column, narrow))}
        >
          {/* One box, so that label and value stay two flex items in the list. */}
          {narrow ? <div className="min-w-0">{column.cell(row)}</div> : column.cell(row)}
        </td>
      ))}
    </tr>
  )
})
