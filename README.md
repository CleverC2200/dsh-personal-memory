# GEA 个人记忆插件

独立插件通过 GEA Host 管理当前账号的记忆。安装后正常激活，生成开关只由服务端当前完整身份保存，首次关闭。关闭生成后已有记忆仍参与召回，插件整体停用走 Core 插件管理。凭据、Hindsight 地址和服务器模型配置由 GEA/公司网关持有。

pre-step 仅接纳本次新领取且 source.kind=user 的文字，不回扫 history、replay 或 seed。按已验证开关与版本准入后，在对应 turn/end 后串行后台提取稳定工作背景、表达偏好与工作习惯，不等待提取完成即可继续聊天。助手、工具、插件注入、附件内容、引用、假设、凭据和临时任务不进入保存。没有候选不产生条目。来源 ID 和时间取自已提交的新消息事件。请求失败先查询原操作回执；仅在确认未登记、失败可重试且身份、开关、版本和来源仍有效时，以同一操作 ID 受控重试。不持久保存待重放的原始输入。

召回通过 Host 当前身份请求。支持协议 2 的网关负责主题查询；旧网关仍由插件在明确询问个人身份、表达偏好或工作习惯时补查主题，结果去重后共用正文预算。问候、算式、翻译和无明确指代的孤立追问跳过召回。涉及上次、指代多个对象或省略主题的细节追问，仅在当前同身份会话有明确用户主题时补充检索上下文。禁止查询的内容不作为后续主题。长消息保持原始输入，仅从适合检索的问题与限制中选择查询内容。

命中时向模型追加一条带 plugin:gea-personal-memory 与 scope 的背景消息，包含来源和更新时间，每轮最多五条。未命中、服务暂不可用、部分结果和未执行分别记录本轮状态，不代表账号没有记忆，也不把未读取个人内容的会话绑定为已使用记忆。取消、身份切换或召回期间记忆版本变化后旧内容不追加；权限拒绝保持失败。新生成、手工维护与删除屏障的协议单一来源是同组 GEA 的 docs/memory/protocol.md 和 src/shared/memory-contract.ts。正文只存 Hindsight；本插件不保存输入副本。

源码测试使用固定 Core 的真实消息构造器，tests/agent-http.integration.mjs 还装载真实 AgentLoop、Session、插件事件、Host 传输和本地公司网关，外部 GEA、模型及 Hindsight 为 HTTP 合成替身。该测试在同一会话核对协议 2 的活动记录、实际写入和本轮注入，不将历史注入计为本轮召回。测试使用同组 ../dsh-gea-plugin 和 ../../official-latest-standard，可通过 DSH_CORE_PATH 指定本票固定 Core。npm run test:integration 运行该组合验收，npm test 运行独立插件测试。该组合实际使用 Host 的持久会话账本，但不证明真实账号、服务器部署、Native 或正式发行。

## 当前账号设置页

支持记忆插件在线更新的 GEA 会从频道的可选引用检查本插件，沿现有安装与重启确认流程更新。旧 GEA 需先通过原三包通道升级并重启；完整客户端不需要因此重新打包。构建会将相同的包版本标识编入 Host 和 client，`npm run package:plugin -- --destination /绝对路径/新目录` 生成不含开发依赖和脚本的生产归档，供更新器校验。已有记忆、生成开关及会话归属保持不变。

`build:client` 编译公开 `./client` 入口，DSH 通过包元数据加载，并注册现有 `settings.section` 的“记忆与进化”。CI 先构建 client，再由 `check:package` 核对 dry-run 包包含所有声明的 exports；缺少 client 产物会失败。设置 shell、焦点锁定、Escape 与滚动归 Core。页面通过 `/api/gea-proof/memory/*` 调用 GEA Host，不持有登录凭据或 Hindsight key。开关按服务端当前身份保存，首次关闭；网络结果未知时查询原 operationId，阻止重复提交。设置列表支持搜索和三个分类。

