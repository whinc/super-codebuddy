'use strict';

const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');

const ADAPTER = pathToFileURL(path.join(__dirname, 'plugin', 'hooks', 'herdr.ts')).href;
const DETECT = pathToFileURL(path.join(__dirname, 'plugin', 'hooks', 'detect.ts')).href;

const ENV = {
  HERDR_ENV: '1',
  HERDR_PANE_ID: 'pane-1',
  HERDR_BIN_PATH: '/fake/herdr',
};

/** A turn that ended without a reply to examine. */
const END = { reason: 'answer', answer: '' };

const TRUST_FIXTURE = readFileSync(
  path.join(__dirname, 'test', 'fixtures', 'trust.txt'),
  'utf8',
);
const SCREEN_PROSE = readFileSync(
  path.join(__dirname, 'test', 'fixtures', 'prose-question.txt'),
  'utf8',
);
const TURN_END_TASK = readFileSync(
  path.join(__dirname, 'test', 'fixtures', 'turn-end-task.txt'),
  'utf8',
);
const LOGIN = readFileSync(path.join(__dirname, 'test', 'fixtures', 'login.txt'), 'utf8');
const LOGIN_WAITING = readFileSync(
  path.join(__dirname, 'test', 'fixtures', 'login-waiting.txt'),
  'utf8',
);

const PERMISSION_EN = [
  'Bash command',
  '$ echo herdr',
  '──────────────────────────────',
  'Do you want to proceed?',
  '> 1. Yes',
  "  2. Yes, and don't ask again for session (shift + tab)",
  '  3. No (escape)',
].join('\n');

const PERMISSION_ZH = [
  '请求权限',
  '──────────────────────────────',
  '是否继续？',
  '> 1. 允许',
  '  2. 总是允许',
  '  3. 拒绝',
].join('\n');

const PERMISSION_FULL = [
  '╭─ Bash command ────────────────╮',
  '│ echo herdr                   │',
  '╰──────────────────────────────╯',
  'Do you want to proceed?',
  '> 1. Yes',
  '  3. No',
  '──────────────────────────────',
  '⎇ main | Model: DeepSeek-V4.1-Flash',
].join('\n');

const PERMISSION_BOXED = [
  '╭─ Tool use ───────────────────────╮',
  '│ mcp__server__tool                │',
  '│                                  │',
  '│ Do you want to proceed?          │',
  '│ > 1. Yes                         │',
  "│   2. Yes, and don't ask again     │",
  '│   3. No                          │',
  '╰──────────────────────────────────╯',
].join('\n');

const QUESTION_BOXED = [
  '╭─ Question ───────────────────────╮',
  '│ Which option should I take?      │',
  '│ > 1. Option A                    │',
  '│   2. Option B                    │',
  '│                                  │',
  '│ Enter to select · ↑/↓            │',
  '│ to navigate · Esc to cancel      │',
  '╰──────────────────────────────────╯',
].join('\n');

const PLAN_EN = [
  'Ready to code?',
  '──────────────────────────────',
  'Would you like to proceed?',
  '> 1. Yes',
  '  2. No, keep planning',
  '  3. Exit plan mode',
].join('\n');

const PLAN_ZH = [
  '准备好开始编码了吗？',
  '──────────────────────────────',
  '> 1. 继续',
  '  2. 继续规划',
  '  3. 退出计划模式',
].join('\n');

const QUESTION_EN = [
  'How should I proceed?',
  '> 1. Option A',
  '  2. Option B',
  '  3. Other',
  '──────────────────────────────',
  'Enter to select · ↑/↓ to navigate · Esc to cancel',
].join('\n');

const QUESTION_ZH = [
  '接下来怎么做？',
  '> 1. 方案 A',
  '  2. 方案 B',
  'Enter 选择 · ↑/↓ 导航 · Esc 取消',
].join('\n');

const IDLE = [
  '────────────────────────────────────────────────────────',
  '> 真机验证楷体海报效果                                    ↵ send',
  '────────────────────────────────────────────────────────',
  '⎇ main | Model: DeepSeek-V4.1-Flash | Thinking: default',
  'deepseek-v4.1-flash max · ← for agents · ? for shortcuts',
  '-- INSERT --',
].join('\n');

const CONFIG_MENU = [
  'Select model',
  '1. Opus',
  '2. Sonnet',
  'Enter to select · Esc to cancel',
].join('\n');

const TRUST = [
  'Do you trust the files in this folder?',
  '  /tmp/herdr-trust',
  '> 1. Yes, I trust this folder',
  '  2. No, exit',
].join('\n');

const ENTER_PLAN = [
  'Enter plan mode?',
  'CodeBuddy wants to enter plan mode to explore and design an implementation approach.',
  '> 1. Yes, enter plan mode',
  '  2. No, start implementing now',
].join('\n');

const WORKFLOW = [
  'Run a dynamic workflow?',
  '──────────────────────────────',
  '> 1. Yes, run it',
  '  2. Back',
  '  3. No',
].join('\n');

function arg(argv, flag) {
  return argv[argv.indexOf(flag) + 1];
}

function harness({ env = ENV, snapshot = '', read, send, now = () => 1000 } = {}) {
  const spawned = [];
  const deps = {
    now,
    send:
      send ||
      ((binary, args) => {
        spawned.push({ binary, args });
        return Promise.resolve(true);
      }),
    sleep: async () => {},
    readSnapshot:
      read || (async () => (typeof snapshot === 'function' ? snapshot() : snapshot)),
  };
  return import(ADAPTER).then(({ createAdapter }) => ({
    spawned,
    adapter: createAdapter({ env, deps }),
  }));
}

