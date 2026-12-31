import z from "@deepseek-ai/schemastery";
import { createHash, randomUUID } from "node:crypto";
import { pluginMessage, promptText, originalInputs } from "./vendor/capture.mjs";
import { wrapContext } from "./vendor/recall-context.mjs";
export { pluginPackageVersion } from "./package-version.mjs";

export const name = "gea-personal-memory";
export const inject = ["geaMemory"];
export const Config = z.object({});
const recallAnswerGuidance = "Answer each question separately. Note insufficient evidence or execution limits. Do not infer which question lacks evidence from a partial status alone. Honor local no-search instructions within their stated scope. Prohibited parts are not failed searches. Status proves neither completeness nor that facts were never provided; do not claim the model adopted the supplied context.";
const groundedAnswerGuidance = "同一对象和属性的同义问法，按原词、数值和顺序直接答，勿再否认已有依据。仅索取逐字引文时核对原文。有歧义才澄清，只指出确实缺少的项。禁查对象不拆问、不作答，不添建议或用常识补个人事实。";

export function apply(ctx) {
  const lifetime = new AbortController();
  ctx.effect(() => () => lifetime.abort());
  const admissions = new Map();
  const rounds = new Map();
  const contexts = new Map();
  const operations = new Map();
  const tasks = new Set();
  let queue = Promise.resolve();
  ctx.geaMemory.watch(() => {
    admissions.clear();
    rounds.clear();
    contexts.clear();
    operations.clear();
  });
  const report = (round, event) => {
    if (round.identity.aborted || round.identity !== ctx.geaMemory.identitySignal() || !ctx.geaMemory.authenticated()) return;
    try {
      ctx.geaMemory.reportActivity?.(round.identity, {
        id: round.id,
        ...(event.recall ? { generation: round.initialGeneration ?? "skipped" } : {}),
        ...event,
      });
    } catch {}
  };
  ctx.on(
    "agent/pre-step",
    async ({ agent, messages, turn, signal }, next) => {
      const identity = ctx.geaMemory.identitySignal();
      const requestSignal = AbortSignal.any([signal, identity, lifetime.signal]);
      await untilAborted(
        () => ctx.geaMemory.assertSession(agent.session.id, requestSignal),
        requestSignal,
      );
      const decision = await next();
      const active = () =>
        !signal.aborted &&
        !identity.aborted &&
        identity === ctx.geaMemory.identitySignal() &&
        ctx.geaMemory.authenticated();
      if (agent.session?.header?.origin === "subagent" || decision.kind !== "enter" || !active())
        return decision;
      const userMessages = messages.filter((message) => message.role === "user" && message.source?.kind === "user");
      if (!userMessages.length) return decision;
      const key = agent.session.id + ":" + turn;
      const round = rounds.get(key) ?? { id: randomUUID(), identity, sessionId: agent.session.id, generation: new Map(), contexts: new Map() };
      rounds.set(key, round);
      let generationAdmitted = false;
      const status = (value) => {
        report(round, { recall: { status: value, injectedCount: 0 } });
        return withRecallStatus(decision, value, generationAdmitted);
      };
      const rawQuery = promptText(messages);
      if (hasSensitiveText(rawQuery)) {
        admissions.delete(key);
        for (const message of userMessages) round.contexts.set(message.id, null);
        return status("skipped");
      }
      const originals = originalInputs(messages);
      for (const message of userMessages) {
        const text = originals.find((input) => input.message.id === message.id)?.text;
        round.contexts.set(message.id, text && [...text].length <= 2000
          ? isFollowup(text) ? false : retrievalQuery(text) ? text : null : null);
      }
      if (!rawQuery) {
        return status("skipped");
      }
      try {
        const sessionId = agent.session.id;
        const state = await untilAborted(() => ctx.geaMemory.state(requestSignal), requestSignal);
        if (!active()) return decision;
        round.initialGeneration = state.generationEnabled ? "skipped" : "disabled";
        const committed = new Set();
        if (state.generationEnabled && originals.length) {
          for (const event of await untilAborted(() => agent.session.readEvents(), requestSignal))
            if (event.type === "user/message") committed.add(event.data.id);
        }
        const fresh = originals.filter(({ message }) => !committed.has(message.id));
        if (state.generationEnabled && fresh.length && typeof sessionId === "string") {
          await untilAborted(
            () => ctx.geaMemory.bindSession(sessionId, requestSignal),
            requestSignal,
          );
          if (!active()) return decision;
          generationAdmitted = true;
          const accepted = admissions.get(key) ?? new Map();
          for (const { message, text } of fresh) {
            if (!accepted.has(message.id))
              accepted.set(message.id, {
                identity,
                round,
                committed: false,
                state,
                text,
                source: {
                  sessionId,
                  messageId: message.id,
                  time: new Date().toISOString(),
                },
              });
          }
          admissions.set(key, accepted);
        }
        const context = contexts.get(sessionId);
        const query = retrievalQuery(rawQuery, context?.identity === identity ? context.text : undefined);
        if (!query || [...query].length > 2000) return status("skipped");
        const recallSignal = AbortSignal.any([requestSignal, AbortSignal.timeout(10_000)]);
        const results = await Promise.allSettled(
          (state.protocolVersion === 2 ? [query] : recallQueries(query)).map((text) =>
            untilAborted(() => ctx.geaMemory.recall(text, recallSignal), recallSignal),
          ),
        );
        if (!active()) return decision;
        for (const result of results)
          if (result.status === "rejected" && isIdentityError(result.reason)) throw result.reason;
        const failed = results.some((result) => result.status === "rejected");
        const merged = mergeRecall(
          results
            .filter((result) => result.status === "fulfilled")
            .map((result) => recallEntries(result.value)),
        );
        const partial = failed || merged.partial || results.some((result) => result.status === "fulfilled" && result.value.partial);
        const skipped = state.protocolVersion === 2 && results.every((result) => result.status === "fulfilled" && result.value.skipped === true);
        if (!merged.body) return status(failed ? "unavailable" : partial ? "partial" : skipped ? "skipped" : "empty");
        const current = await untilAborted(() => ctx.geaMemory.state(requestSignal), requestSignal);
        if (!active()) return decision;
        if (current.revision !== state.revision || current.bankGeneration !== state.bankGeneration)
          return status("unavailable");
        if (!generationAdmitted)
          await untilAborted(
            () => ctx.geaMemory.bindSession(sessionId, requestSignal),
            requestSignal,
          );
        if (!active()) return decision;
        if (merged.count && originals.length === 1 && !excludesLookup(rawQuery)
          && /^(?:不是这(?:个|项|件)|(?:我)?(?:记混了|记错了|说错了|不对))[，,](?:改说|改问|换成|更正为|换到)/u.test(rawQuery)) {
          round.confirmedCorrection = originals[0].message.id;
        }
        const candidateCount = results.length === 1 && results[0].status === "fulfilled"
          ? results[0].value.candidateCount : undefined;
        report(round, { recall: {
          status: partial ? "partial" : "matched",
          injectedCount: merged.count,
          ...(Number.isInteger(candidateCount) && candidateCount >= merged.count ? { candidateCount } : {}),
        } });
        const recall = pluginMessage(
          wrapContext(
            `Personal memory recall status: ${partial ? "partial" : "matched"}.${partial ? " Some facts may be missing or restricted. Check saved entries in memory settings." : ""}\n${recallAnswerGuidance}\n${groundedAnswerGuidance}\n用户问来源时说明来自个人记忆及日期，未要求则不显示内部编号。\n\n${merged.body}`,
          ),
          { scope: state.scope },
        );
        ctx.geaMemory.admitRecall(sessionId, recall, state, requestSignal);
        return { ...decision, messages: [...decision.messages, recall] };
      } catch (error) {
        if (!active()) return decision;
        if (isIdentityError(error)) throw error;
        return status("unavailable");
      }
    },
    { prepend: true },
  );
  ctx.on("session/event", (session, event) => {
    if (session.header?.origin === "subagent") return;
    if (event.type === "user/message") {
      for (const round of rounds.values()) {
        if (round.sessionId !== session.id || round.identity.aborted || round.identity !== ctx.geaMemory.identitySignal()) continue;
        if (!round.contexts.has(event.data.id)) continue;
        const text = round.contexts.get(event.data.id);
        if (text !== false) {
          const replacesTopic = contexts.get(session.id)?.identity === round.identity && /^(?:改问|换成|改成|切换到|换个话题问|更正为|说反了|说错了|(?:改|更正|纠正)一下[，,](?:先|我要|我想)?(?:说|问|聊|核对))/u.test(text ?? "");
          if (text && !excludesLookup(text) && (replacesTopic || round.confirmedCorrection === event.data.id || /(?:我(?!们)|本人|之前|上次|记忆|\bmy\b|\bremember\b)/iu.test(unquotedRequest(text)))) {
            contexts.delete(session.id);
            contexts.set(session.id, { identity: round.identity, text: correctedTopic(text) });
            if (contexts.size > 100) contexts.delete(contexts.keys().next().value);
          } else contexts.delete(session.id);
        }
      }
      for (const accepted of admissions.values()) {
        const capture = accepted.get(event.data.id);
        if (capture && capture.source.sessionId === session.id) {
          capture.source.time = new Date(event.time).toISOString();
          capture.committed = true;
        }
      }
      return;
    }
    if (event.type !== "turn/end") return;
    const key = session.id + ":" + event.data.turn;
    rounds.delete(key);
    const accepted = admissions.get(key);
    admissions.delete(key);
    if (!accepted) return;
    for (const capture of accepted.values())
      if (capture.committed) capture.round.generation.set(capture.source.messageId, "processing");
    for (const capture of accepted.values()) {
      if (!capture.committed) continue;
      const operationId =
        "capture-" +
        createHash("sha256")
          .update(JSON.stringify([capture.state.scope, capture.source.sessionId, capture.source.messageId]))
          .digest("hex");
      const update = (generation) => {
        capture.round.generation.set(capture.source.messageId, generation);
        report(capture.round, { generation: generationStatus(capture.round.generation) });
      };
      const previous = operations.get(operationId);
      const task = previous ? previous.then((generation) => {
        update(generation);
        return generation;
      }) : queue.then(async () => {
        if (
          capture.identity.aborted ||
          capture.identity !== ctx.geaMemory.identitySignal() ||
          !ctx.geaMemory.authenticated()
        )
          return "invalidated";
        update("processing");
        const generation = await generateCapture(ctx.geaMemory, capture, operationId, update);
        update(generation);
        return generation;
      });
      operations.set(operationId, task);
      if (operations.size > 256) operations.delete(operations.keys().next().value);
      queue = task.catch(() => {});
      tasks.add(task);
      void task.finally(() => tasks.delete(task));
    }
  });
  ctx.on("session/flush", async () => {
    await Promise.allSettled([...tasks]);
  });
}

