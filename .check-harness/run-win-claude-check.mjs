import { createRequire } from 'node:module'
import crypto from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HARNESS_DIR = path.dirname(fileURLToPath(import.meta.url))
const BUILD_LABEL = process.env.CHECK_BUILD_LABEL || 'unknown'
const RUN_6C = process.env.CHECK_RUN_6C === '1'
const TRIES = Number(process.env.CHECK_CLAUDE_TRIES || '5')
const ELECTRON_BIN = process.env.CHECK_ELECTRON_BIN
const TERM_HOST_BIN = process.env.CHECK_TERM_HOST_BIN || ''
const TERM_HOST_SHA = (process.env.CHECK_TERM_HOST_SHA || '').toLowerCase()
const BIN_DIR = process.env.CHECK_BIN_DIR
const WORK_DIR = process.env.CHECK_WORK_DIR
const OUT_DIR = process.env.CHECK_OUT_DIR
const NODE_BIN = process.env.CHECK_NODE_BIN || process.execPath

for (const [k, v] of [
  ['CHECK_ELECTRON_BIN', ELECTRON_BIN],
  ['CHECK_BIN_DIR', BIN_DIR],
  ['CHECK_WORK_DIR', WORK_DIR],
  ['CHECK_OUT_DIR', OUT_DIR]
]) {
  if (!v) throw new Error(`Missing required env ${k}`)
}

const require = createRequire(import.meta.url)
const { chromium } = require(path.join(WORK_DIR, 'node_modules', 'playwright-core'))

fs.mkdirSync(OUT_DIR, { recursive: true })
fs.mkdirSync(WORK_DIR, { recursive: true })

const DRIVER_LOG = path.join(OUT_DIR, 'driver.log')
function log(line) {
  const s = `[${new Date().toISOString()}] ${line}`
  console.log(s)
  try { fs.appendFileSync(DRIVER_LOG, `${s}\n`) } catch {}
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.unref()
    s.on('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => resolve(port))
    })
  })
}

function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')
}

function makeFakeJwt(payload) {
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url')
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${h}.${p}.sig`
}

function makeAgyTokenObj(tag, sub, refreshToken) {
  const nowSec = Math.floor(Date.now() / 1000)
  return {
    access_token: `ya29.synthetic-${tag}-g1`,
    refresh_token: refreshToken || `rt-acct-${tag}-g1`,
    token_type: 'Bearer',
    expires_in: 3600,
    expires_at: nowSec + 3600,
    id_token: makeFakeJwt({
      iss: 'https://accounts.google.com',
      sub,
      email: `acct-${tag}@example.invalid`,
      name: `Account ${tag.toUpperCase()}`,
      iat: nowSec,
      exp: nowSec + 3600
    }),
    scope: 'openid email profile',
    auth_method: 'consumer',
    unified: false
  }
}

function makeCodexJwt(email, provId, sub) {
  const nowSec = Math.floor(Date.now() / 1000)
  return makeFakeJwt({
    sub,
    email,
    email_verified: true,
    iat: nowSec,
    exp: nowSec + 86400,
    'https://api.openai.com/auth': { chatgpt_account_id: provId, chatgpt_plan_type: 'plus', chatgpt_user_id: sub, user_id: sub },
    'https://api.openai.com/profile': { email, email_verified: true }
  })
}

function runCredTool(args) {
  const tool = path.join(BIN_DIR, 'cred-tool.exe')
  return spawnSync(tool, args, { encoding: 'utf8', timeout: 8000 })
}

function clearWinCredMan() {
  for (const target of ['gemini:antigravity', 'gemini:antigravity-unified']) {
    runCredTool(['delete', target])
  }
}

function checkWinCredManClean() {
  const r = runCredTool(['check'])
  const st = (r.stdout || '').trim()
  return { os: 'win32', clean: st.includes('antigravity=ABSENT') && st.includes('antigravity-unified=ABSENT'), status: st }
}

function writeActiveAgyLogin(tokenObj) {
  const tmpFile = path.join(WORK_DIR, `cred-${Date.now()}-${Math.random().toString(36).slice(2)}.json`)
  fs.writeFileSync(tmpFile, JSON.stringify(tokenObj), 'utf8')
  try {
    const r = runCredTool(['write', 'gemini:antigravity', 'antigravity', tmpFile])
    if (r.status !== 0) throw new Error(`cred-tool write failed: ${r.stderr || r.stdout}`)
  } finally {
    try { fs.unlinkSync(tmpFile) } catch {}
  }
}

function readActiveAgyLogin() {
  const r = runCredTool(['read', 'gemini:antigravity'])
  if (r.status !== 0 || !r.stdout?.trim()) return { present: false, tag: null, refreshToken: null }
  try {
    const t = JSON.parse(r.stdout.trim())
    const rt = String(t.refresh_token || '')
    const m = /^rt-acct-([a-z])-/i.exec(rt)
    return { present: true, tag: m ? m[1].toLowerCase() : 'unknown', refreshToken: rt }
  } catch {
    return { present: true, tag: 'parse-error', refreshToken: null }
  }
}

function inspectLiveTerminalHost(userDataDir) {
  const live = []
  const escaped = userDataDir.replaceAll("'", "''")
  const psCmd = `for ($i = 0; $i -lt 4; $i++) { $p = @(Get-CimInstance Win32_Process -Filter "Name='orca-terminal-host.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf('${escaped}', [System.StringComparison]::OrdinalIgnoreCase) -ge 0 } | Select-Object ProcessId,ParentProcessId,ExecutablePath,CommandLine); if ($p.Count -gt 0) { $p | ConvertTo-Json -Compress; break }; Start-Sleep -Milliseconds 500 }`
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd], { encoding: 'utf8', timeout: 25_000 })
  const raw = (r.stdout || '').trim()
  if (raw) {
    try {
      const parsed = JSON.parse(raw)
      const arr = Array.isArray(parsed) ? parsed : [parsed]
      for (const p of arr) {
        if (!p?.ProcessId) continue
        const execPath = p.ExecutablePath || ''
        const sha = execPath && fs.existsSync(execPath) ? sha256File(execPath) : null
        live.push({ pid: Number(p.ProcessId), ppid: Number(p.ParentProcessId || 0), execPath, sha256: sha, cmd: String(p.CommandLine || '').slice(0, 220) })
      }
    } catch {}
  }
  return {
    expectedBin: TERM_HOST_BIN,
    expectedSha256: TERM_HOST_SHA,
    live,
    verified: live.length > 0 && live.every((p) => p.sha256 && p.sha256.toLowerCase() === TERM_HOST_SHA)
  }
}

