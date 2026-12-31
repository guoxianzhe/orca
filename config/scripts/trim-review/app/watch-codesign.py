# LAB ONLY. python3 -I watch-codesign.py <out.jsonl>: what every codesign waits for, seen from outside the app.
import ctypes, json, os, re, shutil, subprocess, sys, time

lib = ctypes.CDLL('/usr/lib/libproc.dylib')
NAMES = '''user system idle_wk int_wk pageins wired resident footprint start exit c_user c_system c_idle c_int c_pageins
c_elapsed disk_read disk_written q_default q_maintenance q_background q_utility q_legacy q_initiated q_interactive billed serviced
logical_writes max_footprint instructions cycles energy s_energy i_footprint runnable'''.split()

class Rusage(ctypes.Structure):
    _fields_ = [('uuid', ctypes.c_uint8 * 16)] + [(n, ctypes.c_uint64) for n in NAMES]

class Timebase(ctypes.Structure):
    _fields_ = [('numer', ctypes.c_uint32), ('denom', ctypes.c_uint32)]

tb = Timebase()
ctypes.CDLL('/usr/lib/libSystem.dylib').mach_timebase_info(ctypes.byref(tb))
TIMES = {'user', 'system', 'runnable'} | {n for n in NAMES if n.startswith('q_')}

def usage(pid):
    r = Rusage()
    if lib.proc_pid_rusage(pid, 4, ctypes.byref(r)):
        return None
    ms = lambda v: round(v * tb.numer / tb.denom / 1e6)
    u = {n: ms(getattr(r, n)) for n in sorted(TIMES)}
    return {**{k: v for k, v in u.items() if v}, 'pageins': r.pageins, 'readMB': round(r.disk_read / 1e6, 1)}

PATH = '/usr/bin:/bin:/usr/sbin:/sbin'

def run(*a, limit=20):
    try:
        a = (shutil.which(os.path.basename(a[0]), path=PATH) or a[0], *a[1:])
        p = subprocess.run(a, capture_output=True, text=True, timeout=limit)
        return p.stdout + p.stderr
    except Exception as e:
        return repr(e)

out = open(sys.argv[1], 'a', buffering=1)
say = lambda **k: out.write(json.dumps({'t': round(time.time() * 1000), **k}) + '\n')
if os.geteuid():
    say(note='not root: other users\' processes are not measured')
SLOW = float(sys.argv[2]) if len(sys.argv) > 2 else 8
STEP = float(sys.argv[3]) if len(sys.argv) > 3 else 0

def policy(pid):
    t = run('/usr/bin/taskinfo', pid)
    of = lambda k: (re.search(rf'^\s*{k}: *(.*?)\s*$', t, re.M) or [None, None])[1]
    return {'clamp': of('eff qos clamp'), 'iotier': of('eff iotier'), 'background': of('eff darwin BG'), 'nice': of('nice')}

io, io_at = {}, 0
def disk(rows, now):
    # Who moved how many MB since the last look.
    global io, io_at
    new = {}
    for r in rows:
        u = Rusage()
        if not lib.proc_pid_rusage(int(r[0]), 4, ctypes.byref(u)):
            new[r[0]] = (u.disk_read, u.disk_written, r[6])
    moved = [(round((v[0] - io.get(p, v)[0]) / 1e6, 1), round((v[1] - io.get(p, v)[1]) / 1e6, 1), v[2]) for p, v in new.items()]
    secs, io, io_at = now - io_at, new, now
    top = sorted((m for m in moved if m[0] + m[1] >= 1), key=lambda m: -(m[0] + m[1]))[:8]
    say(secs=round(secs, 1), all=[round(sum(m[i] for m in moved), 1) for i in (0, 1)], disk=[[a, b, c[:110]] for a, b, c in top])

live, beat = {}, 0
while True:
    now = time.time()
    rows = [l.split(None, 6) for l in run('/bin/ps', '-axo', 'pid=,ppid=,pri=,ni=,stat=,pcpu=,command=').splitlines()]
    rows = [r for r in rows if len(r) == 7]
    by = {r[0]: r for r in rows}
    seen = set()
    for pid, ppid, pri, ni, stat, cpu, cmd in rows:
        if not re.match(r'(/usr/bin/)?codesign ', cmd):
            continue
        seen.add(pid)
        c = live.setdefault(pid, {'at': now, 'cmd': cmd[:160], 'pris': {}, 'polls': 0, 'shot': False})
        if c['polls'] == 0:
            p = by.get(ppid)
            c['parent'] = p and [p[0], p[2], p[3], p[4], p[6][:80]]
            c['class'] = policy(pid)
        c['polls'] += 1
        key = f'pri {pri} nice {ni} {stat}'
        c['pris'][key] = c['pris'].get(key, 0) + 1
        c['use'] = usage(int(pid)) or c.get('use')
        c['last'] = now
        if now - c['at'] >= SLOW and not c['shot']:
            c['shot'] = True
            say(slow=pid, cmd=c['cmd'], parent=c['parent'], policy=run('/usr/sbin/taskinfo', pid)[:3000],
                parentPolicy=run('/usr/sbin/taskinfo', ppid)[:3000], threads=run('/bin/ps', '-M', pid)[:1500],
                stack=run('/usr/bin/sample', pid, '1', '-mayDie')[:9000])
    for pid in [p for p in live if p not in seen]:
        c = live.pop(pid)
        ms = round((c['last'] - c['at']) * 1000)
        u = c.get('use') or {}
        say(ended=pid, cmd=c['cmd'], ms=ms, parent=c.get('parent'), pris=c['pris'], use=u, **{'class': c.get('class')},
            neither=ms - u.get('user', 0) - u.get('system', 0) - u.get('runnable', 0))
    if now - io_at > (2 if live else 10):
        disk(rows, now)
    if now - beat > 10:
        beat = now
        top = sorted(rows, key=lambda r: -float(r[5]))[:8]
        service = [r for r in rows if re.search(r'/(syspolicyd|trustd|amfid|XprotectService)( |$)', r[6])]
        vm = {k: int(v) for k, v in re.findall(r'"?([\w -]+)"?:\s+(\d+)\.', run('/usr/bin/vm_stat'))}
        say(load=os.getloadavg()[0], top=[[r[2], r[4], r[5], r[6][:60]] for r in top],
            service=[[r[0], r[2], r[4], r[5], os.path.basename(r[6].split()[0]), usage(int(r[0]))] for r in service],
            vm={k: vm.get(k) for k in ['Pages free', 'Pageins', 'Pageouts', 'Swapins', 'Swapouts', 'Pages occupied by compressor']},
            swap=run('/usr/sbin/sysctl', '-n', 'vm.swapusage').strip(), disk=run('/usr/sbin/iostat', '-d', '-c', '1').splitlines()[-1:])
    time.sleep(STEP or (0.25 if live else 0.5))
