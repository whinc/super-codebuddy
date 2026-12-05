/**
 * Herdr reporting for CodeBuddy, as a Mod.
 *
 * Mods run in an isolated VM: no `node:*` imports and no `process`. The
 * standalone hook's socket transport (node:net) is therefore unavailable here,
 * so every report goes through the herdr CLI via `$.process.run`.
 *
 * Contract: https://herdr.dev/tui/docs/add-herdr-support/
 */

import { asksInReply, classify, type Hit } from './detect.ts';

export type HerdrState = 'idle' | 'working' | 'blocked';

export type HerdrEnv = {
  HERDR_ENV?: string;
  HERDR_PANE_ID?: string;
  HERDR_BIN_PATH?: string;
};

export type Deps = {
  /** Runs one herdr CLI call; true when herdr accepted it. */
  send(binary: string, args: string[]): Promise<boolean>;
  readSnapshot(): Promise<string>;
  sleep(ms: number): Promise<void>;
  now(): number;
};

/** The part of turn.complete this adapter reads. */
export type TurnEnd = {
  agentId?: string;
  reason: string;
  answer: string;
};

type Entry = {
  state?: HerdrState;
  release?: boolean;
  sessionId?: string;
  force?: boolean;
  message?: string;
};

/** A report as herdr sees it: the state and the words under it. */
type Asked = { state: HerdrState; message?: string };

const SOURCE = 'custom:codebuddy';
const AGENT = 'codebuddy';
/** Herdr rejects a resume command with an apostrophe, a control character, or a path. */
const SESSION_ID = /^[a-zA-Z0-9][a-zA-Z0-9:_-]*$/;
// shortcut: the engine's English prompt copy is the only discriminator; upgrade
// to a typed prompt event when one lands.
const PERMISSION_PREFIX = 'needs your permission to use ';
/** A report that fails is retried, then the next event sends again. */
const ATTEMPTS = 3;
const RETRY_MS = 400;