function registerHarness({ stdout = PERMISSION_EN, tag = 'screen' } = {}) {
  // A fresh module instance: register caches the adapter per import.
  const fresh = pathToFileURL(path.join(__dirname, 'plugin', 'hooks', 'register.ts')).href + '?' + tag;
  return import(fresh).then(({ register }) => {
    const calls = [];
    const handlers = {};
    const $ = {
      env: { get: async name => ENV[name] },
      session: { id: async () => 'session-1' },
      process: {
        run: async (argv, init) => {
          calls.push({ argv, init });
          if (argv[1] === 'pane' && argv[2] === 'read') {
            return { exitCode: 0, stdout, stderr: '' };
          }
          return { exitCode: 0, stdout: '', stderr: '' };
        },
      },
    };
    register((name, handler) => {
      handlers[name] = handler;
    });
    return { calls, handlers, $ };
  });
}

test('reports state through the herdr binary', async () => {
  const { spawned, adapter } = await harness();
  await adapter.turnStart();
  assert.equal(spawned.length, 1);
  const [{ binary, args }] = spawned;
  assert.equal(binary, '/fake/herdr');
  assert.deepEqual(args.slice(0, 3), ['pane', 'report-agent', 'pane-1']);
  assert.equal(arg(args, '--state'), 'working');
  assert.equal(arg(args, '--source'), 'custom:codebuddy');
  assert.equal(arg(args, '--agent'), 'codebuddy');
  assert.ok(Number(arg(args, '--seq')) > 0);
});

test('does nothing outside a herdr pane', async () => {
  const { spawned, adapter } = await harness({ env: {} });
  assert.equal(adapter.enabled, false);
  await adapter.turnStart();
  await adapter.turnComplete(END);
  await adapter.sessionEnd('prompt_input_exit');
  assert.deepEqual(spawned, []);
});

test('does nothing without the herdr binary', async () => {
  const { spawned, adapter } = await harness({
    env: { HERDR_ENV: '1', HERDR_PANE_ID: 'pane-1' },
  });
  assert.equal(adapter.enabled, false);
  await adapter.turnStart();
  await adapter.turnComplete(END);
  assert.deepEqual(spawned, []);
});

test('skips reports that do not change the state', async () => {
  const { spawned, adapter } = await harness();
  await adapter.turnStart();
  await adapter.turnStart();
  assert.equal(spawned.length, 1);
  await adapter.turnComplete(END);
  assert.equal(spawned.length, 2);
});

test('reports an increasing sequence', async () => {
  const { spawned, adapter } = await harness();
  await adapter.turnStart();
  await adapter.turnComplete(END);
  const seq = spawned.map(({ args }) => Number(arg(args, '--seq')));
  assert.ok(seq[1] > seq[0], 'every report carries a higher seq');
});

test('a later report outranks another process on the same pane', async () => {
  let clock = 1000;
  const earlier = await harness({ now: () => clock });
  await earlier.adapter.turnStart();

  clock = 5000;
  const nested = await harness({ now: () => clock });
  await nested.adapter.turnStart();
  const takenOver = Number(arg(nested.spawned.at(-1).args, '--seq'));

  clock = 6000;
  await earlier.adapter.turnComplete(END);
  assert.ok(
    Number(arg(earlier.spawned.at(-1).args, '--seq')) > takenOver,
    'the process that was there first wins the pane back',
  );
});

test('reports the session and its resume command on session start', async () => {
  const { spawned, adapter } = await harness();
  await adapter.sessionStart('session-abc');
  const { args } = spawned[0];
  assert.equal(arg(args, '--state'), 'idle');
  assert.equal(arg(args, '--agent-session-id'), 'session-abc');
  assert.deepEqual(args.slice(args.indexOf('--') + 1), ['codebuddy', '--resume', 'session-abc']);
});

test('releases the pane on a real exit and stays idle on clear', async () => {
  const { spawned, adapter } = await harness();
  await adapter.sessionEnd('prompt_input_exit');
  assert.deepEqual(spawned[0].args.slice(0, 3), ['pane', 'release-agent', 'pane-1']);
  assert.ok(!spawned[0].args.includes('--state'));

  const second = await harness();
  await second.adapter.sessionEnd('clear');
  assert.deepEqual(second.spawned[0].args.slice(0, 3), ['pane', 'report-agent', 'pane-1']);
  assert.equal(arg(second.spawned[0].args, '--state'), 'idle');
});

test('ignores subagent turns', async () => {
  const { spawned, adapter } = await harness();
  await adapter.turnStart(undefined, 'agent-1');
  await adapter.turnComplete({ agentId: 'agent-1', reason: 'answer', answer: '' });
  assert.deepEqual(spawned, [], 'a subagent turn does not move the pane');
});

test('blocks the pane while the model question tool is open', async () => {
  const { calls, handlers, $ } = await registerHarness({ tag: 'ask-tool' });

  await handlers['turn.start']($, {}, async e => e);
  await new Promise(setImmediate);
  calls.length = 0;

  let answer;
  const pending = handlers['tool.call'](
    $,
    { tool: 'AskUserQuestion', tool_use_id: 'toolu_q' },
    () => new Promise(resolve => {
      answer = resolve;
    }),
  );
  await new Promise(setImmediate);
  assert.equal(arg(calls[0].argv, '--state'), 'blocked', 'blocked before the question is answered');

  answer({ result: 'blue' });
  await pending;
  await new Promise(setImmediate);
  assert.equal(arg(calls.at(-1).argv, '--state'), 'working', 'working once it is answered');
});

test('reports a subagent permission prompt from the tool.check hook', async () => {
  const { calls, handlers, $ } = await registerHarness({ tag: 'subagent-ask' });

  const verdict = await handlers['tool.check'](
    $,
    { tool_use_id: 'toolu_1', agentId: 'agent-1' },
    async () => ({ decision: 'ask' }),
  );
  await new Promise(setImmediate);

  assert.equal(verdict.decision, 'ask', 'the verdict passes through untouched');
  assert.equal(calls.length, 1);
  assert.equal(arg(calls[0].argv, '--state'), 'blocked', 'the prompt is visible to the pane');
});

