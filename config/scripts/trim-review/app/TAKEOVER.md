# Service takeover on Mac

Question: when the app is updated while plain terminals run, does the new app take over the terminal service (or keep it for a stated
reason) without harm, and do #89158 and #89457 change that? No chat and no plugin is opened.

Builds: OLD is published v1.4.326. NEW is 262074f8a28 (main da8e8100f878 plus the two PRs), run 52529196583. MAIN is da8e8100f878 without
them. NEW and MAIN are signed with a throwaway certificate, not notarized.

Sessions, each with a fresh profile, rounds 21 to 23 on macos-15 (arm64) and macos-15-intel: control OLD -> OLD, upgrade OLD -> NEW,
reverse NEW -> OLD, main OLD -> MAIN, mainrev MAIN -> OLD. The order rotates.

Four terminals: one with 300 fixed lines, one idle, one printing 20 numbered lines a second, one printing 100. The second version is
opened up to three times until it takes over, then once more. A control is opened twice. "Kept" is decided by the app's own log line.

PASS for a chip needs all of these in every upgrade and reverse session:

- After each open exactly one service runs. Either the log says the takeover completed, the service has a new PID and the second
  version, and the old process is gone; or the PID and version are unchanged and the log states why.
- Every shell answers with its old PID and still has a variable set in it earlier; both printing programs still run.
- No number is missing between the first and the last kept line of both printing terminals, at each open and at the end. For the slow
  one the kept lines must reach back to before the app was closed.
- The 300 earlier lines are there, a new terminal works, closing the terminals ends their shells, and the app quits by itself.
- 30 s after the last quit there is at most one service, the replaced one is gone, and no kind or number of Orca processes is left
  beyond what a control session leaves.

A chip where upgrade or reverse took over in fewer than 2 of 3 sessions is NOT PROVEN, not passed.

A failure stays a failure if main or control has it too; that only says where it comes from. Repeated lines and "preparation timed
out" (reason=deadline) are counted for each build and not judged. Round 0 tries the script and counts for nothing. Only a named fault
of the script or the runner allows a round to be run once more.

Written after rounds 21 to 23 (52551779556) had been read:

- arm64: PASS. Intel: NOT PROVEN by this rule, and that verdict stays. No step failed, but no build took over, not even after four
  opens: the preparation ran out of its time in every one, in NEW, MAIN and v1.4.326 alike.
- So the takeover itself is still untested on Intel. Rounds 31 to 33 test only that, on macos-15-intel: control, upgrade and reverse as
  above, except that the script prepares the second version's service copy with the app's own steps (hash, copy, signature check) while
  the app is closed, so the app finds it ready. How long each step takes is noted, not judged.
- The checks and the "2 of 3" floor don't change. A PASS here says that the takeover does no harm on Intel when the preparation is done
  in time. It does not say that an Intel Mac gets that far by itself. If a step fails, main and mainrev are run the same way.

Rounds 41 to 43, published and notarized builds only, written down before they ran: does v1.4.326 take over from v1.4.324 as a user's
update does? pub: the same session as upgrade above, on both chips. pubbusy: the same beside a terminal that prints without pause, arm64
only (the hosted Intel Mac can't start the app in time beside it). Nothing is prepared beforehand. The checks are the ones above: PASS
if no step fails and it took over in at least 2 of 3 sessions of a kind, NOT PROVEN if it took over in fewer. The number of timed out
preparations is the result asked for. After each session the preparation's steps are timed once with no app running, not judged.

Read: rounds 41 to 43 (52574916032) are NOT PROVEN on both chips by this rule. pub took over 3 of 3 on arm64 and 0 of 3 on Intel,
pubbusy 0 of 3. No step failed.

Round 44, Intel, control and pub once each: only to see how long the user waits for the terminals' contents while the preparation runs
out of time. It is an observation, not a verdict.

Round 44 read only the first open: the reader then looked at the wrong terminal. Rounds 45 and 46 repeat it with that repaired.

## The fix: the copy is finished in the background (rounds 101 to 103, faults 111 and 112)

Written before any run. TAKE and TAKE2 are the same commit 4159ded8540 (main a5a4de425b3 plus the fix) packaged under two version
numbers, signed with a throwaway certificate, not notarized. OLD is published v1.4.326.

Rounds 101 to 103 on macos-15 and macos-15-intel: control OLD -> OLD, fixup OLD -> TAKE, fixself TAKE -> TAKE2, and each of the three
beside a load (controlbusy, fixupbusy, fixselfbusy). The load is a terminal that prints without pause on arm64, and two processes that
use a processor each on Intel, where the app can't start beside such a terminal. After each open without a takeover the app stays open
until its log says the copy is ready, at most 4 minutes; how long that took is noted.

PASS for a chip needs all of these in all six fixup and fixself kinds and rounds:

- every check of the first section above, in every session;
- the takeover is done at the first or second open of the new version, in every session, not in 2 of 3;
- first open after the update: the median time until the running terminal's lines are on screen is at most 2 s above the median of the
  control with the same load. Three values each, so a smaller difference can't be seen.

On arm64 the first open waits up to 5 s for the copy, on Intel not at all (the lead's decision, before any run or result; for a short time the
code had no wait on either chip). If the wait breaks the third rule on arm64, that point is recorded as not met.

ADDED before any run, for a comparison with today's code: rounds 101 to 103 also run pub and pubbusy (v1.4.324 -> v1.4.326, the same steps and
the same load as fixup and fixupbusy). "Not longer than today" is met on a chip if both hold:

