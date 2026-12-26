// Runs before the first paint so a stored theme never flashes. Kept external for the CSP.
;(function () {
  var stored = null
  try {
    stored = localStorage.getItem('gateway-console.theme')
  } catch {
    // Storage can be blocked; fall back to the system setting.
  }
  var dark = matchMedia('(prefers-color-scheme: dark)').matches
  document.documentElement.dataset.theme = stored || (dark ? 'dark' : 'light')
})()