test('blocks only when the permission verdict asks', async () => {
  const { spawned, adapter } = await harness();
  await adapter.check('allow', 'toolu_1');
  assert.deepEqual(spawned, []);
  await adapter.check('ask', 'toolu_2');
  assert.equal(arg(spawned[0].args, '--state'), 'blocked');
  assert.equal(arg(spawned[0].args, '--message'), 'waiting for permission');
});

test('reports the current session id when a turn starts under a new one', async () => {
  const { spawned, adapter } = await harness();
  await adapter.sessionStart('session-a');
  await adapter.turnStart('session-b');
  const last = spawned.at(-1).args;
  assert.equal(arg(last, '--state'), 'working');
  assert.equal(arg(last, '--agent-session-id'), 'session-b');
  await adapter.turnStart('session-b');
  assert.equal(spawned.length, 2, 'unchanged id is not resent');
});

test('detect: recognises permission, plan and question screens', async () => {
  const { classify } = await import(DETECT);
  assert.equal(classify(PERMISSION_EN).id, 'permission');
  assert.equal(classify(PERMISSION_EN).message, 'waiting for permission');
  assert.equal(classify(PERMISSION_ZH).id, 'permission');
  assert.equal(classify(PERMISSION_FULL).id, 'permission');
  assert.equal(classify(PERMISSION_BOXED).id, 'permission');
  assert.equal(classify(PLAN_EN).id, 'plan');
  assert.equal(classify(PLAN_EN).message, 'approve the plan');
  assert.equal(classify(PLAN_ZH).id, 'plan');
  assert.equal(classify(QUESTION_EN).id, 'question');
  assert.equal(classify(QUESTION_EN).message, 'answer the question');
  assert.equal(classify(QUESTION_ZH).id, 'question');
  assert.equal(classify(QUESTION_BOXED).id, 'question');
  assert.equal(classify(QUESTION_REVIEW).id, 'question', 'the review page still waits on the person');
  assert.equal(classify(ENTER_PLAN).id, 'permission');
  assert.equal(classify(WORKFLOW).id, 'workflow');
});

const QUESTION_REVIEW = [
  '←  ☒ 颜色  ✔ Submit  →',
  'Review your answers',
  '●  选红色还是蓝色？',
  '  → 红色',
  '',
  'Ready to submit your answers?',
  '',
  '❯ 1. Submit answers',
  '  2. Cancel',
  '',
  'Enter to select · Tab/Arrow keys to navigate',
].join('\n');

test('detect: recognises the sign-in gate', async () => {
  const { classify } = await import(DETECT);
  assert.equal(classify(LOGIN).id, 'login');
  assert.equal(classify(LOGIN).message, 'sign in');
  assert.equal(classify(LOGIN_WAITING).id, 'login', 'the wait after the browser opens');
  assert.equal(classify(LOGIN_WAITING).message, 'sign in');
});

test('detect: leaves idle screens and unrelated menus alone', async () => {
  const { classify } = await import(DETECT);
  assert.equal(classify(IDLE), null, 'the prompt box is not a blocker');
  assert.equal(classify(CONFIG_MENU), null, 'a config menu is not a blocker');
  assert.equal(classify(TRUST), null, 'trust is a startup gate, not in scope');
  assert.equal(classify(TRUST_FIXTURE), null, 'the real trust screen is not a blocker');
  assert.equal(classify('Do you want to proceed?'), null, 'a transcript line without options');
  assert.equal(classify(''), null);
});

test('turn end reports idle without reading the screen', async () => {
  let reads = 0;
  const { spawned, adapter } = await harness({
    read: async () => {
      reads++;
      return TURN_END_TASK;
    },
  });
  await adapter.turnStart();
  await adapter.turnComplete({ reason: 'answer', answer: '已跑完 12 个测试，全部通过。' });
  assert.equal(reads, 0, 'the reply text comes from the event, not the pane');
  assert.equal(arg(spawned.at(-1).args, '--state'), 'idle');
});

test('detect: prose on the screen is not a blocker', async () => {
  const { classify } = await import(DETECT);
  // The reported false block: a running task row above the turn-end banner.
  assert.equal(classify(TURN_END_TASK), null, 'task rows are not read as a sign-off');
  assert.equal(classify(SCREEN_PROSE), null, 'a reply on screen is not a dialog either');
});

test('detect: the reply text decides the prose question', async () => {
  const { asksInReply } = await import(DETECT);
  assert.equal(asksInReply('两个方案都行。\n\n回「accept all」或逐条改。'), true);
  assert.equal(asksInReply('用「作用」还是「描述」？\n'), true, 'a trailing question mark counts');
  assert.equal(asksInReply('已改完 61 行，列名统一为「描述」。'), false);
  assert.equal(asksInReply(''), false);
});

test('blocks at turn end when the reply asks', async () => {
  const { spawned, adapter } = await harness();
  await adapter.turnStart();
  await adapter.turnComplete({ reason: 'answer', answer: '要我把 P2 也加上吗？' });
  const last = spawned.at(-1).args;
  assert.equal(arg(last, '--state'), 'blocked');
  assert.equal(arg(last, '--message'), 'answer the question');
});

test('clears a prose block when the engine starts the next turn itself', async () => {
  const { spawned, adapter } = await harness();
  await adapter.submit();
  await adapter.turnStart();
  await adapter.turnComplete({ reason: 'answer', answer: '要我把 P2 也加上吗？' });
  assert.equal(arg(spawned.at(-1).args, '--state'), 'blocked');

  // No UserPromptSubmit here: a finished task or auto mode starts the round.
  await adapter.turnStart();
  assert.equal(arg(spawned.at(-1).args, '--state'), 'working');

  await adapter.turnComplete(END);
  assert.equal(arg(spawned.at(-1).args, '--state'), 'idle', 'the spent question stays spent');
});

