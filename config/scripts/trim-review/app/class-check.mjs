// LAB ONLY. Ends with 1 unless the app and the codesign it starts run at normal priority and disk class. Prints what other ways of starting get.
import { spawn } from 'node:child_process'
import * as fs from 'node:fs'
import { join } from 'node:path'
import * as L from './lib.mjs'
import { classOf, isNormal } from './process-class.mjs'
const { LATEST, OUT, LAB } = process.env
const uid = process.getuid()
const result = { runner: classOf(process.pid) }
{
  const label = 'lab.class-check',
    plist = join(LAB, `${label}.plist`)
  fs.writeFileSync(
    plist,
    JSON.stringify({
      Label: label,
      ProgramArguments: ['/bin/sleep', '60'],
      RunAtLoad: true,
      ProcessType: 'Interactive'
    })
  )
  L.sh('plutil', ['-convert', 'xml1', plist])
  L.sh('launchctl', ['bootstrap', `gui/${uid}`, plist])
  await L.sleep(1000)
  const pid = +/pid = (\d+)/.exec(L.sh('launchctl', ['print', `gui/${uid}/${label}`]).stdout)?.[1]
  result.launchdInteractive = classOf(pid)
  L.sh('launchctl', ['bootout', `gui/${uid}/${label}`])
}
const seen = join(OUT, 'class-check.jsonl')
const sampler = spawn(
  'sudo',
  ['-n', 'python3', '-I', join(L.HERE, 'watch-codesign.py'), seen, '0', '0.1'],
  {
    stdio: 'ignore'
  }
)
L.install(LATEST)
/** A call that ended before its class was read says nothing either way. */
const signed = () =>
  fs
    .readFileSync(seen, 'utf8')
    .split('\n')
    .filter((l) => l.startsWith('{') && l.endsWith('}'))
    .map((l) => JSON.parse(l))
    .filter((r) => r.ended && r.class?.clamp && /Orca/.test(r.parent?.[4] ?? ''))
const o = new L.Orca(L.newProfile('class-check'))
let failed = null
try {
  await o.open()
  result.app = classOf(o.main)
  // The service, and with it codesign, is only needed for a terminal.
  const T = { worktree: `id:${o.wt}`, title: 'c', focus: true, presentation: 'focused' }
  await o.rpc('terminal.create', T, 60000)
  await L.until('a codesign of the app', () => signed().length, 90000, 1000)
  await L.sleep(3000)
  await o.quit()
} catch (e) {
  failed = e.message
} finally {
  o.destroy()
  L.sh('sudo', ['-n', 'pkill', '-f', seen])
  sampler.kill()
}
const calls = signed()
result.codesign = calls.map((r) => ({ ms: r.ms, pris: r.pris, class: r.class }))
const ok =
  !failed && isNormal(result.app) && calls.length > 0 && calls.every((r) => isNormal(r.class))
fs.writeFileSync(join(OUT, 'class-check.json'), JSON.stringify({ ok, failed, ...result }, null, 1))
console.log(JSON.stringify({ ok, failed, ...result }, null, 1))
process.exit(ok ? 0 : 1)