export function createAdapter({ env, deps }: { env: HerdrEnv; deps: Deps }) {
  const pane = env.HERDR_PANE_ID;
  const binary = env.HERDR_BIN_PATH;
  const enabled = env.HERDR_ENV === '1' && !!pane && !!binary;

  let seq = deps.now();
  /**
   * Herdr keeps the highest seq per pane and source. Seeding from the clock and
   * topping up on every report lets a process that started earlier win the pane
   * back: a nested `codebuddy -p` in the same pane starts from a later clock,
   * and a plain counter would stay below that base for the rest of the session.
   */
  function nextSeq(): string {
    seq = Math.max(seq + 1, deps.now());
    return String(seq);
  }
  let lastSessionId: string | undefined;

  /**
   * The engine's own turn state. Only witnesses that always arrive move it:
   * a submitted prompt or turn.start starts a turn, Stop or turn.complete ends
   * one. A tool settling never ends a turn, so a missed turn event can leave
   * the pane working, never idle.
   */
  let busy = false;
  /**
   * Decisions a person still owes us, keyed by the tool call that waits
   * (`tool_use_id`) or, for a question or a notice that names no call, by the
   * tool name. The value is what the pane shows under the block, plus the
   * subagent that asked when the event named one: a subagent's turn end must
   * only release its own waits.
   */
  const waiting = new Map<string, { message: string; agent?: string }>();
  /** The last turn ended by asking in prose; the next prompt answers it. */
  let awaitingReply = false;
  /**
   * turn.start has been seen since the prompt that started this turn. A sampled
   * turn.complete that arrives before it belongs to the previous turn and must
   * not clear the busy fact the prompt just set.
   */
  let turnSeen = false;
  /**
   * turn.complete already reported this turn. Stop is then only a backup and
   * must not judge the same reply again: a failed or aborted turn still
   * carries a reply that can read like a question.
   */
  let closed = false;
  /**
   * What the last screen read found. A dialog on the pane is a fact like any
   * other, so a turn.complete reporting idle must not erase it. The kind is
   * kept because a sign-in gate outranks a prose question: it is what stops
   * the engine, and no reply text describes it.
   */
  let screenHit: Hit | undefined;

  /**
   * The last report we asked herdr to accept. The message is part of it: a
   * second block phrased differently still changes what the pane says, so it
   * must be sent even though the state is the same.
   */
  let requested: Asked | null = null;
  /** A newer state event makes an in-flight screen read stale. */
  let epoch = 0;
  /** A failed read is remembered for the process, never retried. */
  let screenBroken = false;

  function state(): Entry {
    // First wait in wins: a person facing several prompts is held by the
    // earliest one, and the rest are cleared as their tools settle.
    for (const wait of waiting.values()) return { state: 'blocked', message: wait.message };
    // A sign-in gate stops the engine, so it outranks whatever the reply said.
    if (screenHit?.id === 'login') return { state: 'blocked', message: screenHit.message };
    if (awaitingReply) return { state: 'blocked', message: 'answer the question' };
    if (screenHit) return { state: 'blocked', message: screenHit.message };
    return { state: busy ? 'working' : 'idle' };
  }

  function same(a: Asked, b: Asked): boolean {
    return a.state === b.state && a.message === b.message;
  }

  function argsFor(entry: Entry): string[] {
    const args = [
      'pane',
      entry.release ? 'release-agent' : 'report-agent',
      pane as string,
      '--source', SOURCE,
      '--agent', AGENT,
      '--seq', nextSeq(),
    ];
    if (!entry.release) args.push('--state', entry.state as string);
    if (entry.message) args.push('--message', entry.message);
    if (entry.sessionId) {
      args.push('--agent-session-id', entry.sessionId, '--', 'codebuddy', '--resume', entry.sessionId);
    }
    return args;
  }

  /** Sends in the background; the hook never waits on herdr. */
  function report(entry: Entry): Promise<void> {
    if (!enabled) return Promise.resolve();
    if (entry.release) {
      requested = null;
      void deliver(entry, argsFor(entry), null);
      return Promise.resolve();
    }
    const asked: Asked = { state: entry.state as HerdrState, message: entry.message };
    if (!entry.force && !entry.sessionId && requested && same(requested, asked)) {
      return Promise.resolve();
    }
    requested = asked;
    void deliver(entry, argsFor(entry), asked);
    return Promise.resolve();
  }

  async function deliver(entry: Entry, args: string[], asked: Asked | null): Promise<void> {
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      let ok = false;
      try {
        ok = await deps.send(binary as string, args);
      } catch {
        ok = false;
      }
      if (ok) {
        if (entry.sessionId) lastSessionId = entry.sessionId;
        return;
      }
      // A newer report supersedes this one: herdr keeps the higher seq anyway.
      if (!asked || !requested || !same(requested, asked)) return;
      if (attempt < ATTEMPTS) await deps.sleep(RETRY_MS * attempt);
    }
    // Nothing landed: let the next event send this state again.
    if (asked && requested && same(requested, asked)) requested = null;
  }

  /**
   * Recomputes the state from the facts and reports it. The epoch is bumped by
   * callers that change what a snapshot would show (a new turn, a prompt, a
   * settle), never by a turn end: a read started at the turn end is the truest
   * thing the pane has, and turn.complete must not discard it.
   */
  function recompute(extra: Partial<Entry> = {}): Promise<void> {
    return report({ ...state(), ...extra });
  }

  /**
   * Reports idle after reading the live bottom buffer. A visible blocking UI
   * wins; a miss, a failed read, or an older Herdr without `detection` keeps
   * the idle report. The hit is a fact, not a one-shot override: it stays
   * until the next read, the next turn, or a hook-reported prompt replaces it.
   */
  async function idle(extra: Entry = {}, recheck = false): Promise<void> {
    if (!enabled || screenBroken || !pane) return report({ ...state(), ...extra });
    const mine = ++epoch;
    try {
      const hit = classify(await deps.readSnapshot());
      if (mine !== epoch) {
        // The facts moved while the read was in flight. At a turn end the pane
        // may still hold a dialog no hook will announce, so look once more —
        // unless a turn is running or a prompt is already known.
        // A gate outranks a prose question, so a question does not stop the
        // second look the turn end is allowed.
        if (recheck && !busy && waiting.size === 0) return idle(extra);
        return;
      }
      // The verdict outlives this report: it is what the pane shows until the
      // next read, not a one-shot override.
      screenHit = hit ?? undefined;
      return report({ ...state(), ...extra });
    } catch {
      screenBroken = true;
      if (mine !== epoch) return;
      return report({ ...state(), ...extra });
    }
  }

  return {
    enabled,

    /** Called with `$.session.id()` as the session announces itself. */
    sessionStart(sessionId?: string) {
      const valid = sessionId && SESSION_ID.test(sessionId) ? sessionId : undefined;
      // A prompt submitted before the session announced itself already proved work,
      // so a running turn keeps its facts: only an idle session starts clean.
      if (busy) return report({ ...state(), sessionId: valid, force: !!valid });
      waiting.clear();
      awaitingReply = false;
      closed = false;
      turnSeen = false;
      screenHit = undefined;
      epoch++;
      return idle({ sessionId: valid, force: !!valid });
    },

    /**
     * classic.UserPromptSubmit: a person just asked for work. This is the
     * witness that always arrives, so a missed turn.start cannot leave the
     * pane idle through the turn.
     */
    submit() {
      busy = true;
      turnSeen = false;
      awaitingReply = false;
      closed = false;
      screenHit = undefined;
      epoch++;
      return recompute();
    },

    turnStart(sessionId?: string, agentId?: string) {
      if (agentId) return Promise.resolve();
      busy = true;
      turnSeen = true;
      // A prose question is spent once the next turn starts: the engine can
      // start one itself (a finished task, auto mode), with no prompt to clear it.
      awaitingReply = false;
      closed = false;
      screenHit = undefined;
      epoch++;
      const changed = sessionId && SESSION_ID.test(sessionId) && sessionId !== lastSessionId;
      return recompute(changed ? { sessionId } : {});
    },

    /**
     * The event carries the turn's final reply text. A reply that signs off by
     * asking is the only prose block, and it needs no pane read: task rows and
     * TUI chrome never reach this text.
     */
    turnComplete(e: TurnEnd) {
      if (e.agentId) return Promise.resolve();
      // turn.complete is the backup witness, so it only acts on a turn it can
      // see: one that is running and whose turn.start has arrived. Anything else
      // is a sample from an earlier turn, and acting on it would report the new
      // turn idle while it runs or re-arm a turn the Stop already closed.
      if (!busy || !turnSeen) return Promise.resolve();
      busy = false;
      closed = true;
      turnSeen = false;
      // The turn's own answer decides alone: a plain answer clears whatever the
      // previous turn left behind.
      awaitingReply = e.reason === 'answer' && asksInReply(e.answer);
      return recompute();
    },

    /**
     * classic.Stop / StopFailure: the turn is over. This is the guaranteed
     * exit witness for a block whose tool never reports back, and its
     * `last_assistant_message` carries the reply turn.complete may have been
     * sampled away from.
     *
     * A turn can also end on a modal the model could not get past — the
     * sign-in gate most of all. The reply text cannot describe that (a failed
     * request still leaves a message behind), so the turn end looks at the
     * pane once. Only dialogs count: the prose question above never comes
     * from here.
     */
    stop(lastReply?: string, agent?: string) {
      // A subagent's turn end releases only the prompts that subagent asked;
      // the main turn keeps running and keeps its own waits.
      if (agent) {
        let released = false;
        for (const [key, wait] of waiting) {
          if (wait.agent === agent) {
            waiting.delete(key);
            released = true;
          }
        }
        if (!released) return Promise.resolve();
        epoch++;
        return recompute();
      }
      // Once turn.complete landed, its reason is the better judge: an aborted
      // or failed turn still leaves a reply behind. Either way this Stop closes
      // the turn, so the next Stop judges on its own.
      const judge = !closed;
      busy = false;
      waiting.clear();
      closed = false;
      if (judge && lastReply && asksInReply(lastReply)) awaitingReply = true;
      // Keep looking: a sign-in gate is the one block the reply cannot describe,
      // and it must not be hidden behind the question the reply ended on.
      return idle({}, true);
    },

    /**
     * The verdict of tool.check: an ask waits on a person. Keyed by the tool
     * call so an unrelated tool settling cannot clear it.
     */
    check(decision: string, toolUseId: string, agent?: string) {
      if (decision !== 'ask') return Promise.resolve();
      waiting.set(toolUseId, { message: 'waiting for permission', agent });
      // A hook-reported prompt is fresher than the last screen read.
      screenHit = undefined;
      epoch++;
      return recompute();
    },

    /**
     * The model's own question tool waits on the person whatever tool.check
     * said: it is a question, not a permission decision. $.ui.ask from another
     * Mod is the same tool.call, so this covers those questions too.
     */
    asking(tool = 'AskUserQuestion', toolUseId?: string, agent?: string) {
      // The notice this question was announced by is now a real, attributable
      // wait: keeping both would leave the notice stuck behind the answer. Only
      // the same session's notice — another agent's question is still open.
      const notice = waiting.get(`notice:${tool}`);
      if (!notice || notice.agent === agent) waiting.delete(`notice:${tool}`);
      waiting.set(toolUseId ?? `question:${tool}`, { message: 'answer the question', agent });
      screenHit = undefined;
      epoch++;
      return recompute();
    },

    /**
     * A permission or question UI announced before the engine waits. In a PTC
     * session this is the only pre-answer signal: AskUserQuestion's tool.call
     * comes after executeNested, so it cannot report the wait.
     */
    prompted(message: string, agent?: string) {
      if (!message.startsWith(PERMISSION_PREFIX)) return Promise.resolve();
      const tool = message.slice(PERMISSION_PREFIX.length);
      const what =
        tool === 'AskUserQuestion'
          ? 'answer the question'
          : tool === 'ExitPlanMode'
            ? 'approve the plan'
            : 'waiting for permission';
      waiting.set(`notice:${tool}`, { message: what, agent });
      screenHit = undefined;
      epoch++;
      return recompute();
    },

    /** Runs after a tool call settles, approved or not. */
    toolDone(tool?: string, toolUseId?: string, agent?: string) {
      if (toolUseId) waiting.delete(toolUseId);
      if (tool) {
        // Name-keyed entries are shared by every caller of that tool, so a
        // settle only clears the prompts of its own session: the main turn has
        // no agent id, so an unnamed settle matches only unnamed waits.
        for (const key of [`notice:${tool}`, `question:${tool}`]) {
          const wait = waiting.get(key);
          if (!wait || wait.agent !== agent) continue;
          waiting.delete(key);
        }
      }
      // A settle that names nothing is a last resort: the turn end clears the
      // rest anyway.
      if (!tool && !toolUseId) waiting.clear();
      epoch++;
      return recompute();
    },

    sessionEnd(reason: string) {
      busy = false;
      // /clear and /resume end the conversation but keep the process and the pane.
      if (reason === 'clear' || reason === 'resume') {
        waiting.clear();
        awaitingReply = false;
        closed = false;
        turnSeen = false;
        screenHit = undefined;
        epoch++;
        return idle({ force: true });
      }
      closed = false;
      screenHit = undefined;
      epoch++;
      return report({ release: true });
    },
  };
}

export type Adapter = ReturnType<typeof createAdapter>;