- for each open (first, second and so on, where both have it) the longest of the three times until the running terminal's lines are on screen
  is, for fixup and fixself, not above the longest of pub, and for the busy kinds not above the longest of pubbusy;
- the app's own log never shows a wait for the copy above 5 s on arm64 (5.1 s with the timer's own delay) or above 1 s on Intel, where only
  the look at the finished copy's files is allowed.

This is reported beside the rule above and doesn't replace it. pub and pubbusy taking over or not is reported, not judged.

Faults, edge.mjs, twice on each chip (111, 112), each in a fresh profile with OLD's service and one terminal:

- kill: the app is killed while the staging copy exists. quit: it quits at that moment. twice: a second start 1 s after the first.
- changed: a file in the finished, unused copy is changed (Intel only: arm64 has already taken over by then). seedbad: a changed copy
  without a record lies there before the first open. update: the app is replaced by TAKE2 while its copy is being made.
- full: the profile is on a small disk with 60 MB left.

PASS for a fault: a changed or half-made copy is never taken over or left behind, the shell keeps its PID and variable, the app still
quits by itself (not required of the app that was replaced while it ran), and once the fault is over the new version has taken over
within two opens, with every remaining copy passing codesign --verify --strict under its own CDHash and no staging copy left. If the
moment was missed the fault counts as NOT TESTED on that chip, not as passed.

A fault in the script may be repaired and the session run again, named here.

Rounds 101 to 103 on Intel were started twice: in run 52665299477 the Intel job ended while it downloaded its packages, before any session. Nothing
of the rule changed; downloads are now tried three times.

Read: rounds 101 to 103, arm64 (52665299477), judged once from the recorded values, all 24 records there: NOT PASSED, and "not longer than today" NOT MET.
No shell, line or earlier content was lost, and no service was left over. Light: the takeover came at the second open in all 6 fix sessions; today's
code (pub) took over at the first open in 3 of 3. The first open waited its 5 s for nothing. Busy: no takeover in 6 of 6 (none today either), the copy
never got ready within 4 minutes, and the wait was 5.0 to 11.0 s where at most 5.1 were allowed. One cause is a fault of the fix: `codesign --verify`
does not get the background's longer limit, stops after the process default and is then reported as a bad signature.

Fault rounds 111 and 112 are run on arm64 with the same packages (4159ded8540), as planned, though the fix will change: they test how copies are handled
when something breaks. The final code needs them again. `changed` is not run on arm64, as written above.

The Intel sessions 52669537930 were cancelled at 06:02Z on 30 December and are not judged: the packages have the signature check fault named above, so
the run could only have confirmed it.

Read: fault rounds 111 and 112, arm64 (52691132808), packages 4159ded8540, judged once by the rule above. kill, quit, twice and seedbad: PASS, 2 of 2 each.
update: NOT TESTED, 2 of 2. The app was replaced and the copy failed cleanly on it, but the script looks for the staging copy only after the
replacement, when it is already gone. full: NOT PASSED, 2 of 2. The full disk itself did no harm (nothing half-made left, service and shell kept), but the
last check found no copy at all: launchd refused every service on the small disk, OLD's too, so none can run from there. That is a limit of the script,
probably because macOS ignores file owners on an attached image. Both need the script repaired before the final code is tested.

## The final code (rounds 121 to 146, faults 151 to 160)

