import { useTheme, type Theme } from '../theme'
import { TEXT_SCALES } from '../lib/textScale'
import { Icon, type IconName } from './Icon'
import { AndroidShadeSetting } from './AndroidShadeSetting'
import { useAuth } from '../auth'
import { useUI } from '../ui'
import { SettingsGroup, SwitchRow } from './SettingsRows'

/**
 * Cererea „deschide Utilizatori”, ascultată de Shell (`App.tsx`). Ca la
 * filtre (`OPEN_FILTER_EVENT`): foaia nu navighează singură — se închide, iar
 * Shell-ul schimbă ecranul DUPĂ randare, cu stiva de foi deja goală.
 */
export const OPEN_USERS_EVENT = 'hz:open-users'

const THEMES: { key: Theme; label: string }[] = [
  { key: 'light', label: 'Luminos' },
  { key: 'dark', label: 'Întunecat' },
]

/** Rândul care deschide altceva (Coș, Utilizatori): iconiță, text, săgeată. */
function NavRow({ icon, label, hint, onClick, className = '' }: { icon: IconName; label: string; hint: string; onClick(): void; className?: string }) {
  return (
    <button type="button" className={`as-row as-nav ${className}`} onClick={onClick}>
      <span className="as-nav-ic"><Icon name={icon} size={17} /></span>
      <span className="as-row-text">
        <span className="as-row-label">{label}</span>
        <span className="as-row-hint">{hint}</span>
      </span>
      <Icon name="expand" size={16} className="as-nav-go" />
    </button>
  )
}

/**
 * Rotița de setări. Ordinea e după cât de des le caută omul: aspectul
 * (fundal, mărimea textului — cu o sarcină-mostră care le arată pe loc),
 * telefonul, tastatura; la coadă, ce deschide alt ecran.
 * Totul se aplică pe loc, deci n-are buton de salvare.
 */
export function AppSettings() {
  const { theme, setTheme, textScale, setTextScale, vim, setVim, follow, setFollow } = useTheme()
  const { isAdmin } = useAuth()
  const { closeSheet, pushSheet } = useUI()
  return (
    <>
      <div className="sheet-head as-head">
        <h2>Setări</h2>
      </div>
      <div className="sheet-scroll app-settings">
        <SettingsGroup title="Aspect" scope="pe acest dispozitiv">
          <div className="as-row as-row-ctl">
            <span className="as-row-text"><span className="as-row-label">Fundal</span></span>
            <div className="seg-row as-seg" role="group" aria-label="Fundal">
              {THEMES.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  className={`seg ${theme === t.key ? 'on' : ''}`}
                  aria-pressed={theme === t.key}
                  onClick={() => setTheme(t.key)}
                >
                  <Icon name={t.key === 'light' ? 'themeLight' : 'themeDark'} size={15} />
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className="as-row as-row-stack">
            <span className="as-row-text"><span className="as-row-label">Mărimea textului</span></span>
            <div className="as-scale" role="group" aria-label="Mărimea textului">
              {TEXT_SCALES.map((s, i) => (
                <button
                  key={s.value}
                  type="button"
                  className={`seg as-scale-step s${i} ${textScale === s.value ? 'on' : ''}`}
                  aria-pressed={textScale === s.value}
                  onClick={() => setTextScale(s.value)}
                >
                  <span className="as-scale-aa" aria-hidden="true">Aa</span>
                  <span className="as-scale-label">{s.label}</span>
                </button>
              ))}
            </div>
            {/* Mostra: un rând de sarcină adevărat (inelul, ora), ca omul să
                vadă și mărimea, și fundalul fără să închidă foaia. */}
            <div className="as-sample app-settings-sample" aria-hidden="true">
              <span className="ck" />
              <span className="as-sample-t">Așa arată textul unei sarcini.</span>
              <span className="as-sample-time">09:30</span>
            </div>
          </div>
        </SettingsGroup>

        {/* Doar în cutia de Android (API 5): notificarea fixă din bară e a telefonului. */}
        <AndroidShadeSetting />

        {/* Navigarea din tastatură (`src/vim.tsx`): pe dispozitiv, ca fundalul.
            Oprită, rămân tastele de dinainte (C, O, `,` `.`, V, h j k l). */}
        <SettingsGroup title="Tastatură" scope="pe acest dispozitiv">
          <SwitchRow
            label="Mod Vim"
            hint={<>Te miști cu j k h l, gg, ga, z; Esc face un pas înapoi.<br />Oprit, rămân C, O, F, <span className="as-keep"><kbd>,</kbd> și <kbd>.</kbd></span></>}
            checked={vim}
            onChange={setVim}
          />
          <SwitchRow
            label="Panoul urmează cursorul"
            hint={vim
              ? 'Cu un tichet deschis în panou, j / k schimbă și tichetul — dacă n-ai modificări nesalvate.'
              : 'Merge doar cu Mod Vim pornit.'}
            checked={follow}
            onChange={setFollow}
            disabled={!vim}
          />
        </SettingsGroup>

        {/* Ce deschide alt ecran. Coșul: o ștergere din greșeală se repară de
            aici — rar, deci în rotiță, nu în bara laterală; foaia se împinge
            peste setări, iar „Înapoi" duce aici. Utilizatorii: doar adminul,
            și rar; foaia se închide și Shell-ul deschide ecranul. */}
        <SettingsGroup>
          <NavRow
            icon="trash"
            label="Coș"
            hint="Tichetele șterse; le poți readuce."
            className="app-settings-trash"
            onClick={() => pushSheet({ kind: 'trash' })}
          />
          {isAdmin && (
            <NavRow
              icon="members"
              label="Utilizatori"
              hint="Conturile și accesul la proiecte."
              onClick={() => {
                closeSheet()
                window.dispatchEvent(new Event(OPEN_USERS_EVENT))
              }}
            />
          )}
        </SettingsGroup>
      </div>
    </>
  )
}
