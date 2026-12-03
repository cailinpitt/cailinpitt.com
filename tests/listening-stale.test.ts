import { describe, expect, it } from 'vitest'
import { pickWork, type PeriodIndex } from '../worker-listening/src/period'

const NOW = Math.floor(Date.UTC(2026, 11, 3, 15) / 1000)
const EMPTY: PeriodIndex = { w: [], m: [], y: [], all: true }

// Every period blob fresh and complete, so pickWork gets past the live and finalize checks.
function fakeEnv(stale: string[]) {
  const store = new Map<string, string>([['meta:v1:stale-periods', JSON.stringify(stale)]])
  const KV = {
    async get(key: string, type?: string) {
      if (key.startsWith('p:')) return { computedAt: NOW, complete: true }
      const v = store.get(key) ?? null
      return type === 'json' && v ? JSON.parse(v) : v
    },
    async put(key: string, value: string) {
      store.set(key, value)
    },
  }
  return { env: { KV, TZ_OFFSET_SECONDS: '-18000' } as never, store }
}

describe('pickWork stale queue', () => {
  it('rebuilds queued periods coarsest first, ahead of the backfill', async () => {
    const { env } = fakeEnv(['w:2026-W40', 'm:2026-09'])
    const unit = await pickWork(env, EMPTY, '2026-01-01', NOW)
    expect(unit?.stale).toBe('m:2026-09')
    expect(unit?.periods.map((p) => `${p.kind}:${p.key}`)).toEqual(['m:2026-09'])
    expect(unit?.backfill).toBe(false)
  })

  it('drops entries it cannot parse', async () => {
    const { env, store } = fakeEnv(['m:garbage'])
    await pickWork(env, EMPTY, null, NOW)
    expect(store.get('meta:v1:stale-periods')).toBe('[]')
  })
})