协议的单一来源是同组 GEA 的 `docs/memory/protocol.md` 与 `src/shared/memory-contract.ts`。自动提取与召回走 Host-only 能力。编辑支持分类和内容、版本冲突重新加载、失败保留草稿，以及未知操作查询与同 ID 重试。来源由 Host 核持久会话归属与原消息存在性，再由 Core 打开会话；当前账号不可访问时只显示来源不可用。删除单条需二次确认，清空全部分类需输入“清空”，两者保持生成开关和聊天记录。清理结果未知时继续查询原操作；服务端完成后清除当前存活的文档、派生内容、含正文的异步任务和内容性元数据。备份与 WAL 不承诺即时擦除，恢复时须重放删除元数据。

支持活动上报的 Host 会在设置页折叠显示当前身份最近十轮的召回与生成结果，可手动刷新。记录只在本机内存中保留时间、状态和计数，身份切换后清空，不包含正文、会话 ID 或操作 ID。已提供给模型不代表模型已采用；旧回执的“已处理”也不承诺新增保存。旧 Host 无活动上报能力或列表未返回活动字段时，原有设置功能继续可用。生成失败时提示重新表达，不自动重放历史。

浏览器验收使用固定 Core 的真实 SlotRegistry、SettingsRoot 与公共 primitive。设置 `DSH_CORE_PATH` 和 `MEMORY_UI_OUTPUT` 后执行 `node tests/build-ui-fixture.mjs`，再以相同输出目录执行 `node tests/serve-ui-fixture.mjs`。后者使用同组 GEA Host 传输和 Python 网关，GEA/Hindsight 为本地合成 HTTP 替身；它不代表真实账号、Native 装载或服务器部署通过。

会话在首次实际使用记忆时按 GEA 完整身份绑定。切账号会取消旧等待并清理页面草稿；带旧身份记忆的会话不能继续提交给新账号模型，恢复、fork 和压缩沿用同一限制。缺少可信归属的旧记忆历史拒绝认领。Core 本地历史仍可由同一 OS 用户查看。

## 来源与许可

旧试点源自 GEA 408fce84 的 plugins/personal-memory，本轮已替换旧 OV 执行合同。上游许可与来源保留在 [NOTICE.md](NOTICE.md) 和 [vendor/LICENSE](vendor/LICENSE)。本包保持 private 与 UNLICENSED，不自动发布 npm。

在合成 fixture 服务给出 URL 后，设置 MEMORY_UI_URL 与同一 MEMORY_UI_OUTPUT，运行 node --test tests/edit.browser.mjs 可验证编辑、冲突、未知回执、来源成功/失败、Escape 焦点恢复和初次读取失败文案。浏览器测试使用同组 GEA 的 Playwright 依赖。该服务只用公开 HTTP 生成合成条目，并通过 Host-only bindSession 建立合成来源绑定，没有浏览器自授 sessionId 的入口。

## 首次个性化设置

Workbench 在空白会话欢迎区提供 gea.home.personalization 插槽。登录身份确认后，插件读取当前账号引导状态。新账号可分四步设置业务范围、表达偏好和工作习惯并统一确认。稍后保留继续入口，跳过后可从「记忆与进化」再次进入。未确认的修改只在当前弹窗保留，身份变化丢弃旧草稿和迟到回执。手动设置独立于生成开关，修改或清空时不伪造会话和消息。

当前快捷选项沿用业务提供的首批名称，未列出的关注点可在更多偏好中补充。选项表达工作偏好，不能决定可见数据或授予访问权限。普通问数只引用预设的回答详略、呈现方式和分析顺序，不自动传入任何业务范围、指标、常用步骤或自由文本。单独询问“我设置的业务范围是什么？”可查看该类本人设置。工具调用和工作台筛选不读取这些设置。

使用同组 GEA、Workbench 和已登记的 Core。在已有 UI fixture 构建后，以 MEMORY_UI_EMPTY=1 启动 tests/serve-ui-fixture.mjs，将输出 URL 传给 MEMORY_UI_URL，运行 node --test tests/guide.browser.mjs。每轮使用新 fixture 数据库。原有活动、编辑、删除和切换身份用例分别使用带样本数据的独立实例。合成服务不会调用正式模型、账号或业务查询。
