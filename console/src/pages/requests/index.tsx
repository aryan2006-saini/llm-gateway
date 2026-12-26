import { PageHeader } from '@/components/ui/panel'
import { useFilters } from '@/lib/filters'
import { RequestTable } from './table'

export default function RequestsPage() {
  return (
    <>
      <PageHeader title="Requests" description="Every call the gateway finished, newest first. Open one to see its journey." />
      <RequestTable filters={useFilters()} />
    </>
  )
}
