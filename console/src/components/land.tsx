/** The land under the map. It fills the window behind the glass and stands for nothing. With `route`, a way is marked on it. */
export function Land({ route = false }: { route?: boolean }) {
  return (
    <svg aria-hidden viewBox="0 0 1360 860" preserveAspectRatio="xMidYMid slice" className="fixed inset-0 -z-10 size-full">
      <path fill="var(--map-land)" d="M0 0h1360v860H0z" />
      <path fill="var(--map-park)" d="M0 0h310l-60 270L0 350zM1080 600l280-90v350h-370zM540 0h190l-20 120-150 20z" />
      <path fill="var(--map-water)" d="M0 640c190-60 260 70 400 60s170 90 330 90 210 70 260 70H0z" />
      <path fill="var(--map-sand)" d="M1010 0h350v210l-300 40z" />
      <path fill="var(--map-block)" d="M330 180l210-30 20 190-200 30zM620 520l260-40 60 170-280 30z" />
      <g fill="none" stroke="var(--map-road)">
        <path strokeWidth="13" d="M-20 380 340 290 700 250l700-110M250-20l90 310 60 590M700-20v270l70 640M1000-20l60 270 40 640M-20 570l400-60 420-60 600-10M330 180 1080 60M770 680l620-190" />
        <path strokeWidth="6" d="M80-20l70 360M-20 200l300-50M480-20l30 300 30 230M880-20l30 240 50 230M1200-20l20 200 60 260 40 440M850 460l40 430M1100 330l300-40M390 420l310-40" />
      </g>
      {route && (
        <g fill="none" strokeLinecap="round" strokeLinejoin="round">
          <path stroke="var(--glass-chip)" strokeWidth="18" d="M340 290 700 250 1040 197" />
          <path stroke="var(--place-gateway)" strokeWidth="10" d="M340 290 700 250" />
          <path stroke="var(--place-clear)" strokeWidth="10" d="M700 250 1040 197" />
          <g stroke="var(--glass-chip)" strokeWidth="5">
            <circle cx="340" cy="290" r="15" fill="var(--place-app)" />
            <circle cx="700" cy="250" r="15" fill="var(--place-gateway)" />
            <circle cx="1040" cy="197" r="15" fill="var(--place-clear)" />
          </g>
        </g>
      )}
    </svg>
  )
}
