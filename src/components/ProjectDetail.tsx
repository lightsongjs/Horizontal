import { useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { OrdineView } from './OrdineView'
import { TabsSlot } from './tabsSlot'
import { ListView } from './ListView'
import { ProjectMenu } from './WaveTabs'
import { MapView } from './MapView'
import { ThemesView } from './ThemesView'

export type Tab = 'ordine' | 'list' | 'graf' | 'teme'

const TABS: { key: Tab; label: string }[] = [
  { key: 'list', label: 'Listă' },
  { key: 'ordine', label: 'Cards' },
  { key: 'graf', label: 'Hartă' },
  { key: 'teme', label: 'Teme' },
]

/**
 * `setTab` NU e `useState`-ul brut: e `changeTab` din `App.tsx`, care închide
 * foaia deschisă înainte să comute. Un tichet docat în panoul lateral al
 * „Listei" ar sări altfel ca modal peste tabul următor. Motivul întreg e
 * documentat acolo, lângă implementare, fiindcă tastele 1–4 intră pe același
 * drum.
 */
export function ProjectDetail({ tab, setTab, focusSignal = 0 }: { tab: Tab; setTab: (t: Tab) => void; /** „+ Task”: cursorul în rândul de adăugare al „Listei”. */ focusSignal?: number }) {
  // Vederile stau în antet, pe același rând cu numele (macheta `design/elegant`).
  // Elementul e al lui `Header`, montat în același commit, deci există aici.
  const [nav, setNav] = useState<HTMLElement | null>(null)
  const [tools, setTools] = useState<HTMLElement | null>(null)
  const [sprint, setSprint] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    setNav(document.getElementById('hd-nav'))
    setTools(document.getElementById('hd-tools'))
  }, [])
  return (
    <div className="view">
      {nav && createPortal(
        <div className="tabs">
          {TABS.map((t) => (
            <button key={t.key} className={`tab ${tab === t.key ? 'on' : ''}`} onClick={() => setTab(t.key)}>
              {t.label}
            </button>
          ))}
          <span className="tabs-sprint" ref={setSprint} />
        </div>, nav)}
      <TabsSlot.Provider value={{ sprint, tools }}>
        {tab === 'ordine' && <OrdineView />}
        {tab === 'list' && <ListView focusSignal={focusSignal} />}
        {tab === 'graf' && <MapView />}
        {tab === 'teme' && <ThemesView />}
        {(tab === 'graf' || tab === 'teme') && tools && createPortal(<ProjectMenu />, tools)}
      </TabsSlot.Provider>
    </div>
  )
}
