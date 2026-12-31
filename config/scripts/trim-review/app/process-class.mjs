// LAB ONLY. What macOS lets a process have: priority, QoS clamp and disk tier, from taskinfo.
import { spawnSync } from 'node:child_process'
const run = (c, a) => spawnSync(c, a, { encoding: 'utf8', timeout: 20000 }).stdout ?? ''
export const classOf = (pid) => {
  if (!pid) {
    return null
  }
  const t = run('sudo', ['-n', 'taskinfo', String(pid)])
  const of = (k) => new RegExp(`^\\s*${k}: *(.*?)\\s*$`, 'm').exec(t)?.[1] ?? null
  return {
    clamp: of('eff qos clamp'),
    iotier: of('eff iotier'),
    background: of('eff darwin BG'),
    role: of('eff role'),
    type: of('req apptype'),
    nice: of('nice'),
    pri: +run('ps', ['-o', 'pri=', '-p', String(pid)]) || null
  }
}
export const isNormal = (c) =>
  !!c &&
  !/UTILITY|BACKGROUND|MAINTENANCE/.test(c.clamp ?? 'UTILITY') &&
  /TIER0/.test(c.iotier ?? '') &&
  (c.background ?? '').startsWith('NO') &&
  !(+c.nice > 0)
