import { createContext } from 'react'

/**
 * Locurile din antetul proiectului (`Header` din App): sprintul, lângă nume, și
 * „⋯”, la capăt. Se umplu prin portal din vizualizare, fiindcă starea lor
 * (arbore, selecție, filtrul de om) e a vizualizării, nu a antetului.
 */
export interface HeaderSlots { sprint: HTMLElement | null; tools: HTMLElement | null }
export const TabsSlot = createContext<HeaderSlots>({ sprint: null, tools: null })
