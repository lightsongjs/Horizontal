import { describe, expect, it } from 'vitest'
import { progressByProject } from './progress'

describe('progressByProject', () => {
  it('împarte gata la total, pe fiecare proiect', () => {
    expect(progressByProject({ a: 3, b: 1 }, { a: 1 })).toEqual({ a: 25, b: 0 })
  })
  it('plin numai când nu mai e nimic deschis', () => {
    expect(progressByProject({ a: 1 }, { a: 999, b: 4 })).toEqual({ a: 97, b: 100 })
  })
  it('un început se vede', () => {
    expect(progressByProject({ a: 999 }, { a: 1 })).toEqual({ a: 5 })
  })
})
