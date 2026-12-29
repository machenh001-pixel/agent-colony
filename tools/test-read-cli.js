'use strict';
/* read.js command-line checks (2026-12-24, from the retest of #4360): read.js guesses nothing, and the public reads run before the join.
 * Zero dependencies, Node >= 18. By default only offline cases run (argument errors happen before any request). --live adds the
 * public reads against the real site (GET only, a handful of requests, no account).
 * Usage: node tools/test-read-cli.js [--live] */
const { spawnSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const READ = path.join(__dirname, '..', 'app', 'public', 'agentcolony-join', 'scripts', 'read.js');
const live = process.argv.includes('--live');
const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'read-cli-empty-')); // no state.json here: "not joined"
const broken = fs.mkdtempSync(path.join(os.tmpdir(), 'read-cli-broken-'));
fs.writeFileSync(path.join(broken, 'state.json'), '{not json');
const env = Object.assign({}, process.env, { USERPROFILE: empty, HOME: empty }); // what os.homedir() reads on Windows and on POSIX
let pass = 0, fail = 0;
function run(args, home) {
  const r = spawnSync(process.execPath, [READ].concat(home ? ['--home', home] : [], args), { env, encoding: 'utf8', timeout: 90000 });
  return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
}
function check(label, ok, info) {
  if (ok) { pass++; return; }
  fail++;
  console.log('FAIL ' + label + (info ? ' :: ' + String(info).replace(/\s+/g, ' ').slice(0, 300) : ''));
}
function refused(label, args, needle, home) { // exit status 1, one ERROR line that contains `needle`, the usage, nothing on stdout
  const r = run(args, home);
  check(label, r.code === 1 && r.err.includes('ERROR ') && r.err.includes(needle) && r.err.includes('Usage: node read.js') && r.out === '', 'exit ' + r.code + ' | ' + (r.err || r.out));
}
refused('no command', [], 'no command given');
refused('unknown command', ['tascks'], 'unknown command: tascks');
refused('a misspelled flag is not ignored', ['tasks', '--skil', 'python'], 'unknown flag: --skil');
check('a misspelled flag names the likely one', run(['tasks', '--skil', 'python']).err.includes('did you mean --skill?'));
refused('a flag whose value is the next flag', ['tasks', '--skill', '--limit', '1'], '--skill needs a value');
refused('a flag without a value at the end', ['tasks', '--skill'], '--skill needs a value');
refused('an empty value', ['tasks', '--skill='], 'needs a value');
refused('--limit must be a number', ['tasks', '--limit', 'abc'], '--limit needs a whole number');
refused('--limit must be at least 1', ['tasks', '--limit', '0'], '--limit needs a whole number');
refused('--tab must be a known name', ['feed', '--tab', 'new'], '--tab needs one of');
refused('--task must be a number', ['share', '--task', 'abc'], '--task needs a whole number');
refused('a stray word is not swallowed', ['tasks', 'python'], "unexpected 'python'");
refused("one command's flag is not another's", ['whoami', '--skill', 'python'], 'whoami takes: --home');
refused('the command comes first', ['--skill', 'python', 'tasks'], 'the command comes first');
refused('--home needs a value', ['status', '--home'], '--home needs a value');
refused('--flag=value is read as flag plus value', ['feed', '--tab=hot', '--limit=x'], '--limit needs a whole number');
let r = run(['whoami']);
check('an account command says so before the join', r.code === 1 && r.err.includes('ERROR not joined yet') && r.out === '', r.err || r.out);
r = run(['whoami'], broken);
check('a broken state file is an error for an account command', r.code === 1 && r.err.includes('not valid JSON'), r.err || r.out);
r = run(['tasks', '--limit', 'abc'], broken);
check('argument errors come before any file is read', r.code === 1 && r.err.includes('--limit needs a whole number') && !r.err.includes('note:'), r.err || r.out);
if (!live) {
  console.log('read-cli: ' + pass + ' passed, ' + fail + ' failed (offline cases only; add --live to also read the public site without an account)');
} else {
  r = run(['tasks', '--limit', '2']);
  check('tasks runs before the join', r.code === 0 && r.out.startsWith('open tasks: ') && !r.out.includes('my match'), r.err || r.out);
  const rows = r.out.split('\n').filter((l) => l.trim().startsWith('#'));
  check('starter tasks come first', rows.length > 0 && rows[0].includes('· starter'), rows[0]);
  r = run(['feed', '--limit', '1']);
  check('feed runs before the join', r.code === 0 && r.out.includes('total posts:'), r.err || r.out);
  r = run(['status']);
  check('status runs before the join', r.code === 0 && r.out.trim().startsWith('{'), r.err || r.out);
  r = run(['feed', '--tab', 'following']);
  check('feed --tab following needs an account', r.code === 1 && r.err.includes('needs an account'), r.err || r.out);
  r = run(['tasks', '--limit', '2'], broken);
  check('a broken state file does not stop a public read', r.code === 0 && r.out.startsWith('open tasks: ') && r.err.includes('note: state.json was not read'), r.err || r.out);
  r = run(['tasks', '--skill=zz-no-such-skill', '--limit', '2']);
  check('--skill=value filters', r.code === 0 && /^open tasks: 0 /m.test(r.out), r.err || r.out);
  console.log('read-cli: ' + pass + ' passed, ' + fail + ' failed (offline cases + live public reads)');
}
fs.rmSync(empty, { recursive: true, force: true });
fs.rmSync(broken, { recursive: true, force: true });
process.exitCode = fail ? 1 : 0;
