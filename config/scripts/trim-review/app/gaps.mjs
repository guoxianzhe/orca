// LAB ONLY. The numbered lines of a terminal: which are missing, and for how long.
import { texts } from './inside.mjs'
import { sleep } from './lib.mjs'
/** Missing, repeated and backward numbers between the first and the last kept line. */
export const lines = (all, tag) => {
  const n = all
    .map((l) => new RegExp(`^${tag}(\\d+)# abcdefghijklmnopqrstuvwxyz$`).exec(l)?.[1])
    .filter(Boolean)
    .map(Number)
  const seen = new Set(n)
  let first = Infinity,
    last = 0,
    missing = 0
  for (const v of n) {
    first = Math.min(first, v)
    last = Math.max(last, v)
  }
  for (let i = first; i <= last; i++) {
    missing += seen.has(i) ? 0 : 1
  }
  return {
    first,
    last,
    kept: n.length,
    missing,
    repeated: n.length - seen.size,
    backward: n.filter((v, i) => i && v < n[i - 1]).length
  }
}
/** The numbers that are not there, as [after, before]. */
const holes = (all, tag) => {
  const v = all
    .map((l) => new RegExp(`^${tag}(\\d+)# abcdefghijklmnopqrstuvwxyz$`).exec(l)?.[1])
    .filter(Boolean)
    .map(Number)
  return v.flatMap((x, i) => (i && x > v[i - 1] + 1 ? [[v[i - 1], x]] : []))
}
/** Reads on until the missing lines are there: first without touching anything, then after a look at another tab. */
export const watchGap = async (o, T, tag, first, g, contents) => {
  const t = Date.now()
  Object.assign(g, { holes: holes(first, tag), lines: lines(first, tag).missing, closedBy: null })
  const inside = (all) => {
    const have = new Set(
      all.map((l) => +(new RegExp(`^${tag}(\\d+)#`).exec(l)?.[1] ?? 0)).filter(Boolean)
    )
    // What has scrolled out of the kept lines meanwhile can no longer be judged.
    const top = Math.min(...have)
    g.scrolledOut ||= g.holes.some(([a]) => a < top)
    return g.holes.reduce((s, [a, b]) => {
      for (let i = Math.max(a + 1, top); i < b; i++) {
        s += have.has(i) ? 0 : 1
      }
      return s
    }, 0)
  }
  g.left = g.lines
  for (const [how, ms] of [
    ['itself', 60000],
    ['another tab', 60000]
  ]) {
    if (how !== 'itself') {
      await o.page
        .locator(`[data-testid="sortable-tab"]:not([data-tab-id="${T.tabId}"])`)
        .first()
        .click()
      await sleep(1500)
      await contents(o, T)
    }
    for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) {
      const all = await texts(o.page, T.tabId)
      g.left = all?.length ? inside(all) : g.left
      if (!g.left && g.scrolledOut) {
        return Object.assign(g, { left: g.lines, closedBy: 'nobody knows, it scrolled out' })
      }
      if (!g.left) {
        return Object.assign(g, { closedBy: how, ms: Date.now() - t })
      }
    }
  }
  return Object.assign(g, { ms: Date.now() - t })
}