function inspectClaudeWindowsProcesses(runDir) {
  const escaped = runDir.replaceAll("'", "''")
  const psCmd = `$all = @(Get-CimInstance Win32_Process | Where-Object { ($_.Name -match 'claude|pwsh|conhost|OpenConsole') -and ($_.CommandLine -and $_.CommandLine.IndexOf('${escaped}', [System.StringComparison]::OrdinalIgnoreCase) -ge 0 -or $_.Name -match 'claude') } | Select-Object ProcessId,ParentProcessId,Name,ExecutablePath,CommandLine); if ($all.Count -gt 0) { $all | ConvertTo-Json -Compress } else { '[]' }`
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd], { encoding: 'utf8', timeout: 15_000 })
  const raw = (r.stdout || '').trim()
  try {
    const parsed = JSON.parse(raw || '[]')
    const arr = Array.isArray(parsed) ? parsed : [parsed]
    return arr.map((p) => ({
      pid: Number(p.ProcessId || 0),
      ppid: Number(p.ParentProcessId || 0),
      name: String(p.Name || ''),
      exe: String(p.ExecutablePath || ''),
      cmd: String(p.CommandLine || '').slice(0, 220)
    }))
  } catch {
    return []
  }
}

class WinAppCase {
  constructor(caseId, opts = {}) {
    this.caseId = caseId
    this.opts = opts
    this.runDir = path.join(WORK_DIR, 'cases', `${caseId}-${Date.now().toString(36)}`)
    fs.mkdirSync(this.runDir, { recursive: true })
    this.runDir = fs.realpathSync(this.runDir)
    this.homeDir = path.join(this.runDir, 'home')
    this.userData = path.join(this.runDir, 'userData')
    this.repoDir = path.join(this.runDir, 'repo')
    this.wsDir = path.join(this.runDir, 'workspaces')
    this.tmpDir = path.join(this.runDir, 'tmp')
    this.emptyGitConfig = path.join(this.runDir, 'empty.gitconfig')
    this.agyLogPath = path.join(this.runDir, 'agy-events.jsonl')
    this.codexLogPath = path.join(this.runDir, 'codex-events.jsonl')
    this.claudeLogPath = path.join(this.runDir, 'claude-events.jsonl')
    this.scenarioPath = path.join(this.runDir, 'agy-scenario.json')
    this.appLogPath = path.join(this.runDir, 'app.log')
    this.sinkLogPath = path.join(this.runDir, 'sink.log')
    this.child = null
    this.browser = null
    this.page = null
    this.sinkProc = null
    this.bootCount = 0

    for (const d of [
      this.userData,
      this.repoDir,
      this.wsDir,
      this.tmpDir,
      this.homeDir,
      path.join(this.homeDir, '.config'),
      path.join(this.homeDir, '.local', 'share'),
      path.join(this.homeDir, '.local', 'state'),
      path.join(this.homeDir, '.cache'),
      path.join(this.homeDir, '.gemini', 'antigravity-cli'),
      path.join(this.homeDir, '.codex'),
      path.join(this.homeDir, '.claude'),
      path.join(this.homeDir, 'AppData', 'Roaming'),
      path.join(this.homeDir, 'AppData', 'Local')
    ]) {
      fs.mkdirSync(d, { recursive: true })
    }
    fs.writeFileSync(this.emptyGitConfig, '[user]\n\tname = Test\n\temail = test@example.invalid\n')

    const gitEnv = { ...process.env, HOME: this.homeDir, USERPROFILE: this.homeDir, GIT_CONFIG_GLOBAL: this.emptyGitConfig, GIT_CONFIG_NOSYSTEM: '1' }
    spawnSync('git', ['init', '-b', 'main'], { cwd: this.repoDir, env: gitEnv })
    fs.writeFileSync(path.join(this.repoDir, 'README.md'), '# sample\n')
    spawnSync('git', ['add', 'README.md'], { cwd: this.repoDir, env: gitEnv })
    spawnSync('git', ['commit', '-m', 'init'], { cwd: this.repoDir, env: gitEnv })

    this.writeInitialOrcaData()
  }

