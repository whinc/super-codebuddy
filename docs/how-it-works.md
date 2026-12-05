# 工作原理

![流程图：Herdr 把环境变量注入面板进程，Mod 建好 adapter，监听会话事件，再用 herdr pane report-agent 把状态报回去](images/flow-zh.svg)

Herdr 把 `HERDR_ENV`、`HERDR_PANE_ID`、`HERDR_BIN_PATH` 写进它启动的进程。Mod 在第一次钩子调用时读这三个变量并建 adapter；`HERDR_ENV` 为 `1` 且另两个非空才启用，否则 adapter 建好但一帧都不发。此后每个钩子只做观察，事件原样放行：观察段整个包在 try/catch 里，读环境或读会话 ID 失败只丢一帧，adapter 构建失败也不会被记住，下一个事件会重建。

面板状态不是事件的流水账，而是四个事实的函数：**这一轮是否在跑**（`busy`）、**有没有正在等你的决定**（`waiting`）、**轮末的回复是不是在提问**（`awaitingReply`），以及**上一次读屏看到的是不是阻塞界面**（`screenHit`，带界面类型）。判定顺序就是优先级：`waiting` 里最早插入的那条 → 登录门槛 → `awaitingReply` → 其他 `screenHit` → `busy`。登录门槛排在文字提问之前是有意的：它挡住了模型请求，回复文本描述不了它，人只能先去登录。

翻动轮次事实的见证，是每轮都到的 `classic.UserPromptSubmit` 与 `classic.Stop`／`StopFailure`。`turn.start` 与 `turn.complete` 读的是快照里的转换，属于采样事件，只作备份：同一轮里重复的样本会被幂等吸收，危险的是跨轮迟到的那一条——一轮已经开跑之后才到的 `turn.complete` 会被当成这一轮的结束（见「已知边界」里「一轮开跑之后迟到的」那条）；迟到的 `turn.start` 则会把已经收尾的一轮重新算成在跑。工具结算从不结束一轮，所以只要轮首的见证到过，漏掉轮末事件最坏是停在 `working`，不会谎报 `idle`。引擎自己起的轮次（任务续跑、auto 模式）没有 `UserPromptSubmit`，轮首见证只有被采样的 `turn.start`：这一条也漏掉时 `busy` 从没被置真，轮内任何一次工具结算都会按「没在跑」报 `idle`；`/reload-plugins` 之后 adapter 重建也是同一个入口。这是谎报空闲的第一个入口；第二个正好相反——一轮已经开跑之后才到的一条 `turn.complete`，会被当成这一轮的结束。两个入口都靠 `busy` 与「见过本轮开轮」判断：第一个靠前者没被置真，第二个靠两者都已为真时无法与真正的轮末区分。

所以 `turn.complete` 只在这一轮正在跑、并且见过它的 `turn.start` 时才结算；其余情况整条跳过。提交之后还没开轮的那条一律按上一轮迟到的采样处理（代码分不清两者，这一轮留给 `Stop` 收尾）。

等待项有三种键：`tool.check → ask` 用 `tool_use_id`；`AskUserQuestion` 的 `tool.call` 有 id 用 id、没有就用 `question:<工具名>`；等待前的通知带不出 id，只能用 `notice:<工具名>`。每条等待还记着发起它的子 agent（主轮没有）。按 id 记的结算时直接删；按工具名记的只认同一个 agent 的结算——主轮的结算不会清掉子 agent 的，反过来也一样，缺 `agentId` 的一方按主轮算。清理由该工具的 `classic.PostToolUse`／`PostToolUseFailure`／`tool.call` 结算、`classic.PermissionDenied`、该子 agent 的轮末，或主轮的 `Stop` 负责。按工具名记的键会被同名工具共用：同一时刻两个同名通知只留一条，后到的连归属一起覆盖，被顶掉那一方的结算就清不掉，要等轮末 `Stop`。换按 id 记时（`AskUserQuestion` 的 `tool.call`）删同名通知不看 agent。

状态或文案变了才发一次 `herdr pane report-agent`，带上面板、状态、来源 `custom:codebuddy`、agent `codebuddy` 和单调递增的 `--seq`；带会话 ID 的上报和强制重发（`force`）不走这条去重。没被接受最多发送三次（间隔 400ms、800ms），期间有更新的上报就放弃；三次都失败则把这条记为未确认，等下一个事件补发——如果那之后没有事件，这一帧就丢了（`release-agent` 只发一次，不重试）。侧栏的状态由此而来，重启后还能用 `codebuddy --resume <id>` 把会话接回来。

