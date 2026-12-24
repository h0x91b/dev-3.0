/**
 * A `pkill` / `killall` that agents of a task find first on PATH. It previews what the real
 * tool would hit and refuses when any of it lies outside the task.
 * Why a script and not a CLI command: decisions/2026/12/24/agent-kill-guard-and-mass-death-recovery.md.
 */

import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createLogger } from "./logger";
import { DEV3_HOME } from "./paths";

const log = createLogger("agent-kill-guard");

/** Only agent launches put this on PATH, so the user's own terminals keep the real tools. */
export const AGENT_BIN_DIR = `${DEV3_HOME}/agent-bin`;

export const GUARDED_TOOLS = ["pkill", "killall"] as const;

/** Refused by the guard: distinct from pkill's own 1 (no match), 2 (usage) and 3 (internal error). */
export const KILL_GUARD_REFUSED_EXIT = 126;

export const KILL_GUARD_SCRIPT = String.raw`#!/bin/sh
# dev3 kill guard: generated, rewritten at every dev3 start. Runs the real tool only
# when everything it would hit belongs to this dev3 task.
tool=${"$"}{0##*/}
case $0 in */*) here=${"$"}{0%/*} ;; *) here=. ;; esac
here=$(cd "$here" 2>/dev/null && pwd -P)

find_real() {
  old_ifs=$IFS; IFS=:
  for dir in $PATH /usr/bin /bin; do
    [ -x "$dir/$1" ] && [ ! -d "$dir/$1" ] || continue
    [ "$(cd "$dir" 2>/dev/null && pwd -P)" = "$here" ] && continue
    printf '%s\n' "$dir/$1"; break
  done
  IFS=$old_ifs
}
real=$(find_real "$tool")
[ -n "$real" ] || { echo "$tool: command not found" >&2; exit 127; }
[ -n "$DEV3_TASK_ID" ] || exec "$real" "$@"
# The checks below need ps, awk and lsof even when the agent runs with a short PATH.
PATH="$PATH:/usr/bin:/bin:/usr/sbin:/sbin"

os=$(uname -s)
refuse() {
  echo "dev3: $tool refused, nothing was signalled. $1" >&2
  echo "dev3: stop only what you started, by pid: kill <pid>. Never select processes by name or pattern." >&2
  exit ${KILL_GUARD_REFUSED_EXIT}
}
is_signal() {
  printf '%s\n' "$1" | grep -qiE '^-([0-9]+|(SIG)?(HUP|INT|QUIT|ILL|TRAP|ABRT|EMT|FPE|KILL|BUS|SEGV|SYS|PIPE|ALRM|TERM|URG|STOP|TSTP|CONT|CHLD|TTIN|TTOU|IO|POLL|PWR|STKFLT|XCPU|XFSZ|VTALRM|PROF|WINCH|INFO|USR1|USR2))$'
}

# What the real tool would match, as one pid per line.
preview_pkill() {
  pgrep=$(find_real pgrep)
  [ -n "$pgrep" ] || refuse "pgrep is missing, so its targets cannot be checked."
  count=$#; first=1; skip=0
  while [ "$count" -gt 0 ]; do
    arg=$1; shift; count=$((count - 1))
    if [ "$skip" = 1 ]; then skip=0
    elif [ "$first" = 1 ] && is_signal "$arg"; then :
    elif [ "$os" != Darwin ] && is_signal "$arg"; then :
    elif [ "$os" != Darwin ] && [ "$arg" = --signal ]; then skip=1
    else
      case $arg in
        -I) ;;
        --signal=*|-e|--echo) [ "$os" = Darwin ] && set -- "$@" "$arg" ;;
        *) set -- "$@" "$arg" ;;
      esac
    fi
    first=0
  done
  if [ "$os" != Darwin ]; then
    # Linux pgrep sees this script too, so "newest" and "oldest" would preview the wrong process.
    for arg in "$@"; do case $arg in
      --newest|--oldest) refuse "$arg cannot be checked here." ;;
      --*) ;;
      -*[no]*) refuse "$arg cannot be checked here." ;;
    esac; done
  fi
  "$pgrep" "$@" 2>/dev/null
  [ $? -le 1 ] || refuse "Its targets could not be checked (arguments pgrep does not accept)."
}
preview_killall() {
  if [ "$os" = Darwin ]; then
    dry=$("$real" -s "$@" 2>/dev/null)
    [ $? -le 125 ] || refuse "Its targets could not be checked (killall -s failed)."
    [ -n "$dry" ] || return 0
    printf '%s\n' "$dry" | sed -n 's/^kill .* \([0-9][0-9]*\)$/\1/p' | grep . || refuse "Its targets could not be checked (killall -s printed something unknown)."
    return
  fi
  pgrep=$(find_real pgrep)
  [ -n "$pgrep" ] || refuse "pgrep is missing, so its targets cannot be checked."
  skip=0
  for arg in "$@"; do
    if [ "$skip" = 1 ]; then skip=0; continue; fi
    case $arg in
      -s|--signal) skip=1 ;;
      -q|-w|-v|-e|--quiet|--wait|--verbose|--exact) ;;
      -*) is_signal "$arg" || refuse "$arg cannot be checked here." ;;
      */*) refuse "A path cannot be checked here." ;;
      *) "$pgrep" -x -- "$(printf '%s' "$arg" | cut -c1-15 | sed 's/[][\.*^$+?(){}|]/\\&/g')" ;;
    esac
  done
}

case "$tool:$1" in
  killall:-l|killall:--list|killall:-V|killall:--version|killall:-help|pkill:-V|pkill:--version|pkill:--help) exec "$real" "$@" ;;
esac
preview=$(preview_$tool "$@") || exit $?
targets=$(printf '%s\n' "$preview" | awk '{ print $1 }' | grep -E '^[0-9]+$' | sort -un)
[ -z "$preview" ] || [ -n "$targets" ] || refuse "Its targets could not be checked (awk, grep or sort failed)."
[ -n "$targets" ] || exec "$real" "$@"

table=$(ps -axo pid=,ppid=,comm= 2>/dev/null)
[ -n "$table" ] || refuse "The process table could not be read."
# The task a process was started for is in its environment. macOS hides it for system binaries.
marks() {
  if [ "$os" = Darwin ]; then
    ps -axEww -o pid=,command= 2>/dev/null | awk '{
      rest = $0; id = ""
      while ((i = index(rest, " DEV3_TASK_ID=")) > 0) { rest = substr(rest, i + 14); id = rest; sub(/ .*/, "", id) }
      if (id != "") print "M", $1, id
    }'
  else
    grep -a -z -H '^DEV3_TASK_ID=' /proc/[0-9]*/environ 2>/dev/null | tr '\0' '\n' | sed -n 's#^/proc/\([0-9]*\)/environ:DEV3_TASK_ID=#M \1 #p'
  fi
}

# This task always has at least one marked process, its agent, so an empty list means a failed read.
owners=$(marks); unread=
[ -n "$owners" ] || unread="Process owners could not be read, so some of these may be yours."

verdicts=$({
  printf '%s\n' "$table" | sed 's/^/P /'
  printf '%s\n' "$owners"
  printf '%s\n' "$targets" | sed 's/^/T /'
} | awk -v self=$$ -v task="$DEV3_TASK_ID" '
  function shell(pid,  name) {
    name = comm[pid]; sub(/^.*\//, "", name); sub(/^-/, "", name)
    return name ~ /^(sh|bash|zsh|dash|ash|ksh|mksh|fish|tcsh|csh)$/
  }
  # mine: this task. other: another task. unknown: nothing says whose it is.
  function owner(pid,  p, n) {
    if (pid in above) return above[pid]
    for (p = pid; p > 1 && n++ < 64; p = parent[p]) {
      if (p != pid && (p in above)) return p == agent || above[p] == "tool" ? "mine" : "unknown"
      if (p in mark) return mark[p] == task ? "mine" : "other"
      if (comm[p] ~ /(^|\/)tmux/) return "unknown"
    }
    return "unknown"
  }
  $1 == "P" { parent[$2] = $3; name = $0; sub(/^P +[0-9]+ +[0-9]+ +/, "", name); comm[$2] = name }
  $1 == "M" { mark[$2] = $3 }
  $1 == "T" { target[++count] = $2 }
  END {
    # From this script up: the shells of the tool call, then the agent that made it, then its hosts.
    for (p = self; p > 1 && depth++ < 64; p = parent[p]) {
      # Linux names this script after its file, not after sh.
      if (!hosts && (p == self || shell(p))) { above[p] = "tool"; continue }
      if (!hosts && mark[p] == task) agent = p
      hosts = 1; above[p] = "host"
    }
    print "agent", agent ? agent : 0
    # Linux pgrep also lists this script and its own short-lived subshells, which are gone by now.
    for (i = 1; i <= count; i++) print (target[i] == self ? "self" : !(target[i] in parent) ? "gone" : owner(target[i])), target[i]
  }')
# Every target needs a verdict: a check that broke must never pass for "nothing outside".
[ "$(printf '%s\n' "$verdicts" | grep -cE '^(self|gone|tool|mine|other|host|unknown) [0-9]+$')" = "$(printf '%s\n' "$targets" | grep -c .)" ] ||
  refuse "Whose processes these are could not be worked out (awk failed)."

# A person typing in the task terminal, with no agent above the shell, keeps the real tool.
case $verdicts in "agent 0"*) [ -t 0 ] && [ -t 1 ] && exec "$real" "$@" ;; esac

pids_of() { printf '%s\n' "$verdicts" | awk -v kind="$1" '$1 == kind { print $2 }'; }
mine=$(pids_of mine)
outside=$(pids_of other; pids_of host)
# A detached system binary shows no owner, but one working inside the worktree is this task's.
lsof=$(command -v lsof) || [ "$os" != Darwin ] || unread="lsof is missing, so some of these may be yours."
root=$(cd "${"$"}{DEV3_WORKTREE_PATH:-/nonexistent}" 2>/dev/null && pwd -P)
[ "$root" = / ] || [ "$root" = "$(cd "${"$"}{HOME:-/nonexistent}" 2>/dev/null && pwd -P)" ] && root=
for pid in $(pids_of unknown); do
  if [ "$os" = Darwin ]; then cwd=$("$lsof" -a -w -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')
  else cwd=$(readlink "/proc/$pid/cwd" 2>/dev/null); fi
  case $cwd in
    "$root"|"$root"/*) [ -n "$root" ] && { mine="$mine $pid"; continue; } ;;
  esac
  outside="$outside $pid"
done
outside=$(echo $outside); mine=$(echo $mine)
[ -n "$outside" ] || exec "$real" "$@"

show() { ps -ww -o pid=,command= -p "$(echo "$1" | tr ' ' ',')" 2>/dev/null | cut -c1-110 | head -8; }
{
  echo "dev3: it matches $(echo "$outside" | wc -w | tr -d ' ') process(es) outside this task:"
  show "$outside"
  [ -z "$mine" ] || { echo "dev3: and these of this task:"; show "$mine"; }
} >&2
[ "$os" = Darwin ] && [ "$tool" = pkill ] && [ $# -gt 1 ] &&
  echo "dev3: on macOS pkill stops reading options at the first pattern; later words are patterns too." >&2
refuse "${"$"}{unread:-Other agents, dev3 or the user own those.}"
`;

/** Written at every start of either entry. Windows has neither tool. */
export function installAgentKillGuard(dir: string = AGENT_BIN_DIR): void {
	if (process.platform === "win32") return;
	try {
		mkdirSync(dir, { recursive: true });
		for (const tool of GUARDED_TOOLS) {
			const path = `${dir}/${tool}`;
			if (readOrNull(path) !== KILL_GUARD_SCRIPT) {
				const temp = `${path}.${process.pid}.tmp`;
				writeFileSync(temp, KILL_GUARD_SCRIPT);
				chmodSync(temp, 0o755);
				renameSync(temp, path);
			}
			chmodSync(path, 0o755);
		}
	} catch (err) {
		log.warn("Could not install the kill guard; agents keep the plain pkill and killall", { error: String(err) });
	}
}

function readOrNull(path: string): string | null {
	try {
		return readFileSync(path, "utf8");
	} catch {
		return null;
	}
}
