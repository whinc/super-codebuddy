# herdr-adapter

一个把 CodeBuddy 会话状态上报给 Herdr 的 Mod。它要判断的只有一件事：面板里的这个会话，是在干活、在等人，还是空着。

## Language

**Agent state（代理状态）**:
Herdr 面板上代理的生命周期状态：`idle`、`working`、`blocked`。
_Avoid_: status, phase

**Idle fallback（空闲回退）**:
检测快照没有命中任何已知阻塞界面时采用的 `idle` 结论；它是默认值，不代表已经确认空闲。
_Avoid_: default idle, unknown

**Blocked UI（阻塞界面）**:
面板底部可见、正在等待人处理的审批、提问、权限或登录界面。
_Avoid_: dialog, modal, prompt

**Sign-in gate（登录门槛）**:
TUI 中途弹出的登录方式选择或等待认证界面；它挡在模型请求前面，和权限确认一样算 `blocked`。首轮之前的目录信任界面不在此列：那时会话还没开始，适配器看不到它。
_Avoid_: login prompt, auth modal

**Detection snapshot（检测快照）**:
Herdr 屏幕检测所用的底部缓冲区文本；截到面板当前可见的底部，而不是滚动区历史。
_Avoid_: screen, capture, buffer

**Screen fallback（屏幕兜底）**:
准备上报 `idle` 时，依据检测快照把状态改判为 `blocked` 的兜底判断。
_Avoid_: screen detection, text detection

**Hook state（钩子状态）**:
仅由 CodeBuddy 会话事件推出的状态，不读屏幕。
_Avoid_: real state, event state

**Turn fact（轮次事实）**:
维护面板状态用的四个事实：这一轮是否在跑（`busy`）、有没有还在等人的决定（`waiting`）、轮末的回复是不是在提问（`awaitingReply`）、上一次读屏看到的是不是阻塞界面（`screenHit`）。状态是它们的函数，不是事件流的流水账。
_Avoid_: current state, turn flag

**Witness（见证）**:
能翻动一个事实的事件。只有保证每次都会发生的事件才算见证（`classic.UserPromptSubmit`、`classic.Stop`、`classic.StopFailure`）；采样得到的事件（`turn.start`、`turn.complete`）只能作备份。引擎自己起的轮次没有 `UserPromptSubmit`，它的轮首见证只有采样来的 `turn.start`。
_Avoid_: signal, trigger, source

**Wait（等待项）**:
一条还欠着人的决定，值就是面板上显示的那句话，并记着发起它的子 agent。有 `tool_use_id` 的按 id 记；没有 id 的提问与通知只能按工具名记（`question:<工具名>`、`notice:<工具名>`），同名工具的这类等待共用一条，且只认同一个 agent 的结算。由该调用结算、权限被拒或轮末清除。
_Avoid_: pending, blocker, queue entry

**Screen hit（读屏结论）**:
上一次 idle 读屏看到的阻塞界面与那句文案。它和 hook 报的等待一样进状态函数，是事实而非一次性的上报：下一次读屏不命中、新一轮开始、或 hook 报来一个等待时清除。登录门槛排在文字提问之前。
_Avoid_: screen block, detection result