`--seq` 每条上报只分配一次，重试复用同一个值；取值是「上一条 + 1」和当前毫秒时钟的较大值。Herdr 每个面板按来源只认更高的 `--seq`，所以同一个面板里如果有另一个进程（例如在面板里跑起来的 `codebuddy -p`，它继承了 `HERDR_*`）报过状态，本进程的下一条上报仍然能压过它——但收回要靠下一个事件真的到来：本进程此后没有任何状态变化，那一帧就不会自己发出。

## 面板显示什么

| CodeBuddy 事件 | 上报给 Herdr 的状态 |
| --- | --- |
| `session.start` | `idle`，附带会话 ID 与 `codebuddy --resume` 命令（id 不匹配 `^[a-zA-Z0-9][a-zA-Z0-9:_-]*$` 时只报状态）；命中的 blocked 也带这两样。读屏命中阻塞界面则报 `blocked`；若这一轮已经在跑（提交先到），报 `working` 且不读屏、不清场；否则先清空等待项、`awaitingReply`、读屏结论与「本轮已收尾」「见过本轮开轮」两个记认，再读屏 |
| `classic.UserPromptSubmit` | `working`：人刚提交了任务，这一轮从这里算起。`turn.start` 被采样漏掉也不影响；同时清掉上一轮的提问判定与读屏结论，以及「本轮已收尾」「见过本轮开轮」两个记认。还有没清的等待项时按等待项报 `blocked` |
| `turn.start` | `working`；会话 ID 变了就随报带上。`/clear`、`/resume` 不发 `session.start`，这是面板学到新 id 的机会。同时清掉上一轮的提问判定与读屏结论与「本轮已收尾」，**记下**「见过本轮开轮」；有残留等待项时仍按 `blocked` |
| `classic.Stop` | `idle`：清掉还挂着的等待项，读一次屏。`turn.complete` 没结算过这一轮时，用 `last_assistant_message` 判提问，判完复位「本轮已收尾」，下一轮 Stop 照常判；读屏命中对话框（含登录门槛）则报 `blocked`，登录门槛的文案优先于文字提问。事件带 `agentId` 的是子 agent：只释放这个子 agent 记下的等待，不动 `busy`、不判回复、不读屏 |
| `classic.StopFailure` | 同 `Stop`，但不带 `last_assistant_message`：只释放子 agent 的等待或收尾本轮并读屏，不判文字提问 |
| `tool.check` → `ask` | `blocked`：有权限确认在等人处理，带 `--message waiting for permission`；按 `tool_use_id` 记录，并记下子 agent 归属。`$.tool.check` 这类查询不带 id，不记录 |
| `tool.call` → `AskUserQuestion` | `blocked`：模型自己的提问在等人回答，带 `--message answer the question`；非 PTC 会话在这一步就拦住。记账时顺手删掉同名通知那条 |
| `classic.Notification` | 消息以 `needs your permission to use ` 开头才处理：`AskUserQuestion` 报 `blocked / answer the question`，`ExitPlanMode` 报 `approve the plan`，其他报 `waiting for permission` |
| `classic.PostToolUse`／`PostToolUseFailure` / `tool.call` 结算 | 清掉这一次调用的等待项（按名记的只清同一 agent 的）；没有别的等待项才回到 `working`，轮外（别的 Mod 用 `$.ui.ask` 提问）回 `idle`，读屏命中时仍是 `blocked`。事件既没工具名也没 id 时清空全部等待，这是兜底 |
| `classic.PermissionDenied` | 拒绝之后不再有工具结算，这里清掉这次调用挂的等待（按 id 记的那条，以及同一 agent 的同名通知）；其他确认不受影响 |
| `turn.complete` | 只在这一轮正在跑、且见过它的 `turn.start` 时结算：`idle`，除非还有没清的等待项或读屏命中的对话框；`reason` 为 `answer` 且回复收尾在提问（`answer` 字段）则报 `blocked`（`answer the question`），否则清掉上一轮留下的提问判定。轮末不读屏，读屏结论由 `classic.Stop` 负责且不会被这里抹掉。结算时记下「本轮已收尾」，`classic.Stop` 据此跳过判提问；其余情况（`Stop` 已收尾、开轮还没到）整条跳过 |
| `session.end`（`clear`、`resume`） | `idle`：进程比这次对话活得久；清空等待项、提问判定、读屏结论与两个记认后读屏，命中则报 `blocked` |
| `session.end`（其他情况） | 释放 agent |

子 agent 的 `turn.start`／`turn.complete` 整轮被忽略：只要主轮还在进行，面板就算忙。`classic.Stop` 带 `agentId` 时只释放该子 agent 的等待。子 agent 的权限确认照样报 `blocked`，等的是同一个人。