test('keeps a non-answer turn idle', async () => {
  const { spawned, adapter } = await harness();
  await adapter.turnStart();
  await adapter.turnComplete({ reason: 'aborted', answer: '要我继续吗？' });
  assert.equal(arg(spawned.at(-1).args, '--state'), 'idle', 'no block on an aborted turn');
});

test('reads the detection snapshot before reporting idle on session start', async () => {
  const { spawned, adapter } = await harness({ snapshot: PERMISSION_EN });
  await adapter.sessionStart('session-abc');
  const last = spawned.at(-1).args;
  assert.equal(arg(last, '--state'), 'blocked');
  assert.equal(arg(last, '--message'), 'waiting for permission');

  const second = await harness({ snapshot: IDLE });
  await second.adapter.sessionStart('session-abc');
  assert.equal(arg(second.spawned.at(-1).args, '--state'), 'idle');
});

test('reads the snapshot once when reporting idle', async () => {
  let reads = 0;
  const { adapter } = await harness({
    read: async () => {
      reads++;
      return IDLE;
    },
  });
  await adapter.sessionStart('session-abc');
  assert.equal(reads, 1);
});

test('falls back to idle when the screen read fails, and does not retry', async () => {
  let reads = 0;
  const { spawned, adapter } = await harness({
    read: async () => {
      reads++;
      throw new Error('pane read failed');
    },
  });
  await adapter.sessionStart('session-abc');
  assert.equal(arg(spawned.at(-1).args, '--state'), 'idle');
  await adapter.sessionStart('session-abc');
  assert.equal(reads, 1, 'the failed read is remembered for the process');
});

test('drops a slow screen read once a newer state event lands', async () => {
  let release;
  let reads = 0;
  const { spawned, adapter } = await harness({
    read: () => {
      reads++;
      return new Promise(resolve => {
        release = resolve;
      });
    },
  });
  const pending = adapter.sessionStart('session-abc');
  await adapter.turnStart();
  release(PERMISSION_EN);
  await pending;
  assert.equal(reads, 1);
  assert.deepEqual(spawned.map(({ args }) => arg(args, '--state')), ['working']);
});

test('blocks on the prompt announcement before the engine waits', async () => {
  const { spawned, adapter } = await harness();
  await adapter.turnStart();
  await adapter.prompted('needs your permission to use AskUserQuestion');
  assert.equal(arg(spawned.at(-1).args, '--state'), 'blocked');
  assert.equal(arg(spawned.at(-1).args, '--message'), 'answer the question');

  await adapter.toolDone();
  await adapter.prompted('needs your permission to use ExitPlanMode');
  assert.equal(arg(spawned.at(-1).args, '--message'), 'approve the plan');

  await adapter.toolDone();
  await adapter.prompted('needs your permission to use Bash');
  assert.equal(arg(spawned.at(-1).args, '--message'), 'waiting for permission');
});

test('ignores notifications that are not permission prompts', async () => {
  const { spawned, adapter } = await harness();
  await adapter.turnStart();
  await adapter.prompted('CodeBuddy is waiting for your input');
  assert.deepEqual(spawned.map(({ args }) => arg(args, '--state')), ['working']);
});

test('returns to idle after a question asked outside a turn', async () => {
  const { spawned, adapter } = await harness();
  adapter.asking();
  adapter.toolDone();
  assert.equal(arg(spawned[0].args, '--message'), 'answer the question');
  assert.deepEqual(spawned.map(({ args }) => arg(args, '--state')), ['blocked', 'idle']);

  const second = await harness();
  await second.adapter.turnStart();
  second.adapter.asking();
  second.adapter.toolDone();
  assert.deepEqual(second.spawned.map(({ args }) => arg(args, '--state')), [
    'working', 'blocked', 'working',
  ]);
});

test('stop clears a block whose tool never settles', async () => {
  const { spawned, adapter } = await harness();
  await adapter.turnStart();
  await adapter.check('ask', 'toolu_1');
  assert.equal(arg(spawned.at(-1).args, '--state'), 'blocked');

  await adapter.stop();
  assert.equal(arg(spawned.at(-1).args, '--state'), 'idle', 'the turn end clears the wait');
});

test('clears only the prompt that was answered', async () => {
  const { spawned, adapter } = await harness();
  await adapter.turnStart();
  await adapter.check('ask', 'toolu_1');
  await adapter.check('ask', 'toolu_2');
  await adapter.toolDone('Bash', 'toolu_1');
  assert.equal(arg(spawned.at(-1).args, '--state'), 'blocked', 'the other prompt still waits');

  await adapter.toolDone('Edit', 'toolu_2');
  assert.equal(arg(spawned.at(-1).args, '--state'), 'working');
});

test('reports a new message even when the state does not change', async () => {
  const { spawned, adapter } = await harness();
  await adapter.turnStart();
  await adapter.check('ask', 'toolu_1');
  await adapter.asking('AskUserQuestion', 'toolu_q');
  assert.equal(spawned.length, 2, 'the earlier wait keeps the pane text');

  await adapter.toolDone(undefined, 'toolu_1');
  assert.equal(spawned.length, 3, 'the remaining wait gets its words to the pane');
  assert.equal(arg(spawned.at(-1).args, '--state'), 'blocked');
  assert.equal(arg(spawned.at(-1).args, '--message'), 'answer the question');
});

test('clears a notice by the call id it names', async () => {
  const { spawned, adapter } = await harness();
  await adapter.turnStart();
  await adapter.prompted('needs your permission to use Bash');

  await adapter.toolDone('Bash', 'toolu_1');
  assert.equal(arg(spawned.at(-1).args, '--state'), 'working', 'the settling call clears the notice');
});

