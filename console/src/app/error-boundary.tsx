import { Component, type ReactNode } from 'react'
import { ErrorState } from '@/components/ui/states'

/** Keeps the menu usable when a page crashes or its file cannot be loaded. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: unknown }> {
  override state = { error: null as unknown }

  static getDerivedStateFromError(error: unknown) {
    return { error }
  }

  override render() {
    if (this.state.error === null) return this.props.children
    return <ErrorState error={this.state.error} onRetry={() => location.reload()} />
  }
}
