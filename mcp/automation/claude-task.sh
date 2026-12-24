#!/usr/bin/env bash
# Headless Claude tasks, run by cron on the home server:
#   claude-task.sh skim | research | challenge | watch | audit | signals
#                  | trader-news | trader-fundamental
# Each runs one `claude -p` session in the private Personal Investment repo
# (pulled first, committed and pushed after), with the stock-tracker MCP
# server and only the tools that task needs. Instructions:
# mcp/automation/<TASK>.md. Logs: ~/stock-automation/logs/claude-<task>-<date>.log.
#
#   <TASK>_MODEL     overrides the model, e.g. AUDIT_MODEL=claude-opus-5-6
#   RESEARCH_NAMES   full stock reviews per research run (default 3)
#   RESEARCH_FUNDS   fund reviews after them, when any are waiting (default 2)
#   CHALLENGE_NAMES  second reads per challenge run (default 4)
#
# How each run ended goes to ~/stock-automation/status/<task> (health.mjs), and
# a run that failed raises an alert in the app at once.
set -uo pipefail
export PATH="$HOME/.local/node/bin:$HOME/.local/bin:$PATH"
here="$(cd "$(dirname "$0")/.." && pwd)" # mcp/
task="${1:?task}"
# The weekly decision pack was replaced by the skim in December 2026: decisions
# are made when there is money (DECIDE.md). An old cron line runs the skim.
[ "$task" = pack ] && task=skim
TASK="$(tr '[:lower:]-' '[:upper:]_' <<<"$task")"
# Paper-trading Claude traders (mcp/paper) run on their own desk, apart
# from the records, and don't wait for the other tasks.
trader=""
case "$task" in trader-*) trader="claude-${task#trader-}" ;; esac
work="$HOME/stock-automation"
desk="$work/traders/$trader"
pi="${PERSONAL_INVESTMENT_DIR:-$HOME/personal-investment}"
mkdir -p "$work/logs" "$work/status"
log="$work/logs/claude-$task-$(date +%F).log"
if [ -n "$trader" ]; then exec 9>"$work/.$task.lock"; else exec 9>"$work/.claude.lock"; fi # one Claude task at a time (traders apart)
flock -w 7200 9 || { echo "$(date -Is) another Claude task still running" >>"$log"; exit 0; }
export STOCK_API_URL="${STOCK_API_URL:-http://localhost:3005}"
export PERSONAL_INVESTMENT_DIR="$pi"

# One line for health.mjs: state, time, message.
report() {
  printf '%s\t%s\t%s\n' "$1" "$(date -u +%FT%TZ)" "$(tr '\t\n' '  ' <<<"${2:-}" | cut -c1-200)" >"$work/status/$task"
  [ "$1" = ok ] || timeout 300 node "$here/automation/run.mjs" health >>"$log" 2>&1
}

# Models: Sonnet 5.6, except the second read, which stays on Opus so that the
# model checking a review is a stronger one than the model that wrote it.
case "$task" in
  watch) default_model="claude-sonnet-5-6"; minutes=30 ;;
  research) default_model="claude-sonnet-5-6"; minutes=180 ;;
  challenge) default_model="claude-opus-5-6"; minutes=120 ;;
  skim) default_model="claude-sonnet-5-6"; minutes=60 ;;
  audit) default_model="claude-sonnet-5-6"; minutes=120 ;;
  signals) default_model="claude-sonnet-5-6"; minutes=60 ;;
  trader-news) default_model="claude-sonnet-5-6"; minutes=45 ;;
  trader-fundamental) default_model="claude-sonnet-5-6"; minutes=150 ;;
  *) echo "unknown task $task" >>"$log"; exit 2 ;;
esac
model_var="${TASK}_MODEL"
MODEL="${!model_var:-$default_model}"

mcpconf="$work/mcp-stock-tracker.json"
cat >"$mcpconf" <<EOF
{"mcpServers":{"stock-tracker":{"command":"node","args":["$here/server.js"]}}}
EOF