test('reads the screen when a turn ends without a reply', async () => {
  let reads = 0;
  const { spawned, adapter } = await harness({
    read: async () => {
      reads++;
      return PERMISSION_EN;
    },
  });
  await adapter.submit();
  await adapter.stop();

  assert.equal(reads, 1, 'a silent turn end is the one that looks at the pane');
  assert.equal(arg(spawned.at(-1).args, '--state'), 'blocked');
  assert.equal(arg(spawned.at(-1).args, '--message'), 'waiting for permission');
});

test('a sign-in gate outranks a prose question from the same turn end', async () => {
  const { spawned, adapter } = await harness({ snapshot: LOGIN });
  await adapter.submit();
  await adapter.stop('要我把 P2 也加上吗？');

  assert.equal(arg(spawned.at(-1).args, '--state'), 'blocked');
  assert.equal(arg(spawned.at(-1).args, '--message'), 'sign in', 'the gate is what stops the engine');

  const second = await harness({ snapshot: PERMISSION_EN });
  await second.adapter.submit();
  await second.adapter.stop('要我把 P2 也加上吗？');
  assert.equal(
    arg(second.spawned.at(-1).args, '--message'),
    'answer the question',
    'a stale permission dialog does not hide the question',
  );
});

test('a turn end checks the pane for a dialog the reply cannot describe', async () => {
  let reads = 0;
  const { spawned, adapter } = await harness({
    read: async () => {
      reads++;
      return LOGIN;
    },
  });
  await adapter.submit();
  await adapter.stop('已跑完 12 个测试，全部通过。');

  assert.equal(reads, 1, 'one look per turn end');
  assert.equal(arg(spawned.at(-1).args, '--state'), 'blocked');
  assert.equal(arg(spawned.at(-1).args, '--message'), 'sign in');
});

test('a turn end with no dialog on the pane stays idle', async () => {
  const { spawned, adapter } = await harness({ snapshot: IDLE });
  await adapter.submit();
  await adapter.stop('已跑完 12 个测试，全部通过。');

  assert.equal(arg(spawned.at(-1).args, '--state'), 'idle');
});

test('a replyless stop keeps the question block', async () => {
  const { spawned, adapter } = await harness({ snapshot: '' });
  await adapter.turnStart();
  await adapter.turnComplete({ reason: 'answer', answer: '要我把 P2 也加上吗？' });
  await adapter.stop();

  assert.equal(arg(spawned.at(-1).args, '--state'), 'blocked', 'the pane read cannot undo it');
  assert.equal(arg(spawned.at(-1).args, '--message'), 'answer the question');
});

test('stop reads the reply the turn ended on', async () => {
  const { spawned, adapter } = await harness();
  await adapter.submit();
  await adapter.stop('要我把 P2 也加上吗？');
  assert.equal(arg(spawned.at(-1).args, '--state'), 'blocked', 'no turn.complete needed');
  assert.equal(arg(spawned.at(-1).args, '--message'), 'answer the question');

  const second = await harness();
  await second.adapter.submit();
  await second.adapter.stop('已改完 61 行，列名统一为「描述」。');
  assert.equal(arg(second.spawned.at(-1).args, '--state'), 'idle');
});

test('reports working from the submitted prompt on, never idle mid-turn', async () => {
  const { spawned, adapter } = await harness();
  await adapter.sessionStart('session-abc');
  await adapter.submit();
  assert.equal(arg(spawned.at(-1).args, '--state'), 'working', 'no turn.start needed');

  await adapter.toolDone();
  assert.equal(arg(spawned.at(-1).args, '--state'), 'working', 'a tool settling is not a turn end');
});

test('the next prompt clears a turn-end prose question', async () => {
  const { spawned, adapter } = await harness();
  await adapter.turnStart();
  await adapter.turnComplete({ reason: 'answer', answer: '要我把 P2 也加上吗？' });
  assert.equal(arg(spawned.at(-1).args, '--state'), 'blocked');

  await adapter.submit();
  assert.equal(arg(spawned.at(-1).args, '--state'), 'working');
});

test('resends a dropped report until herdr accepts it', async () => {
  let attempts = 0;
  const { adapter } = await harness({
    send: async () => {
      attempts++;
      return attempts >= 3;
    },
  });
  await adapter.turnStart();
  await new Promise(setImmediate);
  assert.equal(attempts, 3, 'the state is resent until it lands');
});

test('retries a failed send and keeps the state unconfirmed', async () => {
  let attempts = 0;
  let accept = false;
  const { adapter } = await harness({
    send: async () => {
      attempts++;
      return accept;
    },
  });
  await adapter.turnStart();
  await new Promise(setImmediate);
  const afterGiveUp = attempts;
  assert.equal(afterGiveUp, 3, 'three attempts, then give up');

  accept = true;
  await adapter.turnStart();
  await new Promise(setImmediate);
  assert.equal(attempts, afterGiveUp + 1, 'the next event resends the same state');
});

test('keeps the resume command when session start hits a blocker', async () => {
  const { spawned, adapter } = await harness({ snapshot: PERMISSION_EN });
  await adapter.sessionStart('session-abc');
  const last = spawned.at(-1).args;
  assert.equal(arg(last, '--state'), 'blocked');
  assert.equal(arg(last, '--message'), 'waiting for permission');
  assert.equal(arg(last, '--agent-session-id'), 'session-abc');
  assert.deepEqual(last.slice(last.indexOf('--') + 1), ['codebuddy', '--resume', 'session-abc']);
});

