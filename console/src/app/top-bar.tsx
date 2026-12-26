import { LogOut, Moon, Sun } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip } from '@/components/ui/tooltip'
import { useAuth } from '@/lib/auth'
import { Link } from '@/lib/router'
import { useTheme } from '@/lib/theme'
import { Connection } from './connection'
import { Mark } from './mark'
import { SideNav } from './section-nav'

export function ThemeSwitch() {
  const { theme, setTheme } = useTheme()
  const next = theme === 'dark' ? 'light' : 'dark'
  return (
    <Tooltip content={`Use the ${next} theme`} side="bottom">
      <Button variant="quiet" size="icon" aria-label={`Use the ${next} theme`} onClick={() => setTheme(next)}>
        {theme === 'dark' ? <Sun /> : <Moon />}
      </Button>
    </Tooltip>
  )
}

function SignOut() {
  const { signOut } = useAuth()
  return (
    <Tooltip content="Sign out" side="bottom">
      <Button variant="quiet" size="icon" aria-label="Sign out" onClick={signOut}>
        <LogOut />
      </Button>
    </Tooltip>
  )
}

/** The menu of wide screens. It floats at the left and stays while the page scrolls. */
export function SideBar() {
  return (
    <header className="glass fixed top-4 left-[max(1rem,env(safe-area-inset-left))] z-30 flex max-h-[calc(100dvh-2rem)] w-52 flex-col gap-3 overflow-y-auto rounded-overlay p-3">
      <Link to="/" className="flex min-h-11 items-center gap-2.5 rounded-[1rem] px-3 text-lg font-bold whitespace-nowrap">
        <Mark />
        LLM Gateway
      </Link>
      <SideNav />
      <div className="border-t border-ink/12 px-3 pt-3">
        <Connection />
        <div className="mt-1 -ml-2.5 flex">
          <ThemeSwitch />
          <SignOut />
        </div>
      </div>
    </header>
  )
}

/** Name, connection, theme and sign out where the pages are in a bar at the bottom edge. */
export function TopBar() {
  return (
    <header className="sticky top-0 z-30 px-3 pt-[max(0.5rem,env(safe-area-inset-top))]">
      <div className="glass flex min-h-12 items-center rounded-full pr-1 pl-4">
        <Link to="/" className="flex min-h-11 items-center gap-2 font-bold whitespace-nowrap">
          <Mark />
          {/* On the narrowest phones the mark stands for the name. */}
          <span className="max-[23rem]:sr-only">LLM Gateway</span>
        </Link>
        <div className="ml-auto flex items-center">
          <div className="mr-1">
            <Connection />
          </div>
          <ThemeSwitch />
          <SignOut />
        </div>
      </div>
    </header>
  )
}