  writeInitialOrcaData() {
    const repoId = 'repo-sample'
    const repoNorm = this.repoDir.replaceAll('\\', '/')
    this.worktreeId = `${repoId}::${repoNorm}`
    const now = Date.now()

    const codexManagedAccounts = []
    if (this.opts.seedCodex) {
      const codexCfg = 'cli_auth_credentials_store = "file"\n'
      fs.writeFileSync(path.join(this.homeDir, '.codex', 'config.toml'), codexCfg)
      for (const [i, d] of [
        { tag: 'a', id: 'codex-acct-a', email: 'codex-a@example.invalid', provId: 'acct_fake_a', label: 'Codex Account A' },
        { tag: 'b', id: 'codex-acct-b', email: 'codex-b@example.invalid', provId: 'acct_fake_b', label: 'Codex Account B' }
      ].entries()) {
        const managedHomePath = path.join(this.userData, 'codex-accounts', d.id, 'home')
        fs.mkdirSync(managedHomePath, { recursive: true })
        fs.writeFileSync(path.join(managedHomePath, 'config.toml'), codexCfg)
        fs.writeFileSync(
          path.join(managedHomePath, 'auth.json'),
          JSON.stringify(
            {
              auth_mode: 'chatgpt',
              OPENAI_API_KEY: null,
              tokens: {
                id_token: makeCodexJwt(d.email, d.provId, `user_${d.id}`),
                access_token: `access_fake_${d.tag}`,
                refresh_token: `refresh_fake_${d.tag}`,
                account_id: d.provId
              },
              last_refresh: new Date(now).toISOString()
            },
            null,
            2
          )
        )
        codexManagedAccounts.push({
          id: d.id,
          email: d.email,
          displayName: d.label,
          managedHomePath,
          managedHomeRuntime: 'host',
          providerAccountId: d.provId,
          workspaceAccountId: d.provId,
          workspaceLabel: 'Plus',
          chatgptUser: { id: `user_${d.id}`, email: d.email, lastAuthenticatedAt: now - 60_000 },
          createdAt: now - 120_000 + i,
          updatedAt: now - 120_000 + i,
          lastAuthenticatedAt: now - 120_000 + i
        })
      }
    }

    const claudeManagedAccounts = []
    if (this.opts.seedClaude) {
      const claudeBaseSettings = { skipDangerousModePermissionPrompt: true }
      fs.writeFileSync(path.join(this.homeDir, '.claude', 'settings.json'), JSON.stringify(claudeBaseSettings, null, 2))
      fs.writeFileSync(
        path.join(this.homeDir, '.claude.json'),
        JSON.stringify(
          {
            hasCompletedOnboarding: true,
            bypassPermissionsModeAccepted: true,
            projects: {
              [this.repoDir]: { allowedTools: [], hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true }
            }
          },
          null,
          2
        )
      )
      for (const [i, d] of [
        { tag: 'a', id: 'claude-acct-a', email: 'claude-a@example.invalid', label: 'Claude Account A' },
        { tag: 'b', id: 'claude-acct-b', email: 'claude-b@example.invalid', label: 'Claude Account B' }
      ].entries()) {
        const managedAuthPath = path.join(this.userData, 'claude-profiles', d.id, 'home')
        fs.mkdirSync(managedAuthPath, { recursive: true })
        const hexTag = Buffer.from(`chk-${d.tag}`).toString('hex').padStart(12, '0').slice(-12)
        const accountUuid = `00000000-0000-4000-8000-${hexTag}`
        const orgUuid = `00000000-0000-4000-9000-${hexTag}`
        fs.writeFileSync(
          path.join(managedAuthPath, '.credentials.json'),
          JSON.stringify(
            {
              claudeAiOauth: {
                accessToken: `sk-ant-oat01-synthetic-oauth-${d.tag}`,
                refreshToken: `sk-ant-ort01-synthetic-refresh-${d.tag}`,
                expiresAt: now + 30 * 86400 * 1000,
                scopes: ['user:inference', 'user:profile', 'user:sessions:claude_code'],
                subscriptionType: 'max',
                rateLimitTier: 'default_claude_max_20x'
              }
            },
            null,
            2
          )
        )
        fs.writeFileSync(
          path.join(managedAuthPath, '.claude.json'),
          JSON.stringify(
            {
              oauthAccount: {
                accountUuid,
                emailAddress: d.email,
                organizationUuid: orgUuid,
                organizationName: `Org ${d.tag.toUpperCase()}`,
                organizationRole: 'admin',
                billingType: 'stripe_subscription',
                displayName: d.label
              },
              hasCompletedOnboarding: true,
              bypassPermissionsModeAccepted: true,
              projects: {
                [this.repoDir]: { allowedTools: [], hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true }
              }
            },
            null,
            2
          )
        )
        fs.writeFileSync(path.join(managedAuthPath, 'settings.json'), JSON.stringify(claudeBaseSettings, null, 2))
        claudeManagedAccounts.push({
          id: d.id,
          email: d.email,
          displayName: d.label,
          managedAuthPath: '',
          managedAuthRuntime: 'host',
          authMethod: 'subscription-oauth',
          organizationUuid: orgUuid,
          organizationName: `Org ${d.tag.toUpperCase()}`,
          createdAt: now - 120_000 + i,
          updatedAt: now - 120_000 + i,
          lastAuthenticatedAt: now - 120_000 + i
        })
      }
    }

    const settings = {
      workspaceDir: this.wsDir,
      machineName: 'Windows Desktop Check',
      agentDefaultSurface: 'terminal',
      agentStatusHooksEnabled: true,
      claudeOAuthUsageEnabled: false,
      codexShareHistoryAcrossAccounts: true,
      automaticAccountSwitching: true,
      nativeChatAutoContinueAfterUsageLimit: true,
      nativeChatAutoContinueAfterUsageLimitDefaultedOn: true,
      antigravityAccountSwitchRunningSessions: 'restart',
      claudeAccountSwitchRunningSessions: 'ask',
      statusBarUsageMode: 'verbose',
      usagePercentageDisplay: 'used',
      automaticUpdateMode: 'off',
      automaticUpdates: false,
      checkAgentCliUpdates: false,
      nativeChatProviders: { claude: false, codex: false, antigravity: false },
      agentCmdOverrides: {
        antigravity: path.join(BIN_DIR, 'agy.exe'),
        codex: path.join(BIN_DIR, 'codex.exe'),
        claude: path.join(BIN_DIR, 'claude.exe')
      },
      telemetry: { optedIn: false, installId: '00000000-0000-4000-8000-000000000000', existedBeforeTelemetryRelease: false },
      automaticAccountSwitchFloors: { codex: now - 60_000, claude: now - 60_000, antigravity: now - 60_000 },
      codexManagedAccounts,
      ...(this.opts.seedCodex
        ? { activeCodexManagedAccountId: 'codex-acct-a', activeCodexManagedAccountIdsByRuntime: { host: 'codex-acct-a', wsl: {} } }
        : {}),
      claudeManagedAccounts,
      ...(this.opts.seedClaude
        ? { activeClaudeManagedAccountId: 'claude-acct-a', activeClaudeManagedAccountIdsByRuntime: { host: 'claude-acct-a', wsl: {} } }
        : {}),
      providerAccountOrder: {
        codex: codexManagedAccounts.map((a) => a.id),
        claude: claudeManagedAccounts.map((a) => a.id)
      }
    }

    const orcaData = {
      schemaVersion: 2,
      repos: [
        {
          id: repoId,
          path: repoNorm,
          displayName: 'sample-repo',
          badgeColor: '#14b8a6',
          addedAt: now - 10_000,
          kind: 'git',
          agentWorkspaceTrust: 'pre-trust'
        }
      ],
      settings,
      ui: {
        activeWorktreeId: this.worktreeId,
        activeRepoId: repoId,
        contextualToursAutoEligible: false,
        usagePercentageDisplayChangeNoticeDismissed: true,
        starNagCompleted: true
      },
      onboarding: { flowVersion: 4, closedAt: now - 5_000, completedAt: now - 5_000 }
    }
    fs.writeFileSync(path.join(this.userData, 'orca-data.json'), JSON.stringify(orcaData, null, 2))
  }

  writeScenario(obj) {
    fs.writeFileSync(this.scenarioPath, JSON.stringify(obj, null, 2))
  }

