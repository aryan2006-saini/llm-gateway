/** Everything the page keeps in the address: `run`, `compare`, `view`, `case` and the case filters. */
export type Changes = Partial<
  Record<'run' | 'compare' | 'view' | 'case' | 'suite' | 'candidate' | 'tag' | 'show' | 'new', string | null>
>

/** The page's address with some parameters changed. Null removes one. */
export function evalsPath(changes: Changes): string {
  const params = new URLSearchParams(location.search)
  for (const [name, value] of Object.entries(changes)) {
    if (value === null) params.delete(name)
    else params.set(name, value)
  }
  const query = params.toString()
  return query ? `/evals?${query}` : '/evals'
}