Written before any run. TAKE and TAKE2 are 8681329ef61 under two version numbers. It is main 6a75e9f3024 (with #94873) plus the fix alone, gives the copy on arm64 the same time as
today's code and finishes it in the background if that is not enough. MAINUP (arm64 only) is main 6a75e9f3024, packaged and signed the same way.
OLD is published v1.4.326, "today" is published v1.4.327.

Sessions as above. Light kinds: control, pub (OLD -> v1.4.327), fixup, fixself, on arm64 also mainup. Busy kinds: controlbusy, pubbusy, fixupbusy,
fixselfbusy. arm64: 12 light rounds (121 to 132) and 6 busy ones (141 to 146). Intel: 6 (121 to 126) and 4 (141 to 144); there the second rule below
is about whether the takeover comes at all.

PASS for a chip needs, in every fixup and fixself session, light and busy:

- every check of the first section, and the takeover at the first or second open;
- arm64: the first and the second open are no longer than today (below). This replaces "at most 2 s above the control", which stays for Intel.

"No longer than today" compares the time until the running terminal's lines are on screen with pub or pubbusy, for the first and the second open. The old
rule, longest of three against longest of three, fails half the time when nothing differs, so with more rounds it is replaced, before any result, by the
median of all pairwise differences and its two one-sided 95 % limits:

- NOT MET if the lower limit is above 0: the fix is shown to be slower.
- MET on arm64 light if the upper limit is at most 0.8 s. MET for busy kinds and Intel, where the times scatter by many seconds, if it is not shown to be
  slower and the median difference is at most 0.
- Anything else is NOT DECIDED, and that is not a pass on arm64.
- The app's own log must show no wait for the copy above 28 s on arm64 (20 s, a stall of 6 s and 2 s to stop codesign) or above 1 s on Intel.

mainup is reported beside it and not judged: it tells a difference made by the fix from one made by newer main or by the signature. The wait of the fix is in
its log; today's code logs none.

Faults on the final code, both chips, rounds 151 and 152: kill, quit-cut, twice, seedbad, update, full, on Intel also changed. The rule for each is the one
above. Repaired before the run: update takes the staging copy's sight before the app is replaced; full uses a disk image on which file owners count, and
is only a test if v1.4.326's own service runs there under launchd with free space, otherwise NOT TESTED.

- quit: rounds 155 to 160 repeat quit and today-quit on arm64. NOT MET if the fix's quit is shown to be slower by the same comparison, MET if it isn't and
  the median difference is at most 0.5 s, otherwise not decided. main-quit (MAINUP) runs beside them and is reported, not judged.
- full: the window list is read before, during and after. A list that is lost for good, or lost with the fix and not with today's code, is a fault of the fix.

Today's packages, round 153, arm64: the same faults, v1.4.326 -> v1.4.327 (update: v1.4.324 -> v1.4.326 -> v1.4.327). They are measured, not judged; a failed
step there says that today's code fails that case.

Round 153 was started twice: 52695813084 ended while it fetched its packages, before any session. The package run 52695812895 was cancelled before a package
was finished, because #94873 merges first; the commits under test will be named again.

Read: round 153, arm64 (52696563171), today's packages, measured once. full: every step passed; v1.4.326's service runs from the small disk under launchd, so the
repair works, and the window list was saved. kill: took over, but the killed app's staging copy stayed. seedbad: the changed copy was used, a service ran from it.
quit: 11.8 s, taken over. update: hit, old service kept, taken over at the next open, only good copies left. twice: NOT TESTED, a fault of the script: its
second start took the single-instance lock before the first one did, so the first gave way (exit code 3), as Orca should. In rounds 111 and 112 the
first start won.
quit: the copy was still being made when the quit was asked for; the takeover ended while the app was quitting, so the next open found it done
(`took:false` there). The row did not say so, but it can't pass without the new version's service, running from its own copy, with the same shell.
Round 111 with the fix went the same way (11.5 s). Only round 112 cut the copy off (2.6 s, taken over at the next open), and there v1.4.326's own service
had missed its limit and was started by the app, not by launchd. The two slow quits log "Renderer did not acknowledge quit", the fast one doesn't.
seedbad: a comment line appended to the copy's daemon-entry.js; `codesign --verify --strict` rejects it, today's code does not look.

Made stricter before any run of the final code: quit-cut counts only if launchd had started v1.4.326's service and the quit left neither a takeover
nor a finished copy. Each round tries up to 6 fresh profiles and ends at the first one that counts or fails; every try is reported. It passes with one
that counts in both rounds of a chip and no failure, and is NOT TESTED with fewer. Rounds 111 and 112 don't count for it. A takeover that ends while the
app quits is reported, not counted. The time comparison in rounds 155 to 160 stays as it is, one try each.

Script repaired after that, before any run of the final code, pass rules unchanged: twice starts the second app only once the first holds the lock, and
is NOT TESTED if the first loses it all the same. The second must end by itself with exit code 3. Every case must now also show the takeover's log line and that the old service process is gone, and
quit reports whether the takeover came before or during the quit. today-twice is repeated as round 154, before the packages.

Read: round 154, arm64 (52708926674), today's packages, measured once. today-twice: every step passed; the second start gave way by itself (exit code 3),
the takeover came during the first start, and only good copies were left.

The commits first named here, 6514d6b3ab7 and main 24acfca1868, never became a finished package. Between that main and 6a75e9f3024 nothing changed in the takeover, the copy
or the terminal protocol (75) apart from #94873 and a wait of up to 1 s after a stuck old service was killed, which no case here does. Newer main does change
what is around them: how terminals are restored at start, and how a terminal's history is saved and read back. v1.4.327 may lack that, so a difference in the times or in earlier content may come
from main; mainup and main-quit are there to show it. The rules stay.

Read: rounds 121 to 146 (52714249211), judged once from the recorded values.

- arm64 light, 12 rounds: PASS, and "no longer than today" MET. Every step passed; all 24 fix sessions took over at the first open.
- Intel light (6) and busy (4): every step passed and all 20 fix sessions took over at the first or second open. The limit of 1 s for the copy's wait is NOT MET:
  1268 and 1646 ms light, 1496 and 1832 ms busy, each on an open that took over. The script's line "VERDICT PASS" leaves that limit out for Intel.
- arm64 busy: NOT PASSED. The job was cut off at its limit of 5 h 40 min in round 144, pubbusy; rounds 145 and 146 never ran. 15 of 24 sessions finished. Of 8 fix
  sessions 4 took over at the second open, 2 at the third, 2 never (rule: first or second); today's code 0 of 3. "No longer than today": NOT DECIDED.
  "No line is missing" failed from round 142 on in every kind, control too: the reading came so late that the 5,000 kept lines no longer reached back to the quit.
  One real gap was found in what was kept: 4,186 lines (29,435 to 33,620) of the paced terminal, round 142 pubbusy, open 4, v1.4.327 without a takeover. None in a
  fix session. Nothing hung: 203 of 333 minutes went into that reading by the script.

## The changed code (rounds 201 to 232)

Written before any package or run. The readings above stay as they are: Intel's 1 s limit failed, arm64 under load did not pass, its comparison with today is open.

TAKE and TAKE2 are 18bda045fa4 (8681329ef61 with main fca435d5181 merged, plus: the background copy waits on both chips until the window has its terminals back, then 30 s; launchctl queries of one
takeover share 10 s, inside the 20 s that preparation has, and plutil may use what is left of those; a ready copy is looked at once, not twice).
MAINUP is main fca435d5181, OLD v1.4.326, "today" is now v1.4.328 (it was v1.4.327). So pub and pubbusy below mean v1.4.326 -> v1.4.328, and no value is compared with
rounds 121 to 146. Both changes were written down before the first run.

First round 220, arm64 busy, once: a trial that counts for nothing, whatever it shows. It is there to see whether the script works and whether the limits of 10 s for
launchctl and 20 s in all fit a busy Mac. If they don't, they are changed before a counted round, and the new commit is named here. Rounds 201 to 232 start only after that.

arm64: 12 light rounds (201 to 212) and 12 busy ones (221 to 232). Intel: 6 (201 to 206) and 4 (221 to 224). Each busy round is a job of its own, with one session of
every kind, so nothing is cut off and each Mac gives one value of each kind. New kind on arm64: mainupbusy, reported and not judged.

The pass rule is that of rounds 121 to 146, with nothing loosened and three things added or spelled out:

- Intel's limit of 1 s for the wait at the copy counts in the printed verdict: one wait above it and Intel is NOT PASSED. The app logs that wait whole now; before, it left the
  first of its two looks out when a copy was found.
- "Slower than today" is decided for the first and the second open, busy rounds against pubbusy of the same rounds. SLOWER: the lower one-sided 95 % limit of the median pairwise
  difference is above 0. NOT SLOWER: that limit is not above 0 and the median difference is at most 0. Anything between is NOT DECIDED, and not a pass on arm64.
- All 12 busy rounds must be there. No round is added after the first result is read.

What 12 rounds can show, computed from the scatter of rounds 141 to 144 (first open about 68 s, spread 27 %): a first open that is really 35 % slower is called slower in 80 of
100 such series, one that is 20 % slower in 44, one that is 10 % slower in 17. If nothing differs, the result is NOT SLOWER in only 48 of 100, because the median then falls on
either side by chance.

The copy must still be ready within 4 minutes after the lines of that open were read, though it now starts later. A session where it is not fails, as before.

Noted, not judged: how many ms the takeover's own code took in each open (its own log line; for the other builds from the first question to launchd until they give up), so
that an undecided comparison can be read beside it, though it stays undecided; for each look at the copy how long the app's main process stood still during it, how long every launchctl and plutil call took, and what
the app said when it gave up ("launchctl did not answer in time" or "No free macOS launchd slot").

Script changed before the run: lines are read in one call (0.3 s beside a flood where it took 12 to 15 s; tried on v1.4.327 for Linux, both readers agree); the
slow terminal prints 10 lines a second, not 20, so its 5,000 kept lines reach back 8 minutes, and it is read first; the app's main process records its own standstills and tools.
The slower printing changes the load a little for every kind alike, so these rounds are compared only with each other.

## Second trial (rounds 240 to 243, arm64)

Written before its packages and its run. It counts for nothing, whatever it shows. Rounds 201 to 232 start only after it was read and the lead said so; until then
nothing above changes. It uses one Mac at a time.

TAKE and TAKE2 are 7426485ede2: 18bda045fa4 with main 48a4b2cc14f merged, plus two changes. A tool's answer that is only read late no longer counts as a timeout
(#97292), and an app start waits at most 12 s, not up to 20 s, for a service copy that is being made; a slower one is finished in the background for the next start.
MAINUP is main 48a4b2cc14f, without #97292. OLD is v1.4.326 and "today" v1.4.328, as in round 220.

- Round 240: one busy session of every kind. Rounds 241 to 243: light ones.
- To read from the light rounds: how many of the 6 fix sessions took over at the first open, and every wait for the copy, with the number at 10 s or more and at 11 s or
  more. In rounds 121 to 132 those were 10 and 4 of 24, the longest 11.8 s.
- To read from the busy round: how long the first open waits, whether and when a takeover comes, and what the background check waits for.
- For that, a second program outside the app (watch-codesign.py) records for each codesign call its priority, CPU time by QoS class, time ready but without a processor,
  disk reads, its parent, and once for a slow call its policy and stack. It looks twice a second, for every kind alike.
- In each busy fix session that did not take over at once, the lab makes and checks the same copy once more from its own process, beside the same load, after the app's own
  check ended or had its 4 minutes. If the app's is held back by its class, this one is much quicker. If that check is still running then, the two share the Mac and the
  comparison says nothing.

Script changed: the app's recorder now also sees tools started on its worker thread, so that builds without our log lines show how long they tried (tried on v1.4.327 for
Linux: `git --version` on the worker thread is seen).

## Rounds 121 to 146, 220 and 240 to 243 ran on a throttled app

Found in round 240: GitHub's runner starts everything in the class "utility" (priority 20, disk tier 1), and Orca and its codesign inherit that. macOS starts the terminal
service itself, in the normal class, with the flood in it. A user's app is not held back like this. So these rounds are not comparable with any later one, and what they say about time and
about "never took over" holds for a throttled app only, for v1.4.327, v1.4.328 and main as much as for the fix. Their results and their failures stay recorded as they are.

Read from rounds 240 to 243 (52879532567, uncounted). Light: 4 of 6 fix sessions took over at the first open, after 7.4, 8.3, 9.8 and 10.1 s for the copy; 2 were stopped by the 12 s
limit and took over at the second. v1.4.328 and main: 3 of 3 each at the first open. Median first open: v1.4.328 13.8 s, main 12.5, fix from v1.4.326 15.9, fix from itself 18.3.
Busy: both fix sessions took over at the second open, v1.4.328 and main never in 4. Failed steps: a copy that took 265 s instead of 240; 542 lines missing in a fix session (open 3) and 59
with v1.4.328 (open 4), all there at the last reading.

## Third trial (rounds 244 to 247, arm64)

Written before its run. It counts for nothing. Same packages as rounds 240 to 243 (52879532567), one Mac at a time: 244 busy, 245 to 247 light.

- The app is opened with /usr/bin/open, as a user does, in every session of every kind. Before the first round v1.4.328 is opened once that way; the job stops there unless the app and
  the codesign it starts have no clamp to a low class, are not "background" and have disk tier 0. What the runner's class and a launchd job of type Interactive get is printed beside it.
  Every session also records the class of its app and of every codesign.
- The 12 s limit: if one light takeover that v1.4.328 gets at the first open is lost to it, the limit goes back to 20 s.
- Light first open against v1.4.328: if the fix is slower again, look for what it does before or beside the codesign check that v1.4.328 doesn't, and why "from itself" is slowest. For that
  the sampler also records which programs read and wrote how much, every 2 s while a codesign runs. The kinds have a new order, so that "from itself" no longer always follows "from v1.4.326".
- A gap in the numbered lines: the script reads on for 60 s without touching anything, then goes to another tab and back and reads for 60 s more. It records the number of lines, how long
  the gap was there after it was first seen, and which of the two closed it. Lines still missing after that fail the step.
- The check made by the lab itself beside the same load runs in the runner's low class. With the app at normal priority that is the comparison round 240 could not give.

For the counted rounds, if they come (a change to the rule above, made before them): lines missing at the last reading of a session fail, as before. A gap that closes is recorded, and in
the same rounds the fix may have neither more such gaps than v1.4.328 nor a longer one, in lines or in time.

First start (52903793395): no round ran. The check of the class stopped both jobs, as it saw no codesign: it never opened a terminal, so the app needed no service. Opened with /usr/bin/open the app has no clamp,
disk tier 0, priority 47 and the role of a foreground app; a launchd job has no clamp, disk tier 0 and priority 31; the runner's class is utility, disk tier 1, priority 20. The check now opens a terminal; nothing else changed.

Result (52904537150): the class check passed. Light, first open: all six fix sessions took over, copy wait 4.3 to 6.8 s, so the 12 s limit stays. Busy: every build took over at the first open, also
v1.4.328 and main; that they never did in the old busy rounds came from the runner's low class. "From itself" was slower than v1.4.328 in all three light rounds, "from v1.4.326" was not.

## Rounds 248 to 250 (arm64, light, count for nothing)

Written before the run. Question: why is "from itself" slower? It differs from "from v1.4.326" in two things, the version it starts from (TAKE) and the package it goes to (TAKE2). New kinds:
fixup2 is v1.4.326 -> TAKE2, mainself is TAKE -> main without the fix. Read per round, by the time of the first open, whether each is nearer to fixself or to fixup:
fixup2 near fixself in at least 2 of 3 rounds: the package TAKE2. mainself near fixself in at least 2 of 3: the version it starts from, whatever Orca comes next.
Neither: the fix going from itself, our share, to be looked into. Both, or fixself not slower this time: undecided.

Result (52912754409): undecided by the reading above, since "from itself" was not slower this time: 10.6, 8.8 and 6.2 s against 13.0, 12.8 and 8.0 s for v1.4.328. All 12 takeovers happened at the first open.
The difference seen in rounds 245 to 247 did not come back.

## Rounds 251 to 254 (Intel, count for nothing)

Written before the package and the run. One package: the fix 7426485ede2 as 1.4.328-adhoc.202612300413. 251 to 253 light (control, pub, fixup), 254 busy (controlbusy, pubbusy, fixupbusy), one Mac at a time,
opened with /usr/bin/open, stopped by the class check as before. pub is v1.4.326 -> v1.4.328. On Intel the fix by design never makes its copy at an open: it keeps the old service at the first
open, makes the copy in the background and takes over at a later one. The busy load is two processors kept busy, now started by launchd at normal priority instead of from the runner's low class;
a round whose load is throttled does not count as busy.

How it is read, by the open at which each takes over within a round (three tries, then one more open):

- "no benefit on Intel": v1.4.328 takes over no later than the fix in all three light rounds. If it does so at the first open, the fix is a step back there, as it always waits for a later one.
- "benefit on Intel": the fix takes over earlier than v1.4.328, or v1.4.328 never does, in at least 2 of the 3 light rounds.
- Anything else, or a session that breaks off: undecided.
  The busy round is one round: it is reported and can cast doubt on a light result, but decides nothing alone. First-open times are reported beside it; one round scatters by about 5 s, so
  no "slower" or "not slower" is claimed from them. The time of codesign --verify inside v1.4.328 is recorded, since "9 to 43 s on Intel" was measured on a throttled app.
