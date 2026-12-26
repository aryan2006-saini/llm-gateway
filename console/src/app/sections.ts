import { ArrowLeftRight, Boxes, ChartNoAxesColumn, List, type LucideIcon, MessageCircle, Route, Users } from 'lucide-react'
import { type ComponentType, lazy } from 'react'

export interface Section {
  path: string
  title: string
  Icon: LucideIcon
  Page: ComponentType
}

/** The pages, in the order of the menu. Each one loads when it is first opened. */
export const SECTIONS: readonly Section[] = [
  { path: '/', title: 'Live', Icon: Route, Page: lazy(() => import('@/pages/live')) },
  { path: '/traffic', title: 'Traffic', Icon: ArrowLeftRight, Page: lazy(() => import('@/pages/traffic')) },
  { path: '/requests', title: 'Requests', Icon: List, Page: lazy(() => import('@/pages/requests')) },
  { path: '/teams', title: 'Teams', Icon: Users, Page: lazy(() => import('@/pages/teams')) },
  { path: '/models', title: 'Models', Icon: Boxes, Page: lazy(() => import('@/pages/models')) },
  { path: '/evals', title: 'Evals', Icon: ChartNoAxesColumn, Page: lazy(() => import('@/pages/evals')) },
  { path: '/playground', title: 'Playground', Icon: MessageCircle, Page: lazy(() => import('@/pages/playground')) },
]