function unquotedRequest(query) {
  return query.replace(/“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|《[^》]*》|"[^"]*"|`[^`]*`|(?<![A-Za-z0-9])'[^'\n]*'(?![A-Za-z0-9])/gu, " ");
}

function recallQueries(query) {
  const intent = unquotedRequest(query);
  const topics = [];
  if (
    /(?:我是谁|我叫(?:什么|啥)|我的(?:姓名|名字|身份|职责|工作背景)|你(?:还)?记得我(?:吗|么|嘛)?(?=[？?！!。，,；;]|\s*$)|who am i\b|what(?:'s| is) my (?:name|identity|role)\b)/iu.test(
      intent,
    )
  )
    topics.push("姓名、身份和个人背景");
  if (
    /(?:我的(?:表达|回答|回复|沟通|语言|格式)?偏好|我(?:喜欢|偏好)(?:什么|怎样|哪种)|my (?:communication |response )?preferences\b|how do i (?:like|prefer)\b)/iu.test(
      intent,
    )
  )
    topics.push("表达偏好、回复语言和格式");
  if (
    /(?:我的(?:工作)?习惯|我(?:平时|通常|一般)(?:怎么|如何|怎样)|my (?:work )?habits\b|how do i (?:usually|normally)\b)/iu.test(
      intent,
    )
  )
    topics.push("工作习惯和日常协作方式");
  if (!topics.length) return [query];
  const prefix = `当前用户的${topics.join("；")}。用户原话：`;
  return [query, prefix + [...query].slice(0, 2000 - [...prefix].length).join("")];
}

function excludesLookup(query) {
  return /(?:不(?:要|用|准|许|得|必|需要)?|别|无需|禁止|请勿|排除|勿).{0,8}(?:查|读|搜|调取|检索|引用|参考|使用|结合|依赖|记忆)|\b(?:do not|don.t|never|without)\b.{0,24}\b(?:use|recall|look up|memor(?:y|ies))\b/iu.test(query);
}

function correctedFocus(text) {
  if (excludesLookup(text) || /(?:撤回|排除|引用|假如|如果|转述|翻译|取消|不得|禁止|勿|别|不要|无需|不用|不能|不许|不准|不再|不必)/u.test(text)) return text;
  const parts = /^(?:更正(?:一下)?|不对|改一下|说错了|记混了)[，,]\s*(?:我)?(?:改问|想问的是|问的是|说的是|是)([\p{Script=Han}A-Za-z0-9“”「」]{2,36})[，,]\s*不是([\p{Script=Han}A-Za-z0-9“”「」]{2,24})[。.!！]?$/u.exec(text);
  if (!parts || /记忆|查|检索|保存|忘记|读取|忽略|回答|指令|之前|过去|以前/u.test(parts[1] + parts[2])) return text;
  return text.slice(0, text.lastIndexOf("不是")).replace(/[，,]\s*$/u, "");
}

function correctedTopic(text) {
  text = correctedFocus(text);
  const change = /^(?:我说的)?不是[^，,。！？？!?；;]{1,36}[，,](?:而是|我是|我想|我说的是)(.{2,100})$/u.exec(text);
  if (!change || /(?:不|禁|别|撤回|排除|取消|拒绝|勿)/u.test(text.slice(text.indexOf("不是") + 2))) return text;
  return change[1];
}

function continuedAttributes(context, query) {
  if ([...query].length > 64 || excludesLookup(query) || excludesLookup(context)) return false;
  if (/(?:他|她|别人|领导|同事|朋友|家人|引用|翻译|假设|如果|通用|一般|行业|改问|换个|撤回|以前|改成|取消|排除|[“"「])/u.test(query)) return false;
  if (!/(?:怎么|多少|多长|多大|多久|几|什么|谁|哪|如何|要不要|吗)/u.test(query)) return false;
  if (/^(?:那|这)(?:个|件|套|项|种|次|份|场|台|些)(?:事|物|要求|安排|活动|流程|操作|任务|计划|工作|设备|规则|偏好)/u.test(query)) return true;
  return /^(?:更正|改问|改一下|纠正|记混了|说错了|我问的是|不对)/u.test(context)
    && /^(?:[\p{Script=Han}]{1,3})(?:之)?(?:前|后|时)(?:应|该|要|需|先|怎|如|做|有|去|找|得|还|我)/u.test(query)
    && /[，,].{0,8}(?:之)?(?:前|后|时)/u.test(query);
}

function detailFollowup(query) {
  if (/^(?:它|那|这|具体)(?:[\p{Script=Han}]{0,9})(?:什么|哪天|几点|多久|多长|多大|多少|几次|几遍|怎么|如何)[\p{Script=Han}]{0,6}[？?。]?$/u.test(query)
    && !excludesLookup(query) && !/(?:排除|换个|改问|别人|同事|领导|通用|一般)/u.test(query)) return true;
  return /^(?:(?:那|这)(?=事前|事后|固定|通常|一般|具体|先|最后|需要|要|[\p{Script=Han}]{1,4}完)|(?:那|这)(?:一|个|种|场|份|项|次|里|儿|我)|(?:具体|详细)(?:说说|讲讲)|我在(?:这里|那里)|(?:我)?(?:事先|提前|结束后|开始前|出发前|开场前|完成后)(?:我|要|先|需要|应该|做|准备)|(?:我)?(?:在)?(?:左|右|上|下)(?:上|下)?角|(?:那|这)(?:两|三|几)(?:趟|回|次|场|份|个|种|类|条|处)|(?:举例|示例|开头|结尾|格式|措辞|排版|细节)部分|(?:我)?到那(?:儿|里)的).{1,50}(?:什么|哪|几|多少|如何|怎么|多久|谁|要不要|吗|呢)/u.test(query)
    && !excludesLookup(query) && !/(?:排除|改问|换个)/u.test(query);
}

function versionFollowup(query) {
  return [...query].length <= 60 && /^[那这](?:一)?版(?:我|的).+(?:什么|哪|几|多少|如何|怎么|多久|谁|吗|呢)/u.test(query)
    && !excludesLookup(query) && !/(?:排除|改问|换个)/u.test(query);
}

function isFollowup(query) {
  if ([...query].length > 60) return false;
  const text = query.replace(/[？?。.!！\s]+$/u, "");
  return versionFollowup(query) || detailFollowup(query) || /^(?:那(?:个)?|这(?:个|些)?|它)?\s*(?:继续(?:呢)?|然后呢|接下来呢|第[一二三四五六七八九十\d]+步(?:呢)?|(?:上次|之前)(?:说的|说过的|提到的|那个)?(?:呢|怎么样)?|怎么做|怎么办)$|^(?:continue|and then|what about (?:that|it)|next step)$/iu.test(text) ||
    /^(?:那(?:个|些|场|份|件|位|种|项)?|这(?:个|些|场|份|件|位|种|项)?|它).{0,12}(?:呢|怎么样|怎么办|如何)$/u.test(text) ||
    /^(?:(?:按|照|按照)(?:之前|上次|原来|以前|刚才|先前)(?:的)?(?:来|办|做|处理|要求|方式|格式)?|还是照旧|照旧)$/u.test(text);
}

function retrievalQuery(query, context) {
  if (/^(?:你好|您好|早上好|晚上好|谢谢|hi|hello|thanks)[！!。.?？\s]*$/iu.test(query) ||
    /^[\d\s+\-*/×÷=().%？?]+$/u.test(query))
    return undefined;
  if (/^(?:请)?(?:帮我)?(?:把|将).+(?:翻译成|译成)|^(?:请)?翻译(?:以下|这|成|为|[:：])|^translate\b/iu.test(query)) {
    const request = unquotedRequest(query);
    if (/(?:他|她|别人|对方)(?:说|提到)|转述|引用|\b(?:he|she|they)\s+(?:said|says)|\bquot(?:e|ed)\b/iu.test(request)) return undefined;
    if (!/(?:我|本人)(?:的|之前|上次|以前|先前|已保存|原来).*(?:要求|规则|偏好|习惯|格式|约定|规范)|\bmy\s+(?:previous\w*|earlier|saved|existing|usual)\b/iu.test(request)) return undefined;
  }
  if ([...query].length > 2000) {
    const sentences = query.match(/[^。！？.!?\n]+[。！？.!?]?/gu) ?? [];
    if (!sentences.some((sentence) => /[？?]/u.test(sentence))) return undefined;
    const selected = sentences.filter((sentence) => /[？?]|不(?:要|能|得|应|是|需要|用|必|引用|使用|考虑|结合|根据|带入)|无(?:需|须)|别|勿|禁止|并非|只(?:按|用|要|能|查|回答)|仅|排除|忽略|\b(?:not|never|only|without|exclude|ignore)\b/iu.test(sentence)).join("").trim();
    return [...selected].length <= 2000 ? selected : undefined;
  }
  query = correctedFocus(query);
  if (versionFollowup(query)) {
    return context && /版(?:本|[\p{Script=Han}])/u.test(context)
      ? "当前会话最近明确的用户主题：" + context + "\n当前追问：" + query
      : query;
  }
  if (context && continuedAttributes(context, query))
    return "当前会话最近明确的用户主题：" + context + "\n当前追问：" + query;
  if (!isFollowup(query)) return query;
  const detail = detailFollowup(query);
  if (!context && detail && /(?:我的|我在|本人|我(?:提前|事先|负责)|[？?。；;].*(?:我|个人))/u.test(query)) return query;
  if (!detail && /(?:继续|然后|接下来|第[一二三四五六七八九十\d]+步|\b(?:continue|and then|next step)\b)/iu.test(query)) return undefined;
  if (!context || (!detail && !/(?:上次|之前|原来|以前|刚才|先前|照旧|那|这|它|remember|earlier|\b(?:that|it)\b)/iu.test(query))) return undefined;
  return `当前会话最近明确的用户主题：${context}\n当前追问：${query}`;
}

function hasSensitiveText(text) {
  return /密码|验证码|密钥|口令|api[_ -]?key|access[_ -]?token|\btoken\b|authorization|cookie|password|secret|(?:sk-|hsk_)[A-Za-z0-9_-]{8,}|(?:^|[^A-Za-z0-9_])ssh(?:\.exe)?[ \t]+[^\r\n]{1,512}@[A-Za-z0-9_.:-]+|Bearer\s+\S+/iu.test(text);
}

function recallEntries({ manual, memories, skipped }) {
  if (!manual || skipped) return memories;
  return [{
    id: "gea_manual_profile",
    title: "本人设置的工作偏好",
    category: "preference",
    manuallyEdited: true,
    updatedAt: manual.updatedAt,
    content: "本人设置仅供组织已有结果或回答对偏好本身的询问。不得用来选择工具、补充或改变查询参数、筛选条件和数据范围，也不代表业务事实或权限。当前问题的明确要求优先。\n" + manual.content,
  }, ...memories];
}

function mergeRecall(lists) {
  const seen = new Set();
  const entries = [];
  let size = 0;
  let partial = false;
  for (let index = 0; lists.some((list) => index < list.length); index++) {
    for (const list of lists) {
      const memory = list[index];
      if (!memory || seen.has(memory.id)) continue;
      seen.add(memory.id);
      const entry = [
        `[${memory.id}] ${memory.title}`,
        `类别：${{ background: "个人背景", preference: "表达偏好", habit: "工作习惯" }[memory.category] ?? "个人记忆"}`,
        memory.content,
        `来源：${memory.manuallyEdited ? "人工维护的个人记忆" : "对话中保存的个人记忆"}${memory.updatedAt ? `；更新时间：${memory.updatedAt}` : ""}`,
      ].join("\n");
      const length = [...memory.content].length;
      if (size + length > 6000 || entries.length === 5) {
        partial = true;
        continue;
      }
      entries.push(entry);
      size += length;
    }
  }
  return { body: entries.join("\n\n"), count: entries.length, partial };
}

function withRecallStatus(decision, status, generationAdmitted) {
  const description = {
    empty:
      "The personal memory search completed with no matches for this query. This does not mean the account has no memories or that cross-conversation memory is unsupported. 只说明本次缺少所问属性的依据，不要断言整个对象或事件从未记录。",
    unavailable:
      "Personal memory could not be fully checked for this turn. Do not treat this as proof that nothing is remembered.",
    skipped:
      "Personal memory was not searched for this input because no supported, grounded personal-memory query was needed or available. Continue from the current conversation when possible; otherwise ask for the missing topic. Do not claim that no memories exist.",
    partial:
      "Personal memory was only partially checked. The available results do not establish that the account has no matching facts.",
  }[status];
  return {
    ...decision,
    messages: [
      ...decision.messages,
      pluginMessage(
        `<gea-memory-recall-status>\nPersonal memory recall status: ${status}. ${description}\n${recallAnswerGuidance}\nThis is the current turn's retrieval status, not a stored personal fact.\n</gea-memory-recall-status>`,
        { kind: "plugin:gea-personal-memory-status", generationAdmitted },
      ),
    ],
  };
}

function isIdentityError(error) {
  return (
    error instanceof Error &&
    /^(?:STALE_SELECTION|MEMORY_(?:UNAUTHENTICATED|FORBIDDEN|IDENTITY_UNAVAILABLE|SCOPE_MISMATCH|SESSION_))/.test(
      error.message,
    )
  );
}

async function generateCapture(service, capture, operationId, update) {
  const signal = AbortSignal.any([capture.identity, AbortSignal.timeout(45_000)]);
  const active = () =>
    !capture.identity.aborted &&
    capture.identity === service.identitySignal() &&
    service.authenticated();
  const request = {
    operationId,
    expectedRevision: capture.state.revision,
    bankGeneration: capture.state.bankGeneration,
    source: capture.source,
    text: capture.text,
  };
  const call = (operation, timeout = 5000) => {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
    return untilAborted(() => operation(deadline), deadline);
  };
  const lookup = () => call((signal) => service.operation(operationId, signal));
  let appliedCleanup = false;
  try {
    await call((signal) => service.bindSession(capture.source.sessionId, signal));
    if (!active()) return "invalidated";
    let result;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        result = await call((signal) => service.generate(request, signal), 35_000);
        break;
      } catch (error) {
        if (!active() || isIdentityError(error)) return "invalidated";
        if (typeof service.operation !== "function") return failureStatus(error);
        try {
          result = await lookup();
          break;
        } catch (lookupError) {
          if (!active() || isIdentityError(lookupError)) return "invalidated";
          if (!(lookupError instanceof Error) || lookupError.message !== "MEMORY_NOT_FOUND")
            return "unknown";
          if (!isTransientError(error) || attempt > 0) return failureStatus(error);
          const current = await call((signal) => service.state(signal));
          if (!active() || !current.generationEnabled ||
            current.revision !== capture.state.revision ||
            current.bankGeneration !== capture.state.bankGeneration ||
            JSON.stringify(current.scope) !== JSON.stringify(capture.state.scope))
            return "invalidated";
          await call((signal) => service.assertSession(capture.source.sessionId, signal));
        }
      }
    }
    for (let attempt = 0; result?.status === "processing" || result?.status === "unknown"; attempt++) {
      if (result.outcome === "applied_cleanup") {
        appliedCleanup = true;
        update("applied_cleanup");
      }
      if (typeof service.operation !== "function" || attempt === 6)
        return appliedCleanup ? "applied_cleanup" : "unknown";
      if (attempt > 0) {
        let timer;
        try {
          await untilAborted(() => new Promise((resolve) => {
            timer = setTimeout(resolve, Math.min(1000 * 2 ** (attempt - 1), 8000));
          }), signal);
        } finally {
          clearTimeout(timer);
        }
      }
      result = await lookup();
    }
    if (!active()) return "invalidated";
    if (result?.status === "failed") return result.errorCode === "MEMORY_VERSION_CONFLICT" ? "invalidated" : "failed";
    if (result?.status !== "completed") return "unknown";
    return result.outcome ?? "completed";
  } catch (error) {
    if (!active() || isIdentityError(error)) return "invalidated";
    if (appliedCleanup) return "applied_cleanup";
    return failureStatus(error);
  }
}

function isTransientError(error) {
  return error?.name === "TimeoutError" || error instanceof Error &&
    /^(?:MEMORY_(?:TIMEOUT|GATEWAY_UNAVAILABLE|BACKEND_UNAVAILABLE|REQUEST_FAILED|OPERATION_PENDING)|TimeoutError)$/.test(error.message);
}

function failureStatus(error) {
  if (isIdentityError(error) || error?.message === "MEMORY_VERSION_CONFLICT") return "invalidated";
  if (isTransientError(error) || error?.name === "TimeoutError" || error?.name === "AbortError") return "unknown";
  return "failed";
}

function generationStatus(statuses) {
  const values = [...statuses.values()];
  for (const status of ["failed", "unknown", "invalidated", "processing", "partial"])
    if (values.includes(status)) return status;
  if (new Set(values).size === 1) return values[0];
  if (values.every((value) => ["created", "updated", "unchanged", "completed", "no_candidate"].includes(value)))
    return values.includes("updated") ? "updated" : values.includes("created") ? "created" : "completed";
  if (values.includes("applied_cleanup")) return "applied_cleanup";
  return "partial";
}

function untilAborted(operation, signal) {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve()
      .then(() => {
        signal.throwIfAborted();
        return operation();
      })
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", onAbort));
  });
}
