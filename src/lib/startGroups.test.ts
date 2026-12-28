import { describe, expect, it } from 'vitest'
import { startGroups, startLayers, waitingOn } from './startGroups'
import { computeLayers, indexById } from './engine'
import type { Issue } from './types'

const issue = (id: string, p: Partial<Issue> = {}) => ({ id, deps: [], done: false, wave: 1, ...p }) as unknown as Issue
const groups = (list: Issue[]) => startLayers(computeLayers(list, 1), indexById(list))

describe('startLayers', () => {
  it('lanțul a ← b ← c ← d: acum, urmează, iar restul mai târziu', () => {
    expect(groups([issue('a'), issue('b', { deps: ['a'] }), issue('c', { deps: ['b'] }), issue('d', { deps: ['c'] })]))
      .toEqual({ 0: ['a'], 1: ['b'], 2: ['c', 'd'] })
  })
  it('o dependență bifată nu mai ține pe loc, iar bifatele stau separat', () => {
    expect(groups([issue('a', { done: true }), issue('b', { deps: ['a'] }), issue('c', { deps: ['b'] })]))
      .toEqual({ 0: ['b'], 1: ['c'], 3: ['a'] })
  })
  it('o dependență din alt sprint nu blochează', () => {
    expect(groups([issue('x', { wave: 2 }), issue('b', { deps: ['x'] })])).toEqual({ 0: ['b'] })
  })
})

describe('startGroups', () => {
  it('numele urmează grupul, nu poziția în listă', () => {
    expect(startGroups([{ L: 1, ids: ['a'] }, { L: 3, ids: ['b'] }]).map((g) => g.label)).toEqual(['Urmează', 'Terminate'])
  })
})

describe('waitingOn', () => {
  const byId = { a: issue('a'), b: issue('b', { done: true }), c: issue('c', { wave: 2 }) }
  it('numai dependențele nefăcute din același sprint', () => {
    expect(waitingOn(issue('x', { deps: ['a', 'b', 'c', 'lipsă'] }), byId).map((i) => i.id)).toEqual(['a'])
    expect(waitingOn(issue('x', { deps: ['a'], done: true }), byId)).toEqual([])
  })
})