## 屏幕兜底

Herdr 的检测清单不能直接给 CodeBuddy 用：官方文档写明，新增一个它不认识的 agent 仍需要 Herdr 二进制更新，本地 manifest 只补规则。所以这一步放在 Mod 里。

每次准备报 `idle`（`session.start` 且这一轮没在跑、`session.end` 的 `clear`／`resume`、以及每一轮 `classic.Stop`，包括被作废后的第二次），Mod 用 `herdr pane read <pane> --source detection` 读一次 Herdr 屏幕检测用的底部快照，只跑对话框规则：

- 只看底部 40 行非空行。
- 对话框的证据是 `confirm` 区域：最后一条横线之后的部分；那里没有选项行时用整段底部（带边框的对话框，其底边不是横线）。
- 证据必须就在屏幕底部：最后一条证据行（选项行，或登录门槛的登录行）之后最多再跟 3 行非空行（状态栏；带边框的对话框，底边框也占一格）。再多就是转写区里的内容。它下面还留着输入框（`>`／`❯` 行，含只有一个提示符的空输入框、`-- INSERT --`、`↵ send`）同样说明这是转写区——对话框出现时输入框让位给它，模型把对话框复述进回复却不会。
- 权限面要求 affirmative 与 negative 成对，并且标题命中审批／计划词表（`Do you want to proceed?`、`Ready to code?` 这类）；提问面要求选择提示、方向键提示、取消提示（或提交答案那行）、至少两个选项，并且底部有一行以问号结尾（或出现提交答案那行）；工作流确认的标题在整段底部匹配；登录门槛是标题加两行 `Log in via`，或 `Waiting for auth` 加取消提示。三个面共用同一套底部锚点，`Select model` 这类配置菜单不算。

命中就报 `blocked` 并带 `--message`（`waiting for permission`、`answer the question`、`approve the plan`、`approve the workflow`、`sign in`），并把这次命中记成 `screenHit` 事实：它能挡住 `turn.complete` 的 `idle`，直到下一次读屏不命中、下一轮开始、或一个 hook 报来的等待把它顶掉。没命中、读失败或 Herdr 版本太旧都回退 `idle`。轮末读屏只认对话框：面板上的自由文本永远不算阻塞。每次读超过 1.5 秒算失败，失败后这个进程不再读屏——代价是余下整段对话没有对话框兜底，包括登录门槛。中文规则按现有审批文案尽力匹配；2.183.0 的 TUI 本身是英文，中文属于预防性覆盖，登录门槛的实测在 2.184.0。

一次读屏开始后，如果期间有事件改动了轮次事实（提交、开轮、确认、提问、通知、结算、session 事件），这次读的结果作废——它拍的是旧屏幕。轮末的读被作废时会再读一次（只要不跑、也没有待决的等待项），因为登录门槛没有别的见证。

## 轮末文字提问

`classic.Stop` 的 `last_assistant_message` 和 `turn.complete` 的 `answer` 是同一段话，两个事件互为备份：`turn.complete` 只在这一轮在跑、且见过本轮 `turn.start` 时结算，漏掉时由 `Stop` 拿同一段文本补上。`turn.complete` 的输入带 `reason` 和 `answer`：`reason` 为 `answer` 时，Mod 只看 `answer` 最后三行；以问号收尾，或命中 `plugin/hooks/detect.ts` 里 `PROSE_ASK` 那张词表，就报 `blocked`（`answer the question`）。词表是唯一权威，别在别处另抄一份。这里不读屏：任务行、TUI 文案和滚动历史都不进这条判定，后台任务还在跑时也不会误报；`aborted`、`refusal`、`error` 收尾一律回 `idle`，普通回答同样清掉上一轮留下的提问判定。`classic.Stop` 没有 `reason`，所以只在 `turn.complete` 还没结算过这一轮时才替它判一次；判成提问之后仍然读屏，登录门槛的文案会压过它。反过来，`Stop` 先到、`turn.complete` 后到，后者整条跳过：已经判出的提问不会因为一个迟到的 `reason` 被撤回，代价是中断的一轮会保留一次错误的 `blocked`，下一次提交就清掉。

## 等待前的通知

PTC 会话里模型提问由 REPL 工具内部的 AskService 承接：引擎先停在 `waitForPtcQuestion`，等人答完才执行内层工具、触发 `AskUserQuestion` 的 `tool.call`。等待前引擎会先走一遍 `onWillPrompt`，发出 `classic.Notification`（`notification_type` 为 `permission_prompt`，消息是 `needs your permission to use <工具名>`）。

