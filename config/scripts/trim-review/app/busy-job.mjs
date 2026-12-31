// LAB ONLY
import * as fs from 'node:fs'
import { join } from 'node:path'
import * as L from './lib.mjs'
/** A program that keeps one processor busy at normal priority; started from here it would get the runner's low class. */
export function busyJob(name) {
  const label = `lab.load-${name}`,
    plist = join(L.LAB, `${label}.plist`),
    job = `gui/${process.getuid()}/${label}`
  fs.writeFileSync(
    plist,
    JSON.stringify({
      Label: label,
      ProgramArguments: ['/bin/sh', '-c', 'exec /usr/bin/yes > /dev/null'],
      RunAtLoad: true,
      ProcessType: 'Interactive'
    })
  )
  L.sh('plutil', ['-convert', 'xml1', plist])
  L.sh('launchctl', ['bootstrap', `gui/${process.getuid()}`, plist])
  return {
    pid: () => +/pid = (\d+)/.exec(L.sh('launchctl', ['print', job]).stdout)?.[1],
    kill: () => L.sh('launchctl', ['bootout', job])
  }
}