  readJsonl(filePath) {
    if (!fs.existsSync(filePath)) return []
    return fs
      .readFileSync(filePath, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try { return JSON.parse(l) } catch { return null }
      })
      .filter(Boolean)
  }

  async waitLogEvent(filePath, pred, timeoutMs = 25_000, fromIdx = 0, desc = 'event') {
    const dead = Date.now() + timeoutMs
    while (Date.now() < dead) {
      const evs = this.readJsonl(filePath)
      for (let i = fromIdx; i < evs.length; i++) {
        if (pred(evs[i])) return { hit: evs[i], index: i, events: evs }
      }
      await sleep(100)
    }
    const evs = this.readJsonl(filePath)
    throw new Error(`Timed out waiting for ${desc} (events=${evs.length}, tail=${JSON.stringify(evs.slice(-4))})`)
  }

  async startInfraOnce() {
    if (!this.sinkProc) {
      this.sinkPort = await freePort()
      this.sinkProc = spawn(NODE_BIN, [path.join(HARNESS_DIR, 'sink-proxy.mjs')], {
        env: { ...process.env, SINK_PORT: String(this.sinkPort), SINK_LOG: this.sinkLogPath },
        stdio: 'ignore'
      })
      await sleep(300)
    }
  }

  buildEnv() {
    const cleanPathParts = (process.env.PATH || '').split(';').filter((p) => p && !/\\(agy|codex|claude)\\?/i.test(p))
    const drive = path.parse(this.homeDir).root.slice(0, 2)
    const env = {
      ...process.env,
      HOME: this.homeDir,
      USERPROFILE: this.homeDir,
      HOMEDRIVE: drive,
      HOMEPATH: this.homeDir.slice(2),
      APPDATA: path.join(this.homeDir, 'AppData', 'Roaming'),
      LOCALAPPDATA: path.join(this.homeDir, 'AppData', 'Local'),
      XDG_CONFIG_HOME: path.join(this.homeDir, '.config'),
      XDG_DATA_HOME: path.join(this.homeDir, '.local', 'share'),
      XDG_STATE_HOME: path.join(this.homeDir, '.local', 'state'),
      XDG_CACHE_HOME: path.join(this.homeDir, '.cache'),
      CODEX_HOME: path.join(this.homeDir, '.codex'),
      CLAUDE_CONFIG_DIR: path.join(this.homeDir, '.claude'),
      TEMP: this.tmpDir,
      TMP: this.tmpDir,
      TMPDIR: this.tmpDir,
      ORCA_BACKGROUND_LAUNCH: '1',
      ORCA_E2E_USER_DATA_DIR: this.userData,
      ORCA_E2E_HOME_DIR: this.homeDir,
      CHECK_AGY_RUN_DIR: this.runDir,
      CHECK_AGY_LOG: this.agyLogPath,
      CHECK_CODEX_LOG: this.codexLogPath,
      CHECK_CLAUDE_LOG: this.claudeLogPath,
      CHECK_AGY_SCENARIO: this.scenarioPath,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      DISABLE_AUTOUPDATER: '1',
      DO_NOT_TRACK: '1',
      HTTP_PROXY: `http://127.0.0.1:${this.sinkPort}`,
      HTTPS_PROXY: `http://127.0.0.1:${this.sinkPort}`,
      ALL_PROXY: `http://127.0.0.1:${this.sinkPort}`,
      NO_PROXY: '127.0.0.1,localhost',
      GIT_CONFIG_GLOBAL: this.emptyGitConfig,
      GIT_CONFIG_NOSYSTEM: '1',
      PATH: [BIN_DIR, ...cleanPathParts].join(';')
    }
    if (process.env.PSModuleAnalysisCachePath) {
      env.PSModuleAnalysisCachePath = process.env.PSModuleAnalysisCachePath
    }
    delete env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE
    for (const k of Object.keys(env)) {
      if (/^(ANTHROPIC_|OPENAI_|GOOGLE_|GEMINI_|ELECTRON_RUN_AS_NODE$|ORCA_CODEX_HOME$)/i.test(k)) {
        delete env[k]
      }
    }
    return env
  }

  async launch() {
    this.bootCount += 1
    await this.startInfraOnce()
    this.cdpPort = await freePort()
    const env = this.buildEnv()
    const args = [
      `--user-data-dir=${this.userData}`,
      `--remote-debugging-port=${this.cdpPort}`,
      '--remote-debugging-address=127.0.0.1',
      '--window-size=1280,800',
      '--disable-gpu'
    ]
    const logFd = fs.openSync(this.appLogPath, 'a')
    this.child = spawn(ELECTRON_BIN, args, { env, stdio: ['ignore', logFd, logFd] })
    fs.closeSync(logFd)
    this.child.on('exit', (code, sig) => log(`[${this.caseId}:b${this.bootCount}] app exit code=${code} sig=${sig}`))

    const dead = Date.now() + 45_000
    let cdpReady = false
    while (Date.now() < dead && !cdpReady) {
      if (this.child.exitCode !== null || this.child.signalCode) break
      try {
        const r = await fetch(`http://127.0.0.1:${this.cdpPort}/json/version`, { signal: AbortSignal.timeout(2000) })
        if (r.ok) cdpReady = true
      } catch {}
      if (!cdpReady) await sleep(250)
    }
    if (!cdpReady) {
      const tail = fs.existsSync(this.appLogPath) ? fs.readFileSync(this.appLogPath, 'utf8').slice(-2000) : ''
      throw new Error(`CDP not ready (${this.caseId}:b${this.bootCount}, exit=${this.child.exitCode}): ${tail}`)
    }

    this.browser = await chromium.connectOverCDP(`http://127.0.0.1:${this.cdpPort}`)
    let page = null
    const pDead = Date.now() + 30_000
    while (Date.now() < pDead && !page) {
      for (const ctx of this.browser.contexts()) {
        for (const p of ctx.pages()) {
          try {
            if (await p.evaluate(() => Boolean(window.api?.runtime?.call && window.api?.pty && window.api?.repos))) {
              page = p
              break
            }
          } catch {}
        }
        if (page) break
      }
      if (!page) await sleep(250)
    }
    if (!page) throw new Error(`Renderer page not ready (${this.caseId}:b${this.bootCount})`)
    this.page = page
    await page.setViewportSize({ width: 1280, height: 800 })
    await sleep(1200)
    await this.dismissPopups()
    await this.installToastObserver()
  }

  async installToastObserver() {
    await this.page.evaluate(() => {
      window.__chkToasts = []
      const seen = new Set()
      const scan = () => {
        for (const el of document.querySelectorAll('[data-sonner-toast], [role="dialog"], [role="alertdialog"]')) {
          const txt = (el.textContent || '').replace(/\s+/g, ' ').trim()
          if (!txt) continue
          const role = el.hasAttribute('data-sonner-toast') ? 'toast' : el.getAttribute('role') || 'ui'
          const key = `${role}:${txt}`
          if (!seen.has(key)) {
            seen.add(key)
            window.__chkToasts.push({ t: Date.now(), role, text: txt.slice(0, 260) })
          }
        }
      }
      scan()
      if (window.__chkToastObs) window.__chkToastObs.disconnect()
      window.__chkToastObs = new MutationObserver(scan)
      window.__chkToastObs.observe(document.body, { childList: true, subtree: true, characterData: true })
    })
  }

  async resetToastLog() {
    await this.page.evaluate(() => {
      window.__chkToasts = []
    })
  }

  async getToastLog() {
    return await this.page.evaluate(() => (window.__chkToasts || []).slice())
  }

  async getVisibleUiSnapshot() {
    return await this.page.evaluate(() => ({
      toasts: Array.from(document.querySelectorAll('[data-sonner-toast]')).map((el) => ({
        text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 240),
        buttons: Array.from(el.querySelectorAll('button')).map((b) => (b.textContent || '').trim())
      })),
      dialogs: Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"]')).map((el) => ({
        text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 240),
        buttons: Array.from(el.querySelectorAll('button')).map((b) => (b.textContent || '').trim())
      }))
    }))
  }

  async dismissPopups() {
    for (let r = 0; r < 3; r++) {
      const clicked = await this.page
        .evaluate(() => {
          let c = 0
          for (const b of document.querySelectorAll('button')) {
            const t = (b.textContent || '').trim()
            const rect = b.getBoundingClientRect()
            if (rect.width <= 0 || rect.height <= 0) continue
            if (/^(Keep Minimal|Stay in terminal|Got it|Dismiss|Skip|Not now|Maybe later|Later|No thanks|Skip tour)$/i.test(t)) {
              b.click()
              c++
            }
          }
          return c
        })
        .catch(() => 0)
      if (!clicked) break
      await sleep(200)
    }
  }

  async rpc(method, params = {}) {
    const resp = await this.page.evaluate((a) => window.api.runtime.call(a), { method, params })
    if (!resp || resp.ok === false) throw new Error(`RPC ${method} failed: ${JSON.stringify(resp)}`)
    return resp.result ?? resp.data ?? resp
  }

  async launchTerminalAgent(agent, initialPrompt = null) {
    const launch = await this.rpc('agent.launch', {
      agent,
      surface: 'terminal',
      target: { kind: 'existing', worktree: `path:${this.repoDir}` },
      ...(initialPrompt ? { prompt: { text: initialPrompt, delivery: 'submit' } } : {}),
      presentation: 'focused'
    })
    const paneKey = launch?.outcome?.paneKey ?? launch?.paneKey
    const dead = Date.now() + 25_000
    while (Date.now() < dead) {
      const ptys = (await this.page.evaluate(() => window.api.pty.listSessions())) || []
      const found = ptys.find((p) => (paneKey && p.paneKey === paneKey) || (!paneKey && p.worktreeId === this.worktreeId))
      if (found) return { ptyId: found.id, paneKey: found.paneKey || paneKey }
      await sleep(200)
    }
    throw new Error(`No PTY found for ${agent} launch`)
  }

  async ptyWrite(ptyId, data) {
    await this.page.evaluate(({ id, d }) => window.api.pty.write(id, d, 'driving'), { id: ptyId, d: data })
  }

  async getPtys() {
    return (await this.page.evaluate(() => window.api.pty.listSessions())) || []
  }

  async inspectPtyForeground(ptyId) {
    return await this.page.evaluate(async (id) => {
      const out = { ptyId: id }
      try { out.getForegroundProcess = await window.api.pty.getForegroundProcess(id) } catch (e) { out.getForegroundProcessErr = String(e) }
      try { out.inspectProcess = await window.api.pty.inspectProcess(id) } catch (e) { out.inspectProcessErr = String(e) }
      try { out.confirmForegroundProcess = await window.api.pty.confirmForegroundProcess(id) } catch (e) { out.confirmForegroundProcessErr = String(e) }
      return out
    }, ptyId)
  }

  async seedAgyAccounts() {
    const defs = [
      { tag: 'a', sub: '1001', name: 'Account A' },
      { tag: 'b', sub: '1002', name: 'Account B' },
      { tag: 'c', sub: '1003', name: 'Account C' }
    ]
    const ids = {}
    for (const d of defs) {
      writeActiveAgyLogin(makeAgyTokenObj(d.tag, d.sub))
      await sleep(150)
      const res = await this.rpc('accounts.antigravityAddCurrent', { runtime: 'host' })
      const added = (res?.accounts || []).find((a) => a.subject === d.sub) || res?.account
      if (!added?.id) throw new Error(`antigravityAddCurrent failed for ${d.tag}: ${JSON.stringify(res)}`)
      ids[d.tag] = added.id
      await this.rpc('accounts.antigravityRename', { target: { runtime: 'host' }, accountId: added.id, displayName: d.name })
    }
    await this.rpc('accounts.antigravityReorder', { target: { runtime: 'host' }, accountIds: defs.map((d) => ids[d.tag]) })
    for (const tag of ['b', 'c', 'a']) {
      await this.rpc('accounts.antigravitySelect', { target: { runtime: 'host' }, accountId: ids[tag], runningSessions: 'keep' })
      await sleep(250)
      await this.refreshActiveAgyUsage(ids[tag])
    }
    await this.rpc('accounts.antigravitySelect', { target: { runtime: 'host' }, accountId: ids.a, runningSessions: 'keep' })
    await sleep(300)
    return ids
  }

  async refreshActiveAgyUsage(accountId) {
    await this.page.evaluate(async () => {
      await window.api.rateLimits?.refreshAntigravity?.().catch(() => {})
    })
    const dead = Date.now() + 15_000
    while (Date.now() < dead) {
      const state = await this.page.evaluate(() => window.api.rateLimits.get())
      const entry = (state?.antigravityAccounts || []).find((a) => a.accountId === accountId)
      if (entry?.rateLimits?.status === 'ok') return entry
      await sleep(250)
    }
    return null
  }

  async closeAppForRestart() {
    let graceful = false
    if (this.page) {
      try {
        const cdp = await this.page.context().newCDPSession(this.page)
        await cdp.send('Browser.close').catch(() => {})
      } catch {}
    }
    if (this.browser) {
      try { await this.browser.close() } catch {}
      this.browser = null
      this.page = null
    }
    if (this.child && this.child.exitCode === null) {
      const dead = Date.now() + 15_000
      while (Date.now() < dead && this.child.exitCode === null) await sleep(150)
      if (this.child.exitCode === null) {
        spawnSync('taskkill', ['/PID', String(this.child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 5000 })
      } else {
        graceful = true
      }
    } else if (this.child) {
      graceful = true
    }
    this.child = null
    const hostInfo = inspectLiveTerminalHost(this.userData)
    for (const h of hostInfo.live) {
      try { spawnSync('taskkill', ['/PID', String(h.pid), '/T', '/F'], { stdio: 'ignore', timeout: 5000 }) } catch {}
    }
    await sleep(600)
    return { graceful }
  }

  async stop() {
    await this.closeAppForRestart()
    if (this.sinkProc && this.sinkProc.exitCode === null) {
      try { spawnSync('taskkill', ['/PID', String(this.sinkProc.pid), '/T', '/F'], { stdio: 'ignore', timeout: 5000 }) } catch {}
    }
    this.sinkProc = null
    clearWinCredMan()
    for (const [src, suffix] of [
      [this.agyLogPath, 'agy-events.jsonl'],
      [this.codexLogPath, 'codex-events.jsonl'],
      [this.claudeLogPath, 'claude-events.jsonl'],
      [this.appLogPath, 'app.log'],
      [this.sinkLogPath, 'sink.log']
    ]) {
      try { if (fs.existsSync(src)) fs.copyFileSync(src, path.join(OUT_DIR, `${this.caseId}-${suffix}`)) } catch {}
    }
  }
}