# Read-only market and portfolio tools for every task; writes per task.
READ="mcp__stock-tracker__stock_status,mcp__stock-tracker__get_portfolio,mcp__stock-tracker__get_xray,mcp__stock-tracker__get_performance,mcp__stock-tracker__get_transactions,mcp__stock-tracker__get_fundamentals,mcp__stock-tracker__get_technicals,mcp__stock-tracker__get_fund_holdings,mcp__stock-tracker__get_price_history,mcp__stock-tracker__get_quotes,mcp__stock-tracker__search_assets,mcp__stock-tracker__screen_stocks,mcp__stock-tracker__plan_contribution,mcp__stock-tracker__get_expected_returns,mcp__stock-tracker__get_signal_quality,mcp__stock-tracker__build_model_portfolio,mcp__stock-tracker__get_statements,mcp__stock-tracker__get_data_quality,mcp__stock-tracker__get_jobs,mcp__stock-tracker__get_news,mcp__stock-tracker__get_geo_brief,mcp__stock-tracker__get_risk_register,mcp__stock-tracker__get_research,mcp__stock-tracker__list_insights,mcp__stock-tracker__get_insight,mcp__stock-tracker__find_stocks,mcp__stock-tracker__get_fact_sheet,mcp__stock-tracker__get_fund_facts,mcp__stock-tracker__get_shortlist"
FILES="Read,Write,Edit,Glob,Grep"
# Traders: market and news data only (no portfolio, research, insights,
# signal quality or optimiser), so their record is independent.
MARKET="mcp__stock-tracker__get_fundamentals,mcp__stock-tracker__get_technicals,mcp__stock-tracker__get_fund_holdings,mcp__stock-tracker__get_price_history,mcp__stock-tracker__get_quotes,mcp__stock-tracker__search_assets,mcp__stock-tracker__screen_stocks,mcp__stock-tracker__get_expected_returns,mcp__stock-tracker__get_statements,mcp__stock-tracker__get_data_quality,mcp__stock-tracker__get_news,mcp__stock-tracker__get_geo_brief,mcp__stock-tracker__get_risk_register"
case "$task" in
  watch) TOOLS="$READ,$FILES,mcp__stock-tracker__save_insight" ;;
  skim) TOOLS="$READ,Read,Glob,Grep,mcp__stock-tracker__edit_review_queue" ;;
  research) TOOLS="$READ,$FILES,WebSearch,WebFetch,mcp__stock-tracker__save_review,mcp__stock-tracker__save_fund_review,mcp__stock-tracker__set_fund_composition,mcp__stock-tracker__edit_review_queue,mcp__stock-tracker__drop_from_shortlist" ;;
  audit) TOOLS="$READ,$FILES,WebSearch,mcp__stock-tracker__save_insight,mcp__stock-tracker__run_job,mcp__stock-tracker__retry_statement,mcp__stock-tracker__edit_review_queue,mcp__stock-tracker__set_note" ;;
  challenge) TOOLS="$READ,Read,Glob,Grep,WebSearch,WebFetch,mcp__stock-tracker__record_second_read" ;;
  signals) TOOLS="$READ,$FILES,WebSearch,WebFetch,mcp__stock-tracker__save_insight" ;;
  trader-*) TOOLS="$MARKET,$FILES,WebSearch,WebFetch" ;;
esac

# --rebase: a run that could not push last time still has its commit locally.
[ -z "$trader" ] && { git -C "$pi" pull -q --rebase >>"$log" 2>&1 || echo "$(date -Is) git pull failed" >>"$log"; }

extra=""
if [ "$task" = research ]; then
  extra=" Review at most ${RESEARCH_NAMES:-3} stock(s) this run, then at most ${RESEARCH_FUNDS:-2} fund(s) if any are waiting (FUNDS.md, in the same folder)."
fi
if [ "$task" = challenge ]; then
  # Shortlisted reviews no second session has read yet. None: no session.
  if ! pending="$(node "$here/automation/run.mjs" pending 2>>"$log")"; then
    echo "$(date -Is) could not read the shortlist" >>"$log"
    report failed "could not read the shortlist"
    exit 0
  fi
  pending="$(tr ' ' '\n' <<<"$pending" | head -n "${CHALLENGE_NAMES:-4}" | tr '\n' ' ')"
  if [ -z "${pending// /}" ]; then
    echo "$(date -Is) nothing to read" >>"$log"
    report ok "nothing to read"
    exit 0
  fi
  extra=" Reviews to read this run: ${pending}"
