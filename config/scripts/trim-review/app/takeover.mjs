// LAB ONLY. TAKEOVER.md: node takeover.mjs <round> <control|upgrade|reverse|main|mainrev ...>
import { spawn } from 'node:child_process'
import * as fs from 'node:fs'
import { join } from 'node:path'
import * as L from './lib.mjs'
import { dump, texts } from './inside.mjs'
const { say, sleep, j, need, until, alive, Orca } = L,
  { OLD, NEW, MAIN, LATEST, TAKE, TAKE2, MAINUP, OUT } = process.env
const [round, ...kinds] = process.argv.slice(2)
const MAX_OPENS = 3
const text = (f) => {
  try {
    return fs.readFileSync(f, 'utf8').trim()
  } catch {
    return ''
  }
}
const count = (f) => {
  for (const end = Date.now() + 1500; Date.now() < end;) {
    const v = +text(f)
    if (v) {
      return v
    }
  }
  return 0
}
/** Missing, repeated and backward numbers between the first and the last kept line. */
const lines = (all, tag) => {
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
{
  // The checker must see one lost and one doubled line.
  const g = Array.from({ length: 50 }, (_, i) => `P${i + 1}# abcdefghijklmnopqrstuvwxyz`)
  need(
    lines(g, 'P').missing === 0 &&
      lines(g.toSpliced(20, 1), 'P').missing === 1 &&
      lines(g.toSpliced(20, 0, g[20]), 'P').repeated === 1,
    'line checker is blind'
  )
}
const gen = join(L.HERE, 'gen.cjs')
const cmd = (...a) => a.map((x) => `"${x}"`).join(' ')
const terms = async (o) => (await o.rpc('terminal.list', {})).terminals
const handle = async (o, T) =>
  (
    await until(
      `terminal ${T.name}`,
      async () => (await terms(o)).find((x) => x.tabId === T.tabId),
      30000
    )
  ).handle
const send = async (o, T, t) =>
  o.rpc('terminal.send', { terminal: await handle(o, T), text: t, enter: true })
/** The shell's own PID and a variable only that shell knows. */
const ask = async (o, T) => {
  const f = join(o.x, `${T.name}.pid`)
  fs.rmSync(f, { force: true })
  await send(o, T, `echo "$$ $LABVAR" > "${f}"`)
  const [pid, v] = (await until(`${T.name} answers`, () => text(f), 60000)).split(' ')
  return { pid: +pid, v }
}
const make = async (o, name) => {
  const { terminal } = await o.rpc(
    'terminal.create',
    { worktree: `id:${o.wt}`, title: name, focus: true, presentation: 'focused' },
    60000
  )
  const T = { name }
  T.tabId =
    terminal.tabId ??
    (await until(
      'its tab',
      async () => (await terms(o)).find((x) => x.handle === terminal.handle)?.tabId
    ))
  await sleep(1500)
  await send(o, T, `LABVAR=v-${name}`)
  T.pid = (await ask(o, T)).pid
  return T
}
const contents = async (o, T) => {
  for (
    let i = 0;
    i < 4 && (await o.page.locator('[role=dialog]:visible, [role=alertdialog]:visible').count());
    i++
  ) {
    await o.page.keyboard.press('Escape')
    await sleep(300)
  }
  await o.page
    .locator(`[data-testid="sortable-tab"][data-tab-id="${T.tabId}"]`)
    .first()
    .click({ timeout: 90000 })
  await o.page
    .locator(`.terminal-pane-root[data-terminal-tab-id="${T.tabId}"] .xterm`)
    .first()
    .waitFor()
  await sleep(1200)
  return until(
    'a readable terminal',
    async () => {
      const d = await texts(o.page, T.tabId)
      return d?.length && d
    },
    30000,
    500
  )
}
/** Prepares the new app's service copy with the app's own steps, but without its 20 s limit. */
const seed = (ud) => prepare(join(ud, 'daemon-host/macos'))
const tool = (c, a) =>
  new Promise((resolve) => {
    const p = spawn(c, a, { stdio: ['ignore', 'pipe', 'pipe'] }),
      r = { stdout: '', stderr: '' }
    for (const s of ['stdout', 'stderr']) {
      p[s].on('data', (d) => (r[s] += d))
    }
    p.on('error', (e) => resolve({ ...r, status: -1, stderr: e.message }))
    p.on('close', (status) => resolve({ ...r, status }))
  })
const prepare = async (root) => {
  const ms = {}
  const run = async (name, c, a) => {
    const t = Date.now(),
      r = await tool(c, a)
    ms[name] = Date.now() - t
    need(r.status === 0, `${name} ${r.stderr}`)
    return `${r.stdout}\n${r.stderr}`
  }
  const source = join(L.APP, 'Contents/Helpers/Orca Agents.app')
  const hash = /^CDHash=([0-9a-f]+)$/m.exec(
    await run('cdhash', '/usr/bin/codesign', ['-dvvv', source])
  )[1]
  const dir = join(root, `terminal-host-${hash}`, 'app.noindex')
  need(!fs.existsSync(dir), 'the copy exists already')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const copy = join(dir, 'Orca Agents.app')
  await run('copy', '/bin/cp', ['-Rc', source, copy])
  const wanted = /^designated => (.*)$/m.exec(
    await run('requirement', '/usr/bin/codesign', ['--display', '-r-', L.APP])
  )[1]
  await run('verify', '/usr/bin/codesign', ['--verify', '--strict', '-R', `=${wanted}`, copy])
  return ms
}
const services = (ud) =>
  L.procs().filter((p) => /daemon-entry/.test(p.cmd ?? '') && (p.cmd ?? '').includes(ud))
/** What this start said about the running service. */
const decision = (log) => ({
  took: /Live handover completed \((\d+) session[^)]*\)/.exec(log)?.[0] ?? null,
  kept: [
    ...log.matchAll(/Keeping the running terminal daemon: cannot take over in place \((.*)\)$/gm)
  ].map((m) => m[1]),
  notes: [
    ...new Set(
      [...log.matchAll(/^\[daemon\] (?!Keeping|Live handover).{0,200}/gm)].map((m) => m[0])
    )
  ].slice(0, 12),
  waits: [...log.matchAll(/host copy (?:not )?ready for a takeover after (\d+) ms/g)].map(
    (m) => +m[1]
  ),
  attempt: [...log.matchAll(/beside the running one took (\d+) ms/g)].map((m) => +m[1]),
  asked: [
    ...log.matchAll(/^\[daemon\] ((?:launchctl|plutil)[\w ]*) took (\d+) ms(, no answer)?/gm)
  ].map((m) => `${m[1]} ${m[2]}${m[3] ?? ''}`),
  fallback: [...log.matchAll(/terminal host fallback reason=([\w-]+)/g)].map((m) => m[1])
})
/** In the app's main process, from its first moment: when it stood still, its macOS tools and what it said about the service. */
const watch = (_electron, names) => {
  const lab = (globalThis.__lab = { still: [], tools: [], said: [] })
  const wanted = new RegExp(`(^|/)(${names})$`)
  let last = Date.now()
  setInterval(() => {
    const now = Date.now()
    if (now - last > 100) {
      lab.still.push([last, now - last])
    }
    last = now
  }, 20).unref()
  process
    .getBuiltinModule('node:diagnostics_channel')
    .subscribe('child_process', ({ process: p }) => {
      const t = Date.now()
      p.once('exit', (code, signal) => {
        const [c, a] = p.spawnargs ?? []
        if (wanted.test(c ?? '')) {
          lab.tools.push([c.split('/').at(-1), a, t, Date.now() - t, code, signal])
        }
      })
    })
  // The app starts most tools on a worker thread, which that channel does not see: read its messages.
  const { Worker } = process.getBuiltinModule('node:worker_threads')
  const post = Worker.prototype.postMessage
  const heard = new WeakSet()
  Worker.prototype.postMessage = function (m, ...rest) {
    if (m?.type === 'spawn' && wanted.test(m.spec?.program ?? '')) {
      const call = [
        m.spec.program.split('/').at(-1),
        m.spec.args?.[0],
        Date.now(),
        null,
        null,
        null
      ]
      lab.tools.push(call)
      ;(this.__labCalls ??= new Map()).set(m.id, call)
      if (!heard.has(this)) {
        heard.add(this)
        this.on('message', (e) => {
          const c = this.__labCalls.get(e?.id)
          if (c && e.type === 'spawn') {
            c[6] = e.pid
          }
          if (c && (e.type === 'exit' || e.type === 'spawn-error')) {
            c[3] = Date.now() - c[2]
            c[4] = e.code
            c[5] = e.signal
          }
        })
      }
    }
    return post.call(this, m, ...rest)
  }
  const warn = console.warn
  console.warn = (...a) => {
    if (String(a[0]).startsWith('[daemon]')) {
      lab.said.push([Date.now(), String(a[0]).slice(0, 160)])
    }
    warn.apply(console, a)
  }
}
/** How long the main process stood still during each look at the copy, and every slow tool. */
const seen = (lab) => ({
  looks: lab.said.flatMap(([at, s]) => {
    const ms = +(
      /host copy (?:not )?ready for a takeover after (\d+) ms/.exec(s)?.[1] ?? Number.NaN
    )
    return Number.isNaN(ms)
      ? []
      : [
          {
            ms,
            still: lab.still.reduce(
              (n, [t, d]) => n + Math.max(0, Math.min(t + d, at) - Math.max(t, at - ms)),
              0
            )
          }
        ]
  }),
  // Every call, slow or not; polls while the new service starts are summed up.
  calls: lab.tools
    .toSorted((x, y) => x[2] - y[2])
    .map(([c, a, at, ms, code, sig, pid]) => [
      `${c} ${a}`,
      at - lab.tools.reduce((n, t) => Math.min(n, t[2]), Infinity),
      ms,
      sig ?? code,
      ...(pid ? [pid] : [])
    ]),
  // From the first question to launchd until the app gives up; also for builds that do not log it.
  tried: ((from, to) => (from && to ? to[0] - from[2] : null))(
    lab.tools.find((t) => t[0] === 'launchctl' && t[1] === 'print'),
    lab.said.find((x) => x[1].includes('terminal host fallback reason='))
  ),
  tools: lab.tools.length,
  longest: Math.max(0, ...lab.still.map((x) => x[1]))
})
async function session(kind) {
  const [first, second] = {
    control: [OLD, OLD],
    upgrade: [OLD, NEW],
    reverse: [NEW, OLD],
    main: [OLD, MAIN],
    mainrev: [MAIN, OLD],
    pub: [OLD, LATEST],
    pubbusy: [OLD, LATEST],
    mainup: [OLD, MAINUP],
    mainupbusy: [OLD, MAINUP],
    controlbusy: [OLD, OLD],
    fixup: [OLD, TAKE],
    fixupbusy: [OLD, TAKE],
    fixself: [TAKE, TAKE2],
    fixselfbusy: [TAKE, TAKE2]
  }[kind]
  const isFix = kind.startsWith('fix'),
    isBusy = kind.endsWith('busy'),
    load = []
  const id = `${round}-t-${kind}`,
    n = { opens: [], first, second },
    r = { id, kind, round: +round, os: `${process.platform}-${process.arch}`, steps: [], notes: n }
  const o = new Orca(L.newProfile(id)),
    T = {}
  o.onLaunch = () => o.app.evaluate(watch, process.env.LABTOOLS ?? 'launchctl|plutil|codesign')
  const step = async (name, f, fatal) => {
    const t = Date.now()
    try {
      const v = await Promise.race([
        f(),
        sleep(600000).then(() => need(false, 'no end after 10 minutes'))
      ])
      r.steps.push({ name, ok: true, ms: Date.now() - t })
      say('PASS', id, name, j(v ?? '', 1400))
      return v
    } catch (e) {
      r.steps.push({ name, ok: false, error: String(e.message ?? e).slice(0, 1200) })
      say('FAIL', id, name, String(e.stack ?? e).slice(0, 1800))
      await o.shot(`${id}-${name.replace(/\W+/g, '-').slice(0, 40)}`)
      if (fatal) {
        throw e
      }
    }
  }
  const base = new Set(L.procs().map((p) => p.pid))
  const ours = () => L.procs().filter((p) => !base.has(p.pid) && L.isOurs(p, o.ud))
  const sameShells = async () => {
    const bad = []
    for (const k of ['a', 'b']) {
      const x = await ask(o, T[k])
      if (x.pid !== T[k].pid || x.v !== `v-${k}`) {
        bad.push(`${k} was ${T[k].pid}, is ${j(x)}`)
      }
    }
    for (const k of ['p', 'm', ...(T.f ? ['f'] : [])]) {
      if (!alive(T[k].pid) || !alive(T[k].gen)) {
        bad.push(
          `${k} shell ${T[k].pid} alive ${alive(T[k].pid)}, its program ${T[k].gen} alive ${alive(T[k].gen)}`
        )
      }
    }
    need(!bad.length, bad.join('; '))
  }
  /** Reads the running terminals; the slow one must reach back to before the app was closed. */
  const noGap = async (at, tag, ended) => {
    const out = {}
    // The one that must reach back to the quit goes first.
    for (const [k, name, t] of [
      ['p', 'paced', 'P'],
      ['m', 'mid', 'M']
    ]) {
      const goal = count(join(o.x, `${name}.at`))
      const d = await until(
        `${name} catches up`,
        async () => {
          const x = await contents(o, T[k])
          return lines(x, t).last >= goal && x
        },
        60000,
        500
      )
      fs.writeFileSync(join(OUT, `${id}-${tag}-${name}.txt`), d.join('\n'))
      out[name] = { ...lines(d, t), atQuit: at[name] }
      out[name].covers = out[name].first <= at[name]
      if (ended) {
        out[name].written = JSON.parse(text(join(o.x, `${name}.last`))).n
      }
    }
    need(!out.mid.missing && !out.paced.missing && out.paced.covers, j(out))
    need(!ended || Object.values(out).every((x) => x.last === x.written), j(out))
    return out
  }
  try {
    await step(
      `${first} set up, terminals at work`,
      async () => {
        n.install1 = L.install(first)
        await o.open()
        need(o.version === first, `version ${o.version}`)
        await sleep(3000)
        for (const k of ['a', 'b', 'p', 'm']) {
          T[k] = await make(o, k)
        }
        await send(o, T.a, `clear; ${cmd(process.execPath, gen, 'fixed', o.x)}`)
        await send(o, T.p, cmd(process.execPath, gen, 'paced', o.x))
        await send(o, T.m, cmd(process.execPath, gen, 'mid', o.x))
        await until(
          'both write',
          () => count(join(o.x, 'paced.at')) > 60 && count(join(o.x, 'mid.at')) > 300,
          60000
        )
        if (isBusy && process.arch === 'arm64') {
          T.f = await make(o, 'f')
          await send(o, T.f, cmd(process.execPath, gen, 'flood', o.x))
          await until('the flood writes', () => count(join(o.x, 'flood.at')) > 1000, 60000)
          T.f.gen = +text(join(o.x, 'flood.pid'))
        }
        T.p.gen = +text(join(o.x, 'paced.pid'))
        T.m.gen = +text(join(o.x, 'mid.pid'))
        n.service1 = services(o.ud).map((p) => ({
          pid: p.pid,
          ppid: p.ppid,
          cmd: L.kindOf(p, o.ud)
        }))
        n.daemons1 = o.daemons()
        n.first = decision(o.log)
        need(n.daemons1.length === 1 && n.daemons1[0].app === first, j([n.daemons1, n.service1]))
        return { service: n.service1, first: n.first }
      },
      true
    )
    const original = n.daemons1[0].pid
    let took = false
    for (let i = 1; i <= MAX_OPENS + 1; i++) {
      const settled = took || i > MAX_OPENS
      const e = { i }
      n.opens.push(e)
      const at = {}
      await step(
        `open ${i} of ${second}`,
        async () => {
          e.before = o.daemons()[0]
          at.paced = count(join(o.x, 'paced.at'))
          at.mid = count(join(o.x, 'mid.at'))
          const q = await o.quit()
          need(!q.forced, `the app did not quit ${j(q)}`)
          if (i === 1) {
            e.install = L.install(second)
          }
          if (i === 1 && process.env.SEED === '1') {
            e.seed = await seed(o.ud)
          }
          if (i === 1 && isBusy && process.arch !== 'arm64') {
            // The hosted Intel Mac can't start the app beside a flood; two of its four processors are kept busy instead.
            load.push(...[1, 2].map(() => spawn('/usr/bin/yes', [], { stdio: 'ignore' })))
          }
          await sleep(1500)
          const mark = (e.mark = o.log.length)
          await o.open()
          need(o.version === second, `version ${o.version}`)
          e.ready = o.readyMs
          // The numbered terminal opened last is on screen: when do its lines show again?
          e.drawn = await until(
            'the terminal shows its lines',
            async () =>
              /[MPF]\d+#/.test(
                await o.page.locator('.xterm-rows').evaluateAll((a) =>
                  a
                    .filter((x) => x.checkVisibility())
                    .map((x) => x.innerText)
                    .join('\n')
                )
              ) && Date.now() - o.openedAt,
            90000,
            100
          ).catch((x) => x.message)
          const said = () => {
            const d = decision(o.log.slice(mark))
            return (d.took || d.kept.length) && d
          }
          await until('its decision', said, 45000, 250).catch(() => {})
          e.waited = Date.now() - o.openedAt
          await sleep(3000)
          e.said = decision(o.log.slice(mark))
          e.main = await o.app.evaluate(() => globalThis.__lab).then(seen, (x) => x.message)
          await until(
            'one service',
            () => o.daemons().length === 1 && services(o.ud).length === 1,
            30000
          ).catch(() => {})
          e.after = o.daemons()
          e.running = services(o.ud).map((p) => ({
            pid: p.pid,
            ppid: p.ppid,
            cmd: L.kindOf(p, o.ud)
          }))
          return e
        },
        true
      )
      await step(`open ${i}: the service was taken over or kept for a stated reason`, async () => {
        need(
          e.after.length === 1 && e.running.length === 1 && e.after[0].pid === e.running[0].pid,
          j(e)
        )
        const now = e.after[0]
        if (e.said.took) {
          need(now.pid !== e.before.pid && now.app === second && !alive(e.before.pid), j(e))
        } else {
          need(now.pid === e.before.pid && now.app === e.before.app, j(e))
          need(now.app === second || e.said.kept.length, `kept without a stated reason ${j(e)}`)
        }
        return { from: e.before, to: now, said: e.said }
      })
      took ||= !!e.said.took
      await step(`open ${i}: every shell has the same PID`, sameShells)
      await step(`open ${i}: no line is missing`, async () => (e.lines = await noGap(at, i)))
      // After a takeover the app is opened once more; a control needs no second try.
      if (settled || (first === second && i === 2)) {
        break
      }
      if (isFix && !took) {
        await step(`open ${i}: the copy gets ready while the app is open`, async () => {
          await until(
            'the copy',
            () => /copy is checked and ready for a takeover/.test(o.log.slice(e.mark)),
            240000
          )
          return (e.copyReadyBy = Date.now() - o.openedAt)
        })
        if (isBusy && !n.besideLoad) {
          await step(`open ${i}: the same check from outside the app, same load`, async () => {
            n.besideLoad = { at: Date.now() }
            return Object.assign(n.besideLoad, await prepare(join(L.LAB, `beside-${id}`)), {
              end: Date.now()
            })
          })
        }
      }
    }
    n.took = took
    n.tookAt = n.opens.find((e) => e.said?.took)?.i ?? null
    load.forEach((p) => p.kill('SIGKILL'))
    n.original = { pid: original, alive: alive(original) }
    await step('the earlier contents are there', async () => {
      const f = (await contents(o, T.a))
        .map((l) => /^fixed (\d+) 日本 café$/.exec(l)?.[1])
        .filter(Boolean)
        .map(Number)
      need(f.length === 300 && f.every((v, i) => v === i + 1), `${f.length} of 300`)
      // This terminal stands still, so the quick reader and the one that looks at every cell must agree.
      const slow = (await dump(o.page)).lines.map((l) => l[0])
      need(j(slow, 1e7) === j(await texts(o.page, T.a.tabId), 1e7), 'the two readers differ')
    })
    await step('a new terminal', async () => {
      T.n = await make(o, 'n')
      const x = await ask(o, T.n)
      need(x.pid === T.n.pid && x.v === 'v-n', j(x))
    })
    await step('the last lines are there', async () => {
      const at = { paced: count(join(o.x, 'paced.at')), mid: count(join(o.x, 'mid.at')) }
      for (const k of ['paced', 'mid', ...(T.f ? ['flood'] : [])]) {
        fs.writeFileSync(join(o.x, `${k}.stop`), '')
        await until(`${k} ends`, () => text(join(o.x, `${k}.last`)), 60000)
      }
      await sleep(2000)
      return noGap(at, 'end', true)
    })
    await step('closing the terminals ends their shells', async () => {
      const shells = Object.values(T).map((t) => t.pid)
      for (const t of Object.values(T)) {
        await o.rpc('terminal.close', { terminal: await handle(o, t) }, 60000)
      }
      await until('the shells end', () => !shells.some(alive), 60000).catch((e) => {
        throw new Error(`${e.message} alive ${shells.filter(alive)}`)
      })
    })
    await step('the app quits', async () => {
      const q = await o.quit()
      need(!q.forced, j(q))
    })
    await step('at most one service is left', async () => {
      await sleep(30000)
      const all = ours()
      n.leftFull = all.map((p) => `${p.pid} ${p.ppid} ${L.kindOf(p, o.ud)}`)
      n.left = all.map(L.nameOf).sort()
      need(services(o.ud).length <= 1 && (!took || !alive(original)), j(n.leftFull))
      return n.left
    })
    if (first !== second) {
      // The same steps with nothing else running, to see which one uses the time.
      n.alone = await prepare(join(L.LAB, `alone-${id}`))
      say('NOTE', id, 'preparation alone, ms', j(n.alone))
    }
  } catch (e) {
    r.stopped = String(e.message ?? e).slice(0, 400)
  } finally {
    load.forEach((p) => p.kill('SIGKILL'))
    fs.writeFileSync(join(OUT, `${id}-app.log`), o.log.slice(-3e6))
    try {
      o.destroy()
      for (const p of Object.values(T).flatMap((t) => [t.pid, t.gen])) {
        L.kill(p)
      }
    } catch (e) {
      say('destroy', e.message)
    }
    fs.writeFileSync(join(OUT, `${id}.json`), JSON.stringify(r, null, 1))
    await sleep(2000)
  }
  say(
    'SESSION',
    id,
    r.steps.filter((s) => s.ok).length,
    'of',
    r.steps.length,
    'took over',
    n.took,
    r.stopped ?? ''
  )
}
for (const k of kinds) {
  await session(k)
}
process.exit(0)