async function runClaudeRestartTry(tryNum) {
  const caseId = `claude-restart-t${tryNum}`
  log(`=== Starting ${caseId} (${BUILD_LABEL}) ===`)
  const app = new WinAppCase(caseId, { seedClaude: true })
  const rec = {
    tryNum,
    build: BUILD_LABEL,
    passed: false,
    runningProgram: null,
    hasRunClaudeChild: null,
    toastBeforeClick: null,
    foregroundAtClick: null,
    pressArrived: false,
    pressMethod: null,
    toastsAfterClick: [],
    uiAfterClick: null,
    refusalReason: null,
    origConvId: null,
    resumedConvId: null,
    resumed: false,
    answeredOnB: false,
    hostProof: null
  }
  try {
    await app.launch()
    const claudeTerm = await app.launchTerminalAgent('claude')
    const { hit: startA } = await app.waitLogEvent(
      app.claudeLogPath,
      (e) => e.event === 'start' && e.paneKey === claudeTerm.paneKey && e.account === 'A',
      25_000,
      0,
      'claude start A'
    )
    rec.origConvId = startA.conversationId
    rec.runningProgram = startA.processName || null
    rec.hostProof = inspectLiveTerminalHost(app.userData)

    const seedIdx = app.readJsonl(app.claudeLogPath).length
    await app.ptyWrite(claudeTerm.ptyId, 'CLAUDE_SEED_ALPHA\r')
    await app.waitLogEvent(app.claudeLogPath, (e) => e.event === 'hook' && e.eventName === 'Stop' && e.account === 'A', 15_000, seedIdx, 'claude seed Stop A')
    await sleep(300)

    const busyIdx = app.readJsonl(app.claudeLogPath).length
    await app.ptyWrite(claudeTerm.ptyId, 'HOLD_BUSY\r')
    await app.waitLogEvent(app.claudeLogPath, (e) => e.event === 'hook' && e.eventName === 'UserPromptSubmit' && e.account === 'A', 15_000, busyIdx, 'claude held_busy hook')
    await sleep(800)

    // Verify running Windows processes: must be claude.exe, NO run-claude.exe
    const winProcs = inspectClaudeWindowsProcesses(app.runDir)
    rec.winClaudeProcs = winProcs.filter((p) => /claude/i.test(p.name))
    rec.hasRunClaudeChild = winProcs.some((p) => /run-claude/i.test(p.name))

    // Clear existing toasts and switch Claude A -> B via Usage menu
    await app.dismissPopups()
    await app.page
      .evaluate(() => {
        for (const b of document.querySelectorAll('[data-sonner-toast] button[data-close-button], [data-sonner-toast] button[aria-label="Close toast"]')) {
          b.click()
        }
      })
      .catch(() => {})
    await sleep(300)
    await app.resetToastLog()

    const claudeIdxBefore = app.readJsonl(app.claudeLogPath).length
    const tryClickClaudeInMenu = async () => {
      const usageBtn = app.page
        .locator('button[aria-label="Usage"]:visible, div[data-usage-row]:not([aria-hidden="true"]) button[data-usage-trigger]:visible')
        .first()
      if (!(await usageBtn.waitFor({ state: 'visible', timeout: 8000 }).then(() => true, () => false))) return false
      await usageBtn.click({ force: true })
      await sleep(550)
      const claudeRow = app.page
        .locator('[role="menu"]:visible [data-slot="dropdown-menu-sub-trigger"]:has-text("Claude"), [role="menu"]:visible :text-is("Claude")')
        .first()
      if (!(await claudeRow.waitFor({ state: 'visible', timeout: 6000 }).then(() => true, () => false))) return false
      await claudeRow.hover({ force: true })
      await sleep(550)
      let optB = app.page
        .locator('[role="menu"]:visible [role="menuitem"]:visible, [role="menu"]:visible [role="menuitemradio"]:visible, [role="menu"]:visible')
        .filter({ hasText: /Claude Account B|claude-b@example\.invalid/i })
        .last()
      if (!(await optB.waitFor({ state: 'visible', timeout: 2500 }).then(() => true, () => false))) {
        await claudeRow.click({ force: true }).catch(() => {})
        await sleep(550)
        optB = app.page
          .locator('[role="menu"]:visible')
          .getByText(/Claude Account B|claude-b@example\.invalid/i)
          .first()
      }
      if (await optB.waitFor({ state: 'visible', timeout: 5000 }).then(() => true, () => false)) {
        await optB.click({ force: true })
        return true
      }
      return false
    }

    let clickedMenu = await tryClickClaudeInMenu()
    await sleep(700)
    let claudeState = await app.page.evaluate(() => window.api.claudeAccounts.list({ runtime: 'host' }).catch(() => null))
    if (claudeState?.activeAccountId !== 'claude-acct-b') {
      await app.page.keyboard.press('Escape').catch(() => {})
      await sleep(300)
      clickedMenu = (await tryClickClaudeInMenu()) || clickedMenu
      await sleep(700)
      claudeState = await app.page.evaluate(() => window.api.claudeAccounts.list({ runtime: 'host' }).catch(() => null))
    }
    rec.clickedMenu = clickedMenu
    rec.activeAfterMenu = claudeState?.activeAccountId || null

    const restartBtn = app.page.locator('[role="dialog"] button:visible, [data-sonner-toast] button:visible').filter({ hasText: /^Restart/i }).first()
    let restartBtnVisible = false
    const waitBtnDead = Date.now() + 12_000
    while (Date.now() < waitBtnDead) {
      if (await restartBtn.isVisible().catch(() => false)) {
        restartBtnVisible = true
        break
      }
      if (app.readJsonl(app.claudeLogPath).slice(claudeIdxBefore).some((e) => e.event === 'start' && e.paneKey === claudeTerm.paneKey && e.account === 'B')) {
        break
      }
      await sleep(250)
    }
    if (restartBtnVisible) {
      // Wait for Sonner entrance animation to settle before reading foreground & clicking
      await sleep(700)
    }

    rec.toastBeforeClick = await app.getVisibleUiSnapshot()
    rec.toastsBeforeClickLog = await app.getToastLog()
    rec.foregroundAtClick = await app.inspectPtyForeground(claudeTerm.ptyId)

    if (restartBtnVisible) {
      await app.resetToastLog()
      await restartBtn.click({ timeout: 5_000 }).catch(async () => {
        await restartBtn.click({ force: true, timeout: 5_000 })
      })
      rec.pressMethod = 'click'
      await sleep(900)
      let stillSameBtn = await app.page
        .locator('[data-sonner-toast] button:visible')
        .filter({ hasText: /^Restart now$/i })
        .first()
        .isVisible()
        .catch(() => false)
      if (stillSameBtn) {
        await restartBtn.click({ force: true, timeout: 5_000 }).catch(() => {})
        rec.pressMethod = 'click+force-retry'
        await sleep(900)
        stillSameBtn = await app.page
          .locator('[data-sonner-toast] button:visible')
          .filter({ hasText: /^Restart now$/i })
          .first()
          .isVisible()
          .catch(() => false)
      }
      const toastsImmediately = await app.getToastLog()
      rec.pressArrived = !stillSameBtn || toastsImmediately.some((t) => /Restarting|Couldn't check/i.test(t.text))
    } else {
      rec.pressMethod = 'button-not-visible'
      rec.pressArrived = false
    }

    let startB = null
    try {
      startB = (
        await app.waitLogEvent(
          app.claudeLogPath,
          (e) => e.event === 'start' && e.paneKey === claudeTerm.paneKey && e.account === 'B',
          20_000,
          claudeIdxBefore,
          'claude start B'
        )
      ).hit
    } catch (err) {
      rec.error = String(err)
    }

    await sleep(1000)
    rec.toastsAfterClick = await app.getToastLog()
    rec.uiAfterClick = await app.getVisibleUiSnapshot()
    rec.foregroundAfter = await app.inspectPtyForeground(claudeTerm.ptyId)

    const refusalToast = rec.toastsAfterClick.find((t) => /Couldn't check|stay on|could not|failed|unchanged/i.test(t.text))
    if (refusalToast) rec.refusalReason = refusalToast.text

    if (startB) {
      rec.resumedConvId = startB.conversationId
      rec.resumed = Boolean(startB.resumed)
      const ptyB = (await app.getPtys()).find((p) => p.paneKey === claudeTerm.paneKey)
      if (ptyB) {
        const pIdx = app.readJsonl(app.claudeLogPath).length
        await app.ptyWrite(ptyB.id, 'CLAUDE_VERIFY_BRAVO\r')
        const doneB = await app
          .waitLogEvent(
            app.claudeLogPath,
            (e) => e.event === 'hook' && e.eventName === 'Stop' && e.account === 'B' && e.conversationId === rec.origConvId,
            15_000,
            pIdx,
            'claude verify Stop B'
          )
          .then((r) => r.hit, () => null)
        rec.answeredOnB = Boolean(doneB)
      }
    }

    rec.passed = Boolean(
      rec.hostProof?.verified &&
        !rec.hasRunClaudeChild &&
        rec.pressArrived &&
        startB &&
        rec.resumed &&
        rec.resumedConvId === rec.origConvId &&
        rec.answeredOnB
    )
    log(
      `[${caseId}] passed=${rec.passed} proc=${rec.runningProgram} runClaude=${rec.hasRunClaudeChild} fgConfirm=${rec.foregroundAtClick?.confirmForegroundProcess} fgInspect=${rec.foregroundAtClick?.inspectProcess?.foregroundProcess} pressArrived=${rec.pressArrived} resumed=${rec.resumed} sameConv=${rec.resumedConvId === rec.origConvId} refusal=${rec.refusalReason || 'none'}`
    )
  } catch (err) {
    rec.error = String(err?.stack || err)
    log(`[${caseId}] ERROR: ${rec.error}`)
  } finally {
    fs.writeFileSync(path.join(OUT_DIR, `${caseId}.json`), JSON.stringify(rec, null, 2))
    await app.stop()
  }
  return rec
}

async function runCase6cHourly() {
  const caseId = 'hourly-case6c'
  log(`=== Starting ${caseId} (${BUILD_LABEL}: quit & restart persistence + every terminal on its account) ===`)
  const app = new WinAppCase(caseId, { seedCodex: true, seedClaude: true })
  const rec = { caseId, build: BUILD_LABEL, passed: false }
  try {
    await app.launch()
    app.writeScenario({
      cUsageDelayMs: 300,
      accounts: {
        A: { usageRemainingFraction: 0.85 },
        B: { usageRemainingFraction: 0.85 },
        C: { usageRemainingFraction: 0.75 }
      }
    })
    const ids = await app.seedAgyAccounts()

    // Select B on Antigravity, Codex, Claude and rename Antigravity C
    await app.rpc('accounts.antigravitySelect', { target: { runtime: 'host' }, accountId: ids.b, runningSessions: 'keep' })
    await app.rpc('accounts.antigravityRename', { target: { runtime: 'host' }, accountId: ids.c, displayName: 'Account C Renamed' })
    await app.page.evaluate(() => window.api.codexAccounts.select({ accountId: 'codex-acct-b', runtime: 'host' }))
    await app.page.evaluate(() => window.api.claudeAccounts.select({ accountId: 'claude-acct-b', runtime: 'host' }))
    await sleep(500)

    // Launch one terminal on each on Boot 1 to verify host binary on Boot 1
    await app.launchTerminalAgent('antigravity', 'BOOT1_AGY')
    await app.waitLogEvent(app.agyLogPath, (e) => e.event === 'terminal/start' && e.account === 'B', 25_000, 0, 'boot1 agy B')
    rec.hostProofBoot1 = inspectLiveTerminalHost(app.userData)

    const quitInfo = await app.closeAppForRestart()
    await app.launch()
    await sleep(1200)

    const agyAfter = await app.rpc('accounts.antigravityList', { runtime: 'host' })
    const codexAfter = await app.page.evaluate(() => window.api.codexAccounts.list({ runtime: 'host' }))
    const claudeAfter = await app.page.evaluate(() => window.api.claudeAccounts.list({ runtime: 'host' }))

    const agySelTag = Object.entries(ids).find(([, v]) => v === agyAfter.selectedAccountId)?.[0] || agyAfter.selectedAccountId
    const namesAfter = (agyAfter.accounts || []).map((a) => ({ id: a.id, name: a.displayName, signedOut: Boolean(a.signedOut) }))
    const namesMatch =
      namesAfter.length === 3 &&
      namesAfter.find((a) => a.id === ids.a)?.name === 'Account A' &&
      namesAfter.find((a) => a.id === ids.b)?.name === 'Account B' &&
      namesAfter.find((a) => a.id === ids.c)?.name === 'Account C Renamed' &&
      namesAfter.every((a) => !a.signedOut)
    const activeLoginAfterRestart = readActiveAgyLogin()

    // Prove all 3 Antigravity saved logins still work after cold restart, ending on B
    const loginChecks = {}
    for (const tag of ['c', 'a', 'b']) {
      await app.rpc('accounts.antigravitySelect', { target: { runtime: 'host' }, accountId: ids[tag], runningSessions: 'keep' })
      await sleep(300)
      const active = readActiveAgyLogin()
      const usage = await app.refreshActiveAgyUsage(ids[tag])
      loginChecks[tag] = { activeTag: active.tag, usageStatus: usage?.rateLimits?.status || null, ok: active.tag === tag && usage?.rateLimits?.status === 'ok' }
    }

    // Launch all 3 terminals on Boot 2 and prove every terminal starts on its persisted B account
    const agyIdx = app.readJsonl(app.agyLogPath).length
    await app.launchTerminalAgent('antigravity', 'BOOT2_AGY')
    const agyBoot2 = (await app.waitLogEvent(app.agyLogPath, (e) => e.event === 'terminal/start' && e.account === 'B', 25_000, agyIdx, 'boot2 agy B')).hit

    const codexIdx = app.readJsonl(app.codexLogPath).length
    const codexT2 = await app.launchTerminalAgent('codex')
    const codexBoot2 = (await app.waitLogEvent(app.codexLogPath, (e) => e.event === 'start' && e.paneKey === codexT2.paneKey && e.account === 'B', 25_000, codexIdx, 'boot2 codex B')).hit

    const claudeIdx = app.readJsonl(app.claudeLogPath).length
    const claudeT2 = await app.launchTerminalAgent('claude')
    const claudeBoot2 = (await app.waitLogEvent(app.claudeLogPath, (e) => e.event === 'start' && e.paneKey === claudeT2.paneKey && e.account === 'B', 25_000, claudeIdx, 'boot2 claude B')).hit

    rec.hostProofBoot2 = inspectLiveTerminalHost(app.userData)
    rec.gracefulQuit = quitInfo.graceful
    rec.selectionAfter = {
      antigravity: agySelTag,
      codex: codexAfter?.activeAccountId || null,
      claude: claudeAfter?.activeAccountId || null
    }
    rec.namesAfter = namesAfter
    rec.namesMatch = namesMatch
    rec.activeLoginAfterRestart = activeLoginAfterRestart
    rec.loginChecks = loginChecks
    rec.boot2Terminals = {
      antigravity: { account: agyBoot2.account, convId: agyBoot2.conversationId },
      codex: { account: codexBoot2.account, convId: codexBoot2.conversationId },
      claude: { account: claudeBoot2.account, processName: claudeBoot2.processName, convId: claudeBoot2.conversationId }
    }
    rec.passed = Boolean(
      quitInfo.graceful &&
        rec.hostProofBoot1?.verified &&
        rec.hostProofBoot2?.verified &&
        agySelTag === 'b' &&
        codexAfter?.activeAccountId === 'codex-acct-b' &&
        claudeAfter?.activeAccountId === 'claude-acct-b' &&
        namesMatch &&
        activeLoginAfterRestart.tag === 'b' &&
        Object.values(loginChecks).every((c) => c.ok) &&
        agyBoot2.account === 'B' &&
        codexBoot2.account === 'B' &&
        claudeBoot2.account === 'B'
    )
    log(`[${caseId}] passed=${rec.passed} sel=${JSON.stringify(rec.selectionAfter)} namesMatch=${namesMatch} boot2Host=${rec.hostProofBoot2?.verified}`)
  } catch (err) {
    rec.error = String(err?.stack || err)
    log(`[${caseId}] ERROR: ${rec.error}`)
  } finally {
    fs.writeFileSync(path.join(OUT_DIR, `${caseId}.json`), JSON.stringify(rec, null, 2))
    await app.stop()
  }
  return rec
}

async function main() {
  clearWinCredMan()
  const summary = {
    build: BUILD_LABEL,
    platform: process.platform,
    arch: process.arch,
    termHostExpectedSha: TERM_HOST_SHA,
    psModuleAnalysisCachePathSet: Boolean(process.env.PSModuleAnalysisCachePath),
    keyringBefore: checkWinCredManClean(),
    claudeTries: [],
    case6c: null
  }
  for (let i = 1; i <= TRIES; i++) {
    summary.claudeTries.push(await runClaudeRestartTry(i))
  }
  if (RUN_6C) {
    summary.case6c = await runCase6cHourly()
  }
  clearWinCredMan()
  summary.keyringAfter = checkWinCredManClean()
  const claudePassed = summary.claudeTries.filter((x) => x.passed).length
  summary.claudeScore = `${claudePassed}/${TRIES}`
  summary.allPassed = claudePassed === TRIES && (!RUN_6C || Boolean(summary.case6c?.passed))
  fs.writeFileSync(path.join(OUT_DIR, 'summary.json'), JSON.stringify(summary, null, 2))
  log(`=== Finished build=${BUILD_LABEL} claude=${summary.claudeScore} case6c=${RUN_6C ? summary.case6c?.passed : 'not_requested'} ===`)
  process.exit(summary.allPassed ? 0 : 1)
}

main().catch((err) => {
  log(`FATAL: ${err?.stack || err}`)
  process.exit(1)
})