test('register reads the detection source with a short timeout', async () => {
  const { calls, handlers, $ } = await registerHarness({ tag: 'screen-read' });
  await handlers['session.start']($, {}, async e => e);
  await new Promise(setImmediate);

  const read = calls.find(({ argv }) => argv[1] === 'pane' && argv[2] === 'read');
  assert.ok(read, 'the adapter asked for the pane snapshot');
  assert.deepEqual(read.argv, ['/fake/herdr', 'pane', 'read', 'pane-1', '--source', 'detection']);
  assert.equal(read.init.timeoutMs, 1500);

  const report = calls.find(({ argv }) => argv[2] === 'report-agent');
  assert.equal(arg(report.argv, '--state'), 'blocked');
  assert.equal(arg(report.argv, '--message'), 'waiting for permission');
});

test('register reports the turn-end reply text', async () => {
  const { calls, handlers, $ } = await registerHarness({ tag: 'turn-answer' });
  await handlers['turn.start']($, {}, async e => e);
  await new Promise(setImmediate);
  calls.length = 0;

  await handlers['turn.complete'](
    $,
    { reason: 'answer', answer: '要我把 P2 也加上吗？' },
    async e => e,
  );
  await new Promise(setImmediate);
  assert.equal(arg(calls.at(-1).argv, '--state'), 'blocked');
  assert.equal(arg(calls.at(-1).argv, '--message'), 'answer the question');
  assert.ok(calls.every(({ argv }) => argv[2] !== 'read'), 'no pane read at turn end');
});

test('register blocks on the notification before the question tool runs', async () => {
  const { calls, handlers, $ } = await registerHarness({ tag: 'notify' });
  await handlers['turn.start']($, {}, async e => e);
  await new Promise(setImmediate);
  calls.length = 0;

  const seen = await handlers['classic.Notification'](
    $,
    { message: 'needs your permission to use AskUserQuestion', notification_type: 'permission_prompt' },
    async e => e,
  );
  await new Promise(setImmediate);
  assert.equal(arg(calls[0].argv, '--state'), 'blocked', 'blocked before the tool.call arrives');
  assert.equal(arg(calls[0].argv, '--message'), 'answer the question');
  assert.equal(seen.message, 'needs your permission to use AskUserQuestion', 'passes through');
});

test('register clears the waiting call by its tool_use_id', async () => {
  const { calls, handlers, $ } = await registerHarness({ tag: 'post-tool' });
  await handlers['turn.start']($, {}, async e => e);
  await handlers['tool.check']($, { tool: 'Bash', tool_use_id: 'toolu_1' }, async () => ({
    decision: 'ask',
  }));
  await new Promise(setImmediate);
  assert.equal(arg(calls.at(-1).argv, '--state'), 'blocked');

  await handlers['classic.PostToolUse'](
    $,
    { tool_name: 'Bash', tool_use_id: 'toolu_1' },
    async e => e,
  );
  await new Promise(setImmediate);
  assert.equal(arg(calls.at(-1).argv, '--state'), 'working', 'the call that asked settled');
});

test('register clears only the denied call', async () => {
  const { calls, handlers, $ } = await registerHarness({ tag: 'denied' });
  await handlers['turn.start']($, {}, async e => e);
  await handlers['tool.check']($, { tool: 'Bash', tool_use_id: 'toolu_1' }, async () => ({
    decision: 'ask',
  }));
  await handlers['tool.check']($, { tool: 'Edit', tool_use_id: 'toolu_2' }, async () => ({
    decision: 'ask',
  }));
  await new Promise(setImmediate);

  await handlers['classic.PermissionDenied'](
    $,
    { tool_name: 'Bash', tool_use_id: 'toolu_1' },
    async e => e,
  );
  await new Promise(setImmediate);
  assert.equal(arg(calls.at(-1).argv, '--state'), 'blocked', 'the other prompt still waits');

  await handlers['classic.PostToolUseFailure'](
    $,
    { tool_name: 'Edit', tool_use_id: 'toolu_2' },
    async e => e,
  );
  await new Promise(setImmediate);
  assert.equal(arg(calls.at(-1).argv, '--state'), 'working');
});

test('register reads the reply off the Stop hook', async () => {
  const { calls, handlers, $ } = await registerHarness({ tag: 'stop-reply' });
  await handlers['classic.UserPromptSubmit']($, {}, async e => e);
  await new Promise(setImmediate);

  await handlers['classic.Stop'](
    $,
    { stop_hook_active: false, last_assistant_message: '要我把 P2 也加上吗？' },
    async e => e,
  );
  await new Promise(setImmediate);
  assert.equal(arg(calls.at(-1).argv, '--state'), 'blocked');
  assert.equal(arg(calls.at(-1).argv, '--message'), 'answer the question');
});

