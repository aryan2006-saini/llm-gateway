import { type RefObject, Suspense, useEffect, useRef } from 'react'
import { EmptyState, SkeletonRows } from '@/components/ui/states'
import { cn } from '@/lib/cn'
import { Link, usePath } from '@/lib/router'
import { useMedia } from '@/lib/use-media'
import { ErrorBoundary } from './error-boundary'
import { SECTIONS } from './sections'
import { TabBar } from './section-nav'
import { SideBar, TopBar } from './top-bar'

/** Names the browser tab, and after a navigation scrolls up and announces the new page. */
function PageEffects({ path, title, shown }: { path: string; title: string; shown: RefObject<string> }) {
  useEffect(() => {
    document.title = `${title} | LLM Gateway`
    if (shown.current === path) return
    shown.current = path
    scrollTo(0, 0)
    document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true })
  }, [path, title, shown])
  return null
}

export function Shell() {
  const path = usePath()
  const shown = useRef(path)
  // The menu floats at the left where there is width for it, else it is a bar at the bottom edge.
  const narrow = useMedia('(width < 64rem)')
  const phone = useMedia('(width < 40rem)')
  const section = SECTIONS.find((candidate) => candidate.path === path)
  return (
    <div className="flex min-h-dvh flex-col">
      <a
        href="#main"
        className="fixed top-2 left-2 z-60 -translate-y-20 rounded-full bg-action px-4 py-2 font-semibold text-on-action focus:translate-y-0"
      >
        Skip to content
      </a>
      {narrow ? <TopBar /> : <SideBar />}
      <main id="main" tabIndex={-1} className={cn('w-full flex-1 focus:outline-none', narrow ? 'page-x pt-5 pb-28 short:pt-3 short:pb-20' : 'py-8 pr-(--page-gutter) pl-[max(16.5rem,calc(env(safe-area-inset-left)+15.5rem))]')}>
        <div className="page-width flex min-h-full flex-col">
        <ErrorBoundary key={path}>
          <Suspense fallback={<SkeletonRows label="Loading page" />}>
            {section ? (
              <section.Page />
            ) : (
              <EmptyState title="There is no page at this address">
                <Link to="/" className="text-ink underline underline-offset-2">
                  Go to Live
                </Link>
              </EmptyState>
            )}
            {/* Inside Suspense, so it runs once the page itself is there. */}
            <PageEffects path={path} title={section?.title ?? 'Not found'} shown={shown} />
          </Suspense>
        </ErrorBoundary>
        </div>
      </main>
      {/* After the page, so that the keyboard reaches it as the eye does. */}
      {narrow && <TabBar phone={phone} />}
    </div>
  )
}
