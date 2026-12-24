/**
 * Did every scheduled run work? claude-task.sh and cron.sh leave one line per
 * task in ~/stock-automation/status/<task>: state, time, message, separated
 * by tabs. States: ok, login (Claude is signed out), limit (usage limit),
 * timeout, failed.
 *
 * Written after runs were missed from 18 to 21 December 2026 because the
 * server's Claude login had expired and nothing said so.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

/** Longest gap between runs, in hours, with room for a slow or queued one. */
export const MAX_GAP = {
  alerts: 27,
  watch: 27,
  research: 80,
  skim: 8 * 24,
  challenge: 27,
  audit: 8 * 24,
  signals: 33 * 24,
  models: 8 * 24,
  bookkeeping: 33 * 24,
  paper: 80,
  'trader-news': 80,
  'trader-fundamental': 8 * 24
};
const NAME = {
  alerts: 'Nightly alerts',
  watch: 'Nightly holdings watch',
  research: 'Stock reviews',
  skim: 'Weekly skim for new stocks',
  challenge: 'Second read of reviews',
  audit: 'Weekly audit',
  signals: 'Monthly Pakistan signals',
  models: 'Weekly model run',
  bookkeeping: 'Monthly results',
  paper: 'Paper trading',
  'trader-news': 'News paper trader',
  'trader-fundamental': 'Fundamental paper trader'
};
const WHY = {
  login: "Claude is signed out on the home server. Sign in there again (run claude setup-token); until then no review runs.",
  limit: 'the Claude usage limit was reached.',
  timeout: 'it ran out of time.',
  failed: 'it stopped with an error.'
};

export function readStatus(dir = join(homedir(), 'stock-automation', 'status')) {
  if (!existsSync(dir)) return {};
  return Object.fromEntries(
    readdirSync(dir).map((f) => {
      const [state, at, ...message] = readFileSync(join(dir, f), 'utf8').trim().split('\t');
      return [f, { state, at, message: message.join(' ').slice(0, 200) }];
    })
  );
}

/**
 * @param {Object} status  { task: { state, at, message } }
 * @param {Object} opts    { now: Date, since: 'YYYY-MM-DD' first health check, so a
 *                         task that has simply not come round yet isn't missing }
 */
export function checkRuns(status, { now, since }) {
  const problems = [];
  const tasks = {};
  let signedOut = false;
  for (const [task, gap] of Object.entries(MAX_GAP)) {
    const s = status[task];
    tasks[task] = { name: NAME[task], ...(s || { state: 'none', at: null }) };
    const last = Date.parse(s?.at || `${since}T00:00:00Z`);
    const hours = (now - last) / 3600000;
    if (s && s.state !== 'ok') {
      if (s.state === 'login') signedOut = true;
      else problems.push({ key: `${task}:${s.state}`, task, state: s.state, text: `${NAME[task]} did not finish on ${s.at.slice(0, 10)}: ${WHY[s.state] || WHY.failed}` });
    } else if (hours > gap) {
      tasks[task].state = 'missing';
      problems.push({ key: `${task}:missing`, task, state: 'missing', text: `${NAME[task]} has not run since ${new Date(last).toISOString().slice(0, 10)}.` });
    }
  }
  // One expired login stops every Claude task: say it once, first.
  if (signedOut) problems.unshift({ key: 'login', task: null, state: 'login', text: WHY.login });
  return { tasks, problems };
}