test('hooks stay inside the Mod sandbox', () => {
  const dir = path.join(__dirname, 'plugin', 'hooks');
  for (const name of readdirSync(dir).filter(n => n.endsWith('.ts'))) {
    // Comments mention process/node:* by name; only real code counts.
    const src = readFileSync(path.join(dir, name), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(src, /^\s*import[^;]*from\s+['"]node:/m, `${name}: no node:* imports`);
    assert.doesNotMatch(src, /(?<![.\w])process\./, `${name}: use $.env, not process`);
    assert.doesNotMatch(src, /\brequire\(/, `${name}: use $ host APIs`);
    assert.doesNotMatch(src, /import\s+(?!type\b)[^;]*from\s+['"]codebuddy-code/m,
      `${name}: codebuddy-code is type-only`);
  }
});

test('register wires every lifecycle event', async () => {
  const { register } = await import(
    pathToFileURL(path.join(__dirname, 'plugin', 'hooks', 'register.ts')).href + '?events'
  );
  const events = [];
  register(pattern => events.push(pattern));
  assert.deepEqual(events, [
    'session.start', 'classic.UserPromptSubmit', 'turn.start', 'turn.complete',
    'classic.Stop', 'classic.StopFailure', 'tool.check', 'tool.call',
    'classic.Notification', 'classic.PostToolUse', 'classic.PostToolUseFailure',
    'classic.PermissionDenied', 'session.end',
  ]);
});

test('a turn.complete cannot erase a dialog the turn end saw', async () => {
  const { spawned, adapter } = await harness({ snapshot: LOGIN });
  await adapter.submit();
  await adapter.stop();
  assert.equal(arg(spawned.at(-1).args, '--state'), 'blocked');
  assert.equal(arg(spawned.at(-1).args, '--message'), 'sign in');

  // turn.complete lands after the read, as the sampled event usually does.
  await adapter.turnComplete({ reason: 'answer', answer: '已登录成功。' });
  assert.equal(arg(spawned.at(-1).args, '--state'), 'blocked', 'the gate is still on the pane');
  assert.equal(arg(spawned.at(-1).args, '--message'), 'sign in');

  await adapter.submit();
  assert.equal(arg(spawned.at(-1).args, '--state'), 'working', 'the next prompt clears it');
});

test('a dialog the screen read found is cleared by a later miss', async () => {
  let screen = LOGIN;
  const { spawned, adapter } = await harness({ read: async () => screen });
  await adapter.sessionStart('session-abc');
  assert.equal(arg(spawned.at(-1).args, '--state'), 'blocked');

  screen = IDLE;
  await adapter.sessionEnd('clear');
  assert.equal(arg(spawned.at(-1).args, '--state'), 'idle', 'a clean read drops the hit');
});

test('an aborted turn does not keep the question it ends on', async () => {
  const first = await harness();
  await first.adapter.turnStart();
  await first.adapter.turnComplete({ reason: 'aborted', answer: '要我继续吗？' });
  assert.equal(arg(first.spawned.at(-1).args, '--state'), 'idle', 'the reason wins');

  // Stop first, reason second: the turn is already closed, so the late sample
  // cannot withdraw the block. A false block costs one notification, and the
  // next prompt clears it.
  const second = await harness();
  await second.adapter.submit();
  await second.adapter.stop('要我继续吗？');
  assert.equal(arg(second.spawned.at(-1).args, '--state'), 'blocked');
  await second.adapter.turnComplete({ reason: 'error', answer: '要我继续吗？' });
  assert.equal(arg(second.spawned.at(-1).args, '--state'), 'blocked', 'a settled turn keeps its block');
  await second.adapter.submit();
  assert.equal(arg(second.spawned.at(-1).args, '--state'), 'working');
});

test('detect: a dialog scrolled past the live bottom is not on the screen', async () => {
  const { classify } = await import(DETECT);
  const filler = Array.from({ length: 60 }, (_, i) => 'tool output ' + i).join('\n');
  assert.equal(classify([PERMISSION_EN, filler].join('\n')), null, 'no live options');
  assert.equal(
    classify([PERMISSION_EN, '──────────────────────────────', filler].join('\n')),
    null,
    'an older rule does not reach into the transcript',
  );
});

test('detect: an option block needs the bottom to itself', async () => {
  const { classify } = await import(DETECT);
  const s1 = '⎇ main | Model: X';
  const s2 = 'deepseek max · ? for shortcuts';

  assert.equal(classify([PERMISSION_BOXED, s1, s2].join('\n')).id, 'permission', 'two tail rows fit');
  assert.equal(
    classify([PERMISSION_BOXED, s1, s2, '257.6k tokens'].join('\n')),
    null,
    'a fourth line means this is not the live bottom',
  );
  assert.equal(
    classify([PERMISSION_EN, s1, s2, '257.6k tokens'].join('\n')).id,
    'permission',
    'a dialog without a frame has the full budget',
  );
  assert.equal(
    classify([PERMISSION_EN, s1, s2, '-- INSERT --'].join('\n')),
    null,
    'the prompt box marker ends it',
  );
});

test('detect: a quoted sign-in gate is not the gate', async () => {
  const { classify } = await import(DETECT);
  const quote = [
    '登录过期了，界面停在：',
    'Select login method:',
    '❯ Log in via Chinese Site',
    '  Log in via International Site',
  ].join('\n');
  const tail = [
    '> 下一步做什么？                    ↵ send',
    '────────────',
    '⎇ main | Model: X',
    '-- INSERT --',
  ].join('\n');

  assert.equal(classify([quote, tail].join('\n')), null, 'a quoted gate above the prompt box');
  assert.equal(classify([LOGIN, tail].join('\n')), null, 'the prompt box means the pane is not the gate');
  assert.equal(
    classify([quote, '> 下一步', '⎇ main'].join('\n')),
    null,
    'a short tail does not launder a quoted gate',
  );
  assert.equal(classify(LOGIN).id, 'login', 'the real gate replaces the box');
});

test('a settled turn is not reopened by a late turn.complete', async () => {
  const { spawned, adapter } = await harness();
  await adapter.submit();
  await adapter.turnStart();
  await adapter.stop('要我把 P2 也加上吗？');
  assert.equal(arg(spawned.at(-1).args, '--state'), 'blocked');

  await adapter.turnComplete({ reason: 'answer', answer: '要我把 P2 也加上吗？' });
  assert.equal(arg(spawned.at(-1).args, '--state'), 'blocked', 'the settled turn keeps its block');

  // The engine starts the next turn with no witness at all; the closed flag the
  // late event must not have re-armed cannot swallow this Stop's judgment.
  await adapter.stop('要我把 P2 也加上吗？');
  assert.equal(arg(spawned.at(-1).args, '--state'), 'blocked', 'the next Stop judges on its own');
});

test('a stale turn.complete does not close a turn it never started', async () => {
  const { spawned, adapter } = await harness();
  await adapter.submit();
  await adapter.turnComplete({ reason: 'answer', answer: '上一轮的结论。' });
  assert.equal(arg(spawned.at(-1).args, '--state'), 'working', 'the turn is still running');

  await adapter.stop('要我把 P2 也加上吗？');
  assert.equal(arg(spawned.at(-1).args, '--state'), 'blocked', 'Stop still judges the reply');
  assert.equal(arg(spawned.at(-1).args, '--message'), 'answer the question');
});

test('a question does not clear another agent notice', async () => {
  const { spawned, adapter } = await harness();
  await adapter.turnStart();
  await adapter.prompted('needs your permission to use AskUserQuestion', 'agent-1');
  await adapter.asking('AskUserQuestion', 'toolu_main');
  assert.equal(arg(spawned.at(-1).args, '--message'), 'answer the question', 'both waits say the same');

  // The main call's settle leaves the subagent's own question standing.
  await adapter.toolDone('AskUserQuestion', 'toolu_main');
  assert.equal(arg(spawned.at(-1).args, '--state'), 'blocked', 'the subagent is still waiting');
});

test('a settle only clears the waits of its own agent', async () => {
  const { spawned, adapter } = await harness();
  await adapter.turnStart();
  await adapter.prompted('needs your permission to use Bash', 'agent-1');
  await adapter.toolDone('Bash', 'toolu_main');
  assert.equal(arg(spawned.at(-1).args, '--state'), 'blocked', 'the subagent notice survives');

  await adapter.toolDone('Bash', 'toolu_sub', 'agent-1');
  assert.equal(arg(spawned.at(-1).args, '--state'), 'working', 'its own settle clears it');
});

test('a subagent turn end releases the prompt it announced', async () => {
  const { spawned, adapter } = await harness();
  await adapter.turnStart();
  await adapter.prompted('needs your permission to use AskUserQuestion', 'agent-1');
  assert.equal(arg(spawned.at(-1).args, '--message'), 'answer the question');

  await adapter.stop(undefined, 'agent-1');
  assert.equal(arg(spawned.at(-1).args, '--state'), 'working', 'its own prompt is released');
});

test('a stop applies its facts without waiting on the pane read', async () => {
  const { calls, handlers, $ } = await registerHarness({ tag: 'stop-detached' });
  let release;
  const slow = new Promise(resolve => {
    release = resolve;
  });
  $.process.run = async argv => {
    calls.push({ argv, init: {} });
    if (argv[1] === 'pane' && argv[2] === 'read') await slow;
    return { exitCode: 0, stdout: '', stderr: '' };
  };

  await handlers['turn.start']($, {}, async e => e);
  await new Promise(setImmediate);

  const handled = await Promise.race([
    handlers['classic.Stop']($, { last_assistant_message: '要我继续吗？' }, async e => e).then(
      () => 'returned',
    ),
    new Promise(resolve => setTimeout(() => resolve('held'), 100)),
  ]);
  assert.equal(handled, 'returned', 'the event does not wait for the read');

  release();
  await new Promise(setImmediate);
  assert.equal(arg(calls.at(-1).argv, '--state'), 'blocked', 'the block still lands');
});

test('session start does not wipe a running turn', async () => {
  const { calls, handlers, $ } = await registerHarness({ tag: 'session-busy' });
  await handlers['turn.start']($, {}, async e => e);
  await handlers['tool.check']($, { tool_use_id: 'toolu_keep' }, async () => ({ decision: 'ask' }));
  await new Promise(setImmediate);

  await handlers['session.start']($, {}, async e => e);
  await new Promise(setImmediate);
  assert.equal(arg(calls.at(-1).argv, '--state'), 'blocked', 'the pending prompt survives');
});

test('a failed env read is retried on the next event', async () => {
  const { calls, handlers, $ } = await registerHarness({ tag: 'env-retry' });
  let fail = true;
  $.env.get = async name => {
    if (fail) throw new Error('env unavailable');
    return ENV[name];
  };

  await handlers['session.start']($, {}, async e => e);
  await new Promise(setImmediate);
  assert.deepEqual(calls, [], 'nothing to report without env');

  fail = false;
  await handlers['classic.UserPromptSubmit']($, {}, async e => e);
  await new Promise(setImmediate);
  assert.equal(arg(calls.at(-1).argv, '--state'), 'working', 'the adapter is built on the next event');
});

test('a subagent turn end releases only its own prompt', async () => {
  const { calls, handlers, $ } = await registerHarness({ tag: 'subagent-stop' });
  await handlers['classic.Stop'](
    $,
    { agentId: 'agent-1', last_assistant_message: '要我把 P2 也加上吗？' },
    async e => e,
  );
  await handlers['classic.StopFailure']($, { agentId: 'agent-1' }, async e => e);
  await new Promise(setImmediate);
  assert.deepEqual(calls, [], 'a subagent turn end with nothing waiting sends nothing');

  const sub = await registerHarness({ tag: 'subagent-wait' });
  const report = [];
  sub.$.process.run = async argv => {
    if (argv[1] === 'pane' && argv[2] === 'report-agent') report.push(argv[argv.indexOf('--state') + 1]);
    return { exitCode: 0, stdout: '', stderr: '' };
  };
  await sub.handlers['turn.start'](sub.$, {}, async e => e);
  await new Promise(setImmediate);
  await sub.handlers['tool.check'](
    sub.$,
    { tool_use_id: 'toolu_sub', agentId: 'agent-1' },
    async () => ({ decision: 'ask' }),
  );
  await new Promise(setImmediate);
  assert.equal(report.at(-1), 'blocked', 'the subagent prompt is on the pane');

  await sub.handlers['classic.Stop'](sub.$, { agentId: 'agent-1' }, async e => e);
  await new Promise(setImmediate);
  assert.equal(report.at(-1), 'working', 'its turn end releases the prompt, the main turn keeps running');
});
