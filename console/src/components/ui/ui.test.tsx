import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { expect, it, vi } from 'vitest'
import { type Column, DataTable } from './data-table'
import { Meter, Ring } from './meter'
import { Sheet } from './sheet'
import { Tooltip } from './tooltip'

const columns: Column<string>[] = [{ id: 'name', header: 'Name', cell: (row) => row }]
const rows = ['one', 'two', 'three']

it('moves through table rows with the keyboard as one tab stop', async () => {
  const user = userEvent.setup()
  const onSelect = vi.fn()
  render(<DataTable label="Things" columns={columns} rows={rows} rowKey={(row) => row} onSelect={onSelect} selectedKey="two" />)
  const row = (name: string) => screen.getByRole('row', { name })

  await user.tab()
  expect(row('two')).toHaveFocus()
  expect(row('two')).toHaveAttribute('aria-selected', 'true')
  await user.keyboard('{ArrowDown}{ArrowDown}{Enter}')
  expect(onSelect).toHaveBeenLastCalledWith('three')
  await user.keyboard('{Home} ')
  expect(onSelect).toHaveBeenLastCalledWith('one')
  await user.tab()
  expect(document.body).toHaveFocus()
})

it('is a plain table without onSelect', () => {
  render(<DataTable label="Things" columns={columns} rows={[]} rowKey={(row) => row} empty="Nothing yet" />)
  expect(screen.getByRole('table', { name: 'Things' })).toBeInTheDocument()
  expect(screen.getByText('Nothing yet')).toBeInTheDocument()
})

it('keeps every column and its table roles in the list form, without a second copy', async () => {
  const wide: Column<string>[] = [...columns, { id: 'size', header: 'Size', cell: (row) => `${row} big`, from: 'lg', slot: 'aside' }]
  render(<DataTable label="Things" narrow="md" columns={wide} rows={rows} rowKey={(row) => row} onSelect={() => {}} />)
  expect(screen.getAllByText('one big')).toHaveLength(1)
  const cell = screen.getByRole('gridcell', { name: 'one big' })
  expect(cell).toHaveAttribute('data-label', 'Size')
  expect(cell).not.toHaveClass('max-lg:hidden')
  // `display: grid` removes the built-in roles, so they are written out.
  for (const role of ['grid', 'rowgroup', 'row', 'columnheader', 'gridcell']) {
    expect(document.querySelector(`[role=${role}]`)).toBeInTheDocument()
  }
  await userEvent.tab()
  expect(screen.getByRole('row', { name: 'one one big' })).toHaveFocus()
})

it('names what a tooltip describes, on focus, until Escape', async () => {
  render(<Tooltip content="More about it"><button type="button">Info</button></Tooltip>)
  await userEvent.tab()
  expect(await screen.findByRole('tooltip')).toHaveTextContent('More about it')
  expect(screen.getByRole('button')).toHaveAccessibleDescription('More about it')
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
})

it('keeps an overspent meter inside its range', () => {
  render(<><Meter label="Rate" value={7} max={5} valueText="7 of 5" /><Ring label="Budget" value={7} max={5} held={1} valueText="$7 of $5">100%</Ring></>)
  expect(screen.getByRole('meter', { name: 'Rate' })).toHaveAttribute('aria-valuenow', '5')
  const meter = screen.getByRole('meter', { name: 'Budget' })
  expect(meter).toHaveAttribute('aria-valuenow', '5')
  expect(meter).toHaveAttribute('aria-valuetext', '$7 of $5')
})

function SheetFromTable() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <DataTable label="Things" columns={columns} rows={rows} rowKey={(row) => row} onSelect={() => setOpen(true)} />
      <Sheet open={open} onOpenChange={setOpen} title="Request">Details</Sheet>
    </>
  )
}

it('opens a sheet without styles the CSP would refuse, and returns focus to its row', async () => {
  const styles = document.querySelectorAll('style').length
  render(<SheetFromTable />)
  await userEvent.click(screen.getByRole('row', { name: 'two' }))
  expect(screen.getByRole('dialog', { name: 'Request' })).toBeInTheDocument()
  expect(document.querySelectorAll('style')).toHaveLength(styles)
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  await waitFor(() => expect(screen.getByRole('row', { name: 'two' })).toHaveFocus())
})