fi
PROMPT="You are running the scheduled '$task' task for the user's investment system, unattended. Read $here/automation/$TASK.md and follow it exactly. Today is $(date +%F). Your working directory is the user's Personal Investment records.$extra End with one line: RESULT <one-sentence summary>."
cwd="$pi"
deny=()
add_dirs=("$here/automation" "$work/logs" "$HOME/stock-news/logs" "$HOME/stock-statements/logs")
if [ -n "$trader" ]; then
  if [ ! -f "$desk/brief.json" ]; then
    echo "$(date -Is) no brief yet (the nightly paper run writes it)" >>"$log"
    report failed "no brief from the paper run"
    exit 0
  fi
  mkdir -p "$desk/theses"
  cwd="$desk"
  add_dirs=("$here/automation")
  # Keep the desk independent: no reading the records, the other desk or the logs.
  other="claude-news"; [ "$trader" = claude-news ] && other="claude-fundamental"
  for d in "$pi" "$work/traders/$other" "$work/logs"; do
    for t in Read Glob Grep Edit Write; do deny+=("$t(/$d/**)"); done
  done
  PROMPT="You are running your scheduled paper-trading session, unattended. Read $here/automation/$TASK.md and follow it exactly. Today is $(date +%F). Your working directory is your trading desk (brief.json, journal.md, theses/); write orders.json there. End with one line: RESULT <one-sentence summary>."
fi
flags=()
[ ${#deny[@]} -gt 0 ] && flags=(--disallowedTools "${deny[@]}")
run() {
  cd "$cwd" && timeout $((minutes * 60)) claude -p "$PROMPT" \
    --model "$MODEL" \
    --mcp-config "$mcpconf" --strict-mcp-config \
    --allowedTools "$TOOLS" \
    --add-dir "${add_dirs[@]}" \
    ${flags[@]+"${flags[@]}"} 2>&1
}
echo "$(date -Is) start: model $MODEL" >>"$log"
out="$(run)"
code=$?
# Usage limit: the 5-hour window ("resets 1:10am (UTC)") or the weekly one
# ("resets Nov 18, 8am (UTC)"). Wait for the reset if it is under 6 hours
# away, and try once more.
t="$(grep -oE 'resets ([A-Z][a-z]{2} [0-9]{1,2}, )?[0-9]{1,2}(:[0-9]{2})?(am|pm) \(UTC\)' <<<"$out" | head -1 | sed -E 's/^resets //; s/ \(UTC\)$//; s/,//')"
if [ -n "$t" ] && ! grep -q 'RESULT ' <<<"$out"; then
  case "$t" in
    [A-Z]*) target="$(date -u -d "$t" +%s)" ;; # dated: the weekly reset
    *) target="$(date -u -d "today $t" +%s)"; [ "$target" -le "$(date +%s)" ] && target=$((target + 86400)) ;;
  esac
  if [ $((target - $(date +%s))) -lt 21600 ]; then
    echo "$(date -Is) usage limit; waiting until $t UTC" >>"$log"
    sleep $((target - $(date +%s) + 120))
    out="$(run)"
    code=$?
  fi
fi
result="$(grep -o 'RESULT .*' <<<"$out" | tail -1)"
echo "$(date -Is) exit $code ${result:-no result line}" >>"$log"
[ -z "$result" ] && printf '%s\n' "$out" | tail -40 >>"$log"
if [ -n "$result" ]; then
  report ok "$result"
elif [ "$code" -eq 124 ]; then
  report timeout "after $minutes minutes"
elif grep -qiE 'resets .*\(UTC\)|usage limit' <<<"$out"; then
  report limit "$(tail -1 <<<"$out")"
elif grep -qiE 'setup-token|/login|log ?in|OAuth|authenticat|401' <<<"$(tail -5 <<<"$out")"; then
  report login "$(tail -1 <<<"$out")"
else
  report failed "exit $code: $(tail -1 <<<"$out")"
fi

# Commit and push what the session wrote.
if [ -z "$trader" ] && [ -n "$(git -C "$pi" status --porcelain)" ]; then
  git -C "$pi" add -A
  git -C "$pi" commit -q -m "Automated $task, $(date +%F)

${result:-no result line}" >>"$log" 2>&1
  # Someone may have pushed while the session ran: rebase on top, then push.
  { git -C "$pi" pull -q --rebase && git -C "$pi" push -q; } >>"$log" 2>&1 || echo "$(date -Is) git push failed" >>"$log"
fi
find "$work/logs" -name '*.log' -mtime +60 -delete
exit 0