2.182 及更早版本里，Mod 收不到这条通知：`HookManager.hasHooks` 不把 Mod 注册的 classic 钩子算进去。2.183 加入了 `modsClassicHookExists`，注册 `classic.Notification` 的 Mod 会让 `hasHooks` 为真，通知在等待前就到达。Mod 只认 `needs your permission to use ` 前缀，`AskUserQuestion` 报 `answer the question`，`ExitPlanMode` 报 `approve the plan`，其他报 `waiting for permission`。不用 `notification_type` 单独判断，是因为 `$.ui.notify` 也会落成 `permission_prompt`。通知里没有 `tool_use_id`，所以这条等待按工具名记；它在 `AskUserQuestion` 的 `tool.call` 到来时换成按 id 记的那条。被 Esc 取消、又没有 `PostToolUse` 的提问，要等轮末 `Stop` 才清。

## 已知边界

- 轮末最后一帧三次尝试全失败、之后没有事件：这一帧丢，面板停在上一状态。
- 另一个进程退出时留下的状态，要等本进程下一次上报才会被压过。
- 读屏失败一次即本进程不再读写屏，余下对话没有对话框兜底。
- 引擎自起的轮次若连 `turn.start` 都被采样掉，轮内可能报 `idle`，`turn.complete` 也不会替它收尾；同一次遗漏还会让上一轮的文字提问一直挂着，直到下一次提交才清。
- 一轮开跑之后迟到的 `turn.complete` 会被当成这一轮的结束：面板在本轮余下时间停在 `idle`，这一轮的轮末提问通知也随之丢失。hook 报来的等待或 `Stop` 的读屏能把状态改回 `blocked`，但轮次事实要等下一轮的提交／开轮才纠正；去重规则意味着它不会自己重发。
- `Stop` 先到、`turn.complete` 后到：这一轮已经结算，迟到的 `reason` 不翻案，中断的一轮会保留一次错误的 `blocked`，下一次提交清掉。
- 按工具名记的等待只认同一个 agent 的结算；事件里没有 `agentId` 时，子 agent 的结算会被当成主轮。
- 屏幕规则假设对话框取代输入框：TUI 若在轮内保留输入框，或对话框自己带一行输入（未编号的 `>` 行、`↵ send`），屏幕兜底会静默失效，退回「没命中」，只靠 hook 报的 blocked。证据离底部超过 3 行（例如对话框下方还有多行提示）同样算没命中——宁可漏，不可误报。
- `Stop` 的读屏在后台跑：如果 `session.end` 的释放先落地，读返回后还会补一帧，面板可能短暂停在已释放的 agent 上。
- 子 agent 归属来自事件里的 `agentId` 字段（`turn.*` 用它，classic 事件按同一约定读取）。引擎若不提供这个字段，子 agent 的轮末会被当成主轮处理。

## 为什么开销低

钩子跑在 CLI 进程里，事实的写入在钩子里同步完成，只有读屏与上报是后台的，每个事件都不另外启动 shell 或 Node 钩子进程。上报按状态和文案去重，一轮里五十次工具调用只发一次 `working` 和一次 `idle`。等待前的通知直接来自引擎事件，轮内不读屏；每次要报 `idle` 时读一次检测快照（`session.start` 空闲时、`session.end` 的 `clear`／`resume`、每轮 `Stop`），约 250ms，读屏和上报都在后台，这一轮从不等待 Herdr。单次上报有 2.5 秒超时，重试也在后台跑。

用 CodeBuddy 的 hooks（事件触发的外部脚本）实现同一件事，每个事件都要起一个 Node 进程，再由它调用 herdr，一轮五十次工具调用就是上百次进程启动。这个 Mod 只在可见状态变化时 spawn 一次 herdr，外加每次 idle 转变一次读屏。

## 相关 ADR

- [0001-socket-first-transport](adr/0001-socket-first-transport.md)（已被 0002 取代）
- [0002-mod-sandbox-cli-transport](adr/0002-mod-sandbox-cli-transport.md)
- [0003-screen-blocked-detection](adr/0003-screen-blocked-detection.md)
- [0004-poll-while-working](adr/0004-poll-while-working.md)（已被 0005 取代）
- [0005-prompt-notification](adr/0005-prompt-notification.md)
- [0006-prose-question](adr/0006-prose-question.md)（已被 0007 取代）
- [0007-turn-answer-not-screen](adr/0007-turn-answer-not-screen.md)（已被 0009 修订）
- [0008-turn-facts-and-delivery](adr/0008-turn-facts-and-delivery.md)
- [0009-turn-end-reads-for-dialogs](adr/0009-turn-end-reads-for-dialogs.md)
