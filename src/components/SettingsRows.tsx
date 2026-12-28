import type { ReactNode } from 'react'

/*
 * Cărămizile rotiței de setări (`AppSettings`, `CalendarSettings`,
 * `AndroidShadeSetting`), într-un fișier al lor ca să nu se importe în cerc.
 * Stilul: blocul „ROTIȚA DE SETĂRI” din styles.css.
 */

/**
 * Un grup al rotiței: titlul și, în dreapta, a cui e setarea — a dispozitivului
 * sau a contului. Până pe 2026-11-27 foaia spunea în antet „Pe acest
 * dispozitiv” pentru tot, deși calendarul, coșul și utilizatorii sunt ale
 * contului. Folosit și de `CalendarSettings` / `AndroidShadeSetting`.
 */
export function SettingsGroup({ title, scope, children }: { title?: string; scope?: string; children: ReactNode }) {
  return (
    <section className="as-group" aria-label={title}>
      {title && (
        <div className="as-group-h">
          <h3>{title}</h3>
          {scope && <span className="as-scope">{scope}</span>}
        </div>
      )}
      {children}
    </section>
  )
}

/**
 * Rândul cu comutator: eticheta și explicația în stânga, comutatorul în
 * dreapta — același control pentru Mod Vim, bara de pe Android și fiecare
 * calendar (înainte: perechi Pornit/Oprit aici, bife native dincolo).
 */
export function SwitchRow({ label, hint, checked, onChange, disabled = false, lead }: {
  label: ReactNode
  hint?: ReactNode
  checked: boolean
  onChange(v: boolean): void
  disabled?: boolean
  lead?: ReactNode
}) {
  return (
    <label className={`as-row${disabled ? ' off' : ''}`}>
      {lead}
      <span className="as-row-text">
        <span className="as-row-label">{label}</span>
        {hint && <span className="as-row-hint">{hint}</span>}
      </span>
      <input
        type="checkbox"
        role="switch"
        className="int-switch"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
    </label>
  )
}
