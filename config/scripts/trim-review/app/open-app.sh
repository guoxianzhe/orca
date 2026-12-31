#!/bin/bash
# LAB ONLY. Starts the installed Orca the way a user does, through LaunchServices, so that it does not inherit the CI runner's low class.
# Playwright runs this in place of the app's program: arguments and environment go on to the app, its output comes back here.
d=$(mktemp -d "$TMPDIR/open.XXXXXX"); : > "$d/out"; : > "$d/err"
e=()
while IFS= read -r -d '' kv; do
  case $kv in _=*|PWD=*|OLDPWD=*|SHLVL=*|__CF*) ;; *) e+=(--env "$kv") ;; esac
done < <(env -0)
tail -n +1 -F "$d/out" & t1=$!
tail -n +1 -F "$d/err" >&2 & t2=$!
/usr/bin/open -n -W -a /Applications/Orca.app --stdout "$d/out" --stderr "$d/err" "${e[@]}" --args "$@"
r=$?; sleep 1; kill $t1 $t2 2> /dev/null; exit $r
