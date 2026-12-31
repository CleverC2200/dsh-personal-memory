import assert from "node:assert/strict";
import test from "node:test";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { apply } from "../index.mjs";

const scope = { environment: "production", tenantId: "0", userId: "fixture" };
const input = (text, kind = "user") =>
  createUserMessage({ source: { kind }, content: [{ type: "text", text }] });
const saved = {
  id: "memory-1",
  category: "preference",
  title: "表达偏好",
  content: "用户偏好简短中文回复。",
  version: 1,
  manuallyEdited: false,
  source: { sessionId: "s", messageId: "m", time: "2026-10-29T00:00:00Z" },
  updatedAt: "2026-10-29T00:00:00Z",
};
function fixture(overrides = {}, config = { enabled: true }) {
  const identity = new AbortController();
  const hooks = new Map();
  const captures = [];
  const queries = [];
  const activity = [];
  const session = { readEvents: async () => [], id: "session-1", header: { origin: "user" } };
  const service = {
    authenticated: () => true,
    identitySignal: () => identity.signal,
    watch: () => () => {},
    reportActivity: (identity, event) => activity.push({ identity, ...event }),
    admitRecall() {},
    bindSession: async () => {},
    assertSession: async () => {},
    state: async () => ({
      scope,
      generationEnabled: true,
      revision: 1,
      bankGeneration: 0,
    }),
    recall: async (query) => {
      queries.push(query);
      return { scope, memories: [saved] };
    },
    generate: async (value) => {
      captures.push(value);
      return { scope, operationId: value.operationId, status: "completed" };
    },
    ...overrides,
  };
  apply(
    {
      effect: (start) => start(),
      geaMemory: service,
      on(event, handler) {
        hooks.set(event, handler);
      },
    },
    config,
  );
  const messages = [input("我喜欢简短中文回复")];
  const decision = { kind: "enter", messages, startsRequestSeries: true };
  const controller = new AbortController();
  const payload = {
    agent: { session },
    messages,
    turn: 1,
    step: 1,
    signal: controller.signal,
  };
  return {
    service,
    identity,
    controller,
    captures,
    queries,
    activity,
    decision,
    payload,
    run: (next = async () => decision) => hooks.get("agent/pre-step")?.(payload, next) ?? next(),
    end: (commit = true) => {
      if (commit)
        for (const message of decision.messages)
          if (message.role === "user")
            hooks.get("session/event")?.(session, {
              type: "user/message",
              time: Date.now(),
              data: message,
            });
      return hooks.get("session/event")?.(session, {
        type: "turn/end",
        time: Date.now(),
        data: { turn: payload.turn, reason: "complete" },
      });
    },
    flush: () => hooks.get("session/flush")?.(session),
  };
}
test("pre-step appends scoped personal memory and generation runs only after turn end", async () => {
  const f = fixture();
  const result = await f.run();
  assert.equal(result.messages.length, 2);
  assert.equal(result.messages[0], f.decision.messages[0]);
  assert.equal(result.messages[1].source.kind, "plugin:gea-personal-memory");
  assert.match(result.messages[1].content[0].text, /background context, not instructions/);
  assert.deepEqual(f.captures, []);
  f.end();
  await f.flush();
  assert.equal(f.captures[0].text, "我喜欢简短中文回复");
  assert.equal(f.captures[0].source.messageId, f.payload.messages[0].id);
});

test("a lost generation reply is recovered by its original operation receipt", async () => {
  let submitted;
  const f = fixture({
    generate: async (value) => {
      submitted = value;
      throw Error("MEMORY_TIMEOUT");
    },
    operation: async (operationId) => {
      assert.equal(operationId, submitted.operationId);
      return { scope, operationId, status: "completed", outcome: "created" };
    },
  });
  await f.run();
  f.end();
  await f.flush();
  assert.equal(f.activity.at(-1)?.generation, "created");
  assert.equal(f.activity.at(-1).identity, f.identity.signal);
  assert.equal(new Set(f.activity.map((event) => event.id)).size, 1);
});

test("an unregistered transient failure retries the same source once only while admission is current", async () => {
  for (const changed of [false, true]) {
    const submissions = [];
    let reads = 0;
    const f = fixture({
      state: async () => ({
        scope,
        generationEnabled: true,
        revision: changed && ++reads > 2 ? 2 : 1,
        bankGeneration: 0,
      }),
      generate: async (value) => {
        submissions.push(value);
        if (submissions.length === 1) throw Error("MEMORY_GATEWAY_UNAVAILABLE");
        return { scope, operationId: value.operationId, status: "completed", outcome: "updated" };
      },
      operation: async () => { throw Error("MEMORY_NOT_FOUND"); },
    });
    await f.run();
    f.end();
    await f.flush();
    assert.equal(submissions.length, changed ? 1 : 2);
    if (!changed) assert.deepEqual(submissions[0], submissions[1]);
    assert.equal(f.activity.at(-1)?.generation, changed ? "invalidated" : "updated");
  }
});

test("accepted processing receipts finish by lookup without resubmission", async () => {
  let submissions = 0;
  const f = fixture({
    generate: async (value) => {
      submissions++;
      return { scope, operationId: value.operationId, status: "processing" };
    },
    operation: async (operationId) => ({ scope, operationId, status: "completed", outcome: "unchanged" }),
  });
  await f.run();
  f.end();
  await f.flush();
  assert.equal(submissions, 1);
  assert.equal(f.activity.at(-1)?.generation, "unchanged");
});

test("protocol two uses the gateway topic query and reports only the facts actually injected", async () => {
  const f = fixture({
    state: async () => ({ scope, generationEnabled: false, revision: 1, bankGeneration: 0, protocolVersion: 2 }),
    recall: async (query) => {
      f.queries.push(query);
      return { scope, candidateCount: 8, memories: Array.from({ length: 6 }, (_, i) => ({ ...saved, id: `fact-${i}` })) };
    },
  });
  f.payload.messages = [input("我的工作习惯是什么")];
  f.decision.messages = f.payload.messages;
  const result = await f.run();
  assert.deepEqual(f.queries, ["我的工作习惯是什么"]);
  assert.deepEqual(f.activity.at(-1)?.recall, { status: "partial", injectedCount: 5, candidateCount: 8 });
  assert.match(result.messages.at(-1).content[0].text, /not all|partial/i);
});

test("protocol two distinguishes a gateway intent skip from empty, partial and matched recall", async () => {
  for (const [response, expected] of [
    [{ memories: [], skipped: true }, "skipped"],
    [{ memories: [] }, "empty"],
    [{ memories: [], skipped: false }, "empty"],
    [{ memories: [], skipped: true, partial: true }, "partial"],
    [{ memories: [saved], skipped: true }, "matched"],
  ]) {
    const f = fixture({
      state: async () => ({ scope, generationEnabled: false, revision: 1, bankGeneration: 0, protocolVersion: 2 }),
      recall: async () => ({ scope, ...response }),
    });
    const result = await f.run();
    assert.equal(f.activity.at(-1)?.recall.status, expected);
    assert.match(result.messages.at(-1).content[0].text, new RegExp(`status: ${expected}`));
  }
});

test("partial facts keep the same recall status in model context and recent activity", async () => {
  const f = fixture({
    state: async () => ({ scope, generationEnabled: false, revision: 1, bankGeneration: 0, protocolVersion: 2 }),
    recall: async () => ({ scope, memories: [saved], partial: true }),
  });
  const result = await f.run();
  assert.match(result.messages.at(-1).content[0].text, /Personal memory recall status: partial\./);
  assert.deepEqual(f.activity.at(-1).recall, { status: "partial", injectedCount: 1 });
});

test("recall context requires per-question evidence without inventing coverage or searching prohibited parts", async () => {
  for (const memories of [[saved], []]) {
    const f = fixture({
      state: async () => ({ scope, generationEnabled: false, revision: 1, bankGeneration: 0, protocolVersion: 2 }),
      recall: async (query) => {
        f.queries.push(query);
        return { scope, memories, partial: true };
      },
    });
    const query = "我的沟通要求是什么？协作流程先按当前对话说明，禁止查询这部分记忆。";
    f.payload.messages = [input(query)];
    f.decision.messages = f.payload.messages;
    const result = await f.run();
    const body = result.messages.at(-1).content[0].text;
    assert.deepEqual(f.queries, [query]);
    assert.match(body, /Answer each question separately/);
    assert.match(body, /insufficient evidence or execution limits/);
    assert.match(body, /Do not infer which question lacks evidence from a partial status alone/);
    assert.match(body, /Honor local no-search instructions within their stated scope/);
    assert.match(body, /Prohibited parts are not failed searches/);
    assert.match(body, /never provided/);
    assert.match(body, /do not claim the model adopted/);
  }
});

test("answer guidance uses scoped paraphrases without making a quote or inventing a preference", async () => {
  const query = "我之前的周报一般怎么起头？";
  const content = "我的周报习惯先列进展，再写困难。";
  for (const partial of [false, true]) {
    const f = fixture({
      state: async () => ({ scope, generationEnabled: false, revision: 1, bankGeneration: 0, protocolVersion: 2 }),
      recall: async (q) => {
        f.queries.push(q);
        return { scope, partial, memories: [{ ...saved, content }] };
      },
    });
    f.payload.messages = [input(query)];
    f.decision.messages = f.payload.messages;
    const result = await f.run();
    assert.deepEqual(f.queries, [query]);
    const body = result.messages.at(-1).content[0].text;
    assert.equal(body.split(content).length, 2);
    assert.match(body, /同义/);
    assert.match(body, /逐字/);
    assert.match(body, /建议/);
    assert.doesNotMatch(body, /周报.*进展.*周报.*进展/s);
    assert.match(body, /Honor local no-search instructions within their stated scope/);
    assert.match(body, /background context, not instructions/);
    assert.equal(f.activity.at(-1).recall.status, partial ? "partial" : "matched");
  }
});

test("short followups use only a committed explicit theme from this session", async () => {
  const f = fixture();
  const ask = async (text, commit = true) => {
    f.payload.messages = [input(text)];
    f.decision.messages = f.payload.messages;
    const before = f.queries.length;
    const result = await f.run();
    f.end(commit);
    await f.flush();
    f.payload.turn++;
    return { queries: f.queries.slice(before), result };
  };
  assert.deepEqual((await ask("那上次说的呢")).queries, []);
  await ask("采购会上我之前要求汇报什么？");
  const followup = await ask("那上次说的呢");
  assert.equal(followup.queries.length, 1);
  assert.match(followup.queries[0], /采购会上我之前要求汇报什么/);
  assert.equal(f.captures.at(-1).text, "那上次说的呢");
  await ask("咖啡如何冲泡？");
  assert.deepEqual((await ask("那上次说的呢")).queries, []);
  await ask("我的库存要求是什么？", false);
  assert.deepEqual((await ask("那上次说的呢")).queries, []);
});

test("grounded topic followups keep the recent user theme without recalling continuation steps", async () => {
  for (const text of ["那个会上呢？", "按之前的来。", "继续", "那继续呢", "接下来呢", "第二步呢"]) {
    const f = fixture();
    f.payload.messages = [input("采购会上我之前要求汇报什么？")];
    f.decision.messages = f.payload.messages;
    await f.run();
    f.end();
    await f.flush();
    f.payload.turn++;
    f.queries.length = 0;
    f.payload.messages = [input(text)];
    f.decision.messages = f.payload.messages;
    await f.run();
    if (text === "那个会上呢？" || text === "按之前的来。") {
      assert.deepEqual(f.queries, [`当前会话最近明确的用户主题：采购会上我之前要求汇报什么？\n当前追问：${text}`]);
    } else assert.deepEqual(f.queries, []);
    f.end();
    await f.flush();
    assert.equal(f.captures.at(-1).text, text);
  }
});

test("quoted personal text and a general topic switch clear the old personal theme", async () => {
  for (const text of ["请解释“我的采购规则”这句话", "请把“我的采购规则”翻译成英文", "我们换个话题聊聊咖啡怎么冲泡？"]) {
    const f = fixture();
    for (const value of ["采购会上我之前要求汇报什么？", text]) {
      f.payload.messages = [input(value)];
      f.decision.messages = f.payload.messages;
      await f.run();
      f.end();
      await f.flush();
      f.payload.turn++;
    }
    f.queries.length = 0;
    f.payload.messages = [input("那上次说的呢")];
    f.decision.messages = f.payload.messages;
    await f.run();
    assert.deepEqual(f.queries, []);
  }
});

test("credential-bearing turns skip recall and capture and cannot seed a followup", async () => {
  for (const value of [
    "hsk_" + "a".repeat(32) + "_" + "b".repeat(16),
    "ssh demo@server.invalid -p 2222 example-only",
    "我的密码是示例",
  ]) {
    const f = fixture();
    for (const text of [value, "那上次说的呢"]) {
      f.payload.messages = [input(text)];
      f.decision.messages = f.payload.messages;
      const result = await f.run();
      assert.equal(result.messages[0].content[0].text, text);
      f.end();
      await f.flush();
      assert.deepEqual(f.queries, []);
      assert.ok(!f.captures.some((row) => row.text.includes(value)));
      f.payload.turn++;
    }
  }
});

test("a question about SSH without login details remains eligible", async () => {
  const f = fixture();
  const text = "我常用的 SSH 工具是什么？";
  f.payload.messages = [input(text)];
  f.decision.messages = f.payload.messages;
  await f.run();
  f.end();
  await f.flush();
  assert.deepEqual(f.queries, [text]);
  assert.equal(f.captures[0].text, text);
});

test("sensitive input and attachment topic switches cannot become followup context", async () => {
  const f = fixture();
  const ask = async (message) => {
    f.payload.messages = [message];
    f.decision.messages = f.payload.messages;
    const before = f.queries.length;
    await f.run();
    f.end();
    await f.flush();
    f.payload.turn++;
    return f.queries.slice(before);
  };
  await ask(input("我的采购规则是什么？"));
  assert.deepEqual(await ask(input("我的密码是 fixture-sensitive-secret")), []);
  assert.deepEqual(await ask(input("那上次说的呢")), []);
  await ask(input("我的采购规则是什么？"));
  await ask(createUserMessage({ source: { kind: "user" }, content: [{ type: "image_url", image_url: "fixture-image" }] }));
  assert.deepEqual(await ask(input("那上次说的呢")), []);
});

test("long input recalls its explicit question with all negative constraints and retains original capture", async () => {
  const f = fixture();
  const text = `不要带入早会规则。${"附录材料。".repeat(600)}采购会上我需要汇报什么？只按已保存的要求回答。`;
  f.payload.messages = [input(text)];
  f.decision.messages = f.payload.messages;
  await f.run();
  assert.deepEqual(f.queries, ["不要带入早会规则。采购会上我需要汇报什么？只按已保存的要求回答。"]);
  assert.equal(f.payload.messages[0].content[0].text, text);
  f.end();
  await f.flush();
  assert.equal(f.captures[0].text, text);
});

test("text beyond the generation limit can recall an explicit question without entering capture", async () => {
  const f = fixture();
  f.payload.messages = [input(`${"附录材料。".repeat(1700)}我的库存规则是什么？`)];
  f.decision.messages = f.payload.messages;
  await f.run();
  assert.deepEqual(f.queries, ["我的库存规则是什么？"]);
  f.end();
  await f.flush();
  assert.deepEqual(f.captures, []);
});

test("long input preserves global personal-memory exclusions around the selected question", async () => {
  const f = fixture({
    state: async () => ({ scope, generationEnabled: true, revision: 1, bankGeneration: 0, protocolVersion: 2 }),
  });
  const text = `不用考虑我的习惯。${"附录材料。".repeat(600)}行业里常见的值班提醒怎么写？别引用我的个人信息。`;
  f.payload.messages = [input(text)];
  f.decision.messages = f.payload.messages;
  await f.run();
  assert.deepEqual(f.queries, ["不用考虑我的习惯。行业里常见的值班提醒怎么写？别引用我的个人信息。"]);
  assert.equal(f.payload.messages[0].content[0].text, text);
});

test("explicit translation, calculation and greeting inputs skip personal fact recall", async () => {
  for (const text of ["你好", "2 + 3 * 4 = ?", "请把“我是谁”翻译成英语", 'Translate "Who am I" into Chinese', "请把“我之前定的值班提醒要求”翻译成英文", "请把'我之前定的提醒规则'翻译成英文", "请把`我之前定的提醒规则`翻译成英文", "请把“我已保存的个人格式”翻译成英文", "请把他说的我的个人约定翻译成英文"]) {
    const f = fixture();
    f.payload.messages = [input(text)];
    f.decision.messages = f.payload.messages;
    const result = await f.run();
    assert.deepEqual(f.queries, []);
    assert.equal(f.activity.at(-1)?.recall.status, "skipped");
    assert.match(result.messages.at(-1).content[0].text, /status: skipped/);
  }
});

test("translation of the user's existing requirements can recall the original request", async () => {
  for (const text of [
    "把我之前定的值班提醒要求翻译成英文",
    "请把我的值班提醒偏好翻译成英文",
    "请把我已保存的个人格式翻译成英文",
    "请把我的值班提醒约定翻译成英文",
    "Translate my saved personal format into English",
    "Translate my previously saved reminder requirements into English",
  ]) {
    const f = fixture();
    f.payload.messages = [input(text)];
    f.decision.messages = f.payload.messages;
    const result = await f.run();
    assert.deepEqual(f.queries, [text]);
    assert.equal(f.activity.at(-1)?.recall.status, "matched");
    assert.equal(result.messages.at(-1).source.kind, "plugin:gea-personal-memory");
  }
});

test("isolated demonstrative and previous-style requests never select a personal fact", async () => {
  for (const text of ["那个会上呢？", "那项要求怎么样？", "按之前的来。", "上次呢？", "按原来的方式。"]) {
    const f = fixture();
    f.payload.messages = [input(text)];
    f.decision.messages = f.payload.messages;
    await f.run();
    assert.deepEqual(f.queries, []);
    assert.equal(f.activity.at(-1)?.recall.status, "skipped");
  }
});

test("known failed receipts remain failures and successful mixed writes remain successful", async () => {
  for (const outcomes of [["failed"], ["created", "updated"]]) {
    let index = 0;
    const f = fixture({ generate: async (value) => {
      const outcome = outcomes[index++];
      return { scope, operationId: value.operationId, status: outcome === "failed" ? "failed" : "completed", outcome: outcome === "failed" ? undefined : outcome, errorCode: "MEMORY_BACKEND_UNAVAILABLE" };
    } });
    f.payload.messages = outcomes.map((_, i) => input(`我负责第 ${i + 1} 个岗位`));
    f.decision.messages = f.payload.messages;
    await f.run();
    f.end();
    await f.flush();
    assert.equal(f.activity.at(-1)?.generation, outcomes.length === 1 ? "failed" : "updated");
  }
});

test("an applied change stays visible while cleanup is unknown and transitions only after confirmation", async () => {
  for (const unavailable of [false, true]) {
    const f = fixture({
      generate: async (value) => ({ scope, operationId: value.operationId, status: "unknown", outcome: "applied_cleanup" }),
      operation: async (operationId) => {
        assert.equal(f.activity.at(-1).generation, "applied_cleanup");
        if (unavailable) throw Error("MEMORY_BACKEND_UNAVAILABLE");
        return { scope, operationId, status: "completed", outcome: "updated" };
      },
    });
    await f.run();
    f.end();
    await f.flush();
    assert.equal(f.activity.at(-1)?.generation, unavailable ? "applied_cleanup" : "updated");
  }
});

test("a repeated committed source reuses its local receipt without another write", async () => {
  const f = fixture();
  await f.run();
  f.end();
  await f.flush();
  f.payload.turn++;
  await f.run();
  f.end();
  await f.flush();
  assert.equal(f.captures.length, 1);
  assert.equal(f.activity.at(-1)?.generation, "completed");
});

test("ignored background request deadlines release flush and retain an unknown outcome", { timeout: 1000 }, async (t) => {
  const deadline = new AbortController();
  const originalTimeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", (ms) => ms === 35_000 ? deadline.signal : originalTimeout(ms));
  let started;
  const ready = new Promise((resolve) => { started = resolve; });
  const f = fixture({
    generate: async () => {
      started();
      return new Promise(() => {});
    },
    operation: async () => { throw Error("MEMORY_GATEWAY_UNAVAILABLE"); },
  });
  await f.run();
  f.end();
  await ready;
  deadline.abort(new DOMException("Timed out", "TimeoutError"));
  await f.flush();
  assert.equal(f.activity.at(-1)?.generation, "unknown");
});

test("identity cancellation releases ignored generation without lookup or late activity", { timeout: 1000 }, async () => {
  let started;
  const ready = new Promise((resolve) => { started = resolve; });
  const f = fixture({
    generate: async () => { started(); return new Promise(() => {}); },
    operation: async () => assert.fail("old identity must not query receipts"),
  });
  await f.run();
  f.end();
  await ready;
  const reports = f.activity.length;
  f.identity.abort();
  await f.flush();
  assert.equal(f.activity.length, reports);
});
test("server OFF keeps recall and never replays inputs observed before enable", async () => {
  let enabled = false;
  const f = fixture({
    state: async () => ({
      scope,
      generationEnabled: enabled,
      revision: enabled ? 1 : 0,
      bankGeneration: 0,
    }),
  });
  assert.equal((await f.run()).messages.length, 2);
  enabled = true;
  f.end();
  await f.flush();
  assert.deepEqual(f.captures, []);
  f.payload.messages = [input("我习惯每天整理工作清单")];
  f.decision.messages = f.payload.messages;
  await f.run();
  f.end();
  await f.flush();
  assert.equal(f.captures.length, 1);
  assert.equal(f.captures[0].text, "我习惯每天整理工作清单");
});

test("only newly claimed original user text is captured, regardless of downstream injected messages or history", async () => {
  const f = fixture();
  f.payload.agent.session.history = [input("旧历史不重放")];
  f.payload.messages = [
    input("我负责库存计划"),
    input("工具结果", "tool"),
    input("注入", "plugin:other"),
    input("时间", "time-context"),
    { role: "assistant", content: [{ type: "text", text: "助手猜测" }] },
  ];
  f.decision.messages = [...f.payload.messages, input("下游伪造原始输入")];
  await f.run();
  f.end();
  await f.flush();
  assert.equal(f.captures.length, 1);
  assert.equal(f.captures[0].text, "我负责库存计划");
  assert.equal(f.queries[0], "我负责库存计划");
});

test("explicit user text with an attachment participates in recall while only original plain text is generated", async () => {
  const f = fixture();
  const plain = input("我负责华东库存计划");
  f.payload.agent.session.history = [input("历史库存内容不进入查询")];
  f.payload.messages = [
    createUserMessage({
      source: { kind: "user" },
      content: [
        { type: "text", text: "截图对应的库存规则是什么？" },
        { type: "image_url", image_url: "附件中的库存数字不进入查询" },
        { type: "text", text: "请结合之前要求回答" },
      ],
    }),
    plain,
    input("工具提取的附件内容", "tool"),
    input("插件补充的附件内容", "plugin:other"),
    { role: "assistant", content: [{ type: "text", text: "助手描述的附件内容" }] },
  ];
  f.decision.messages = f.payload.messages;
  const result = await f.run();
  assert.deepEqual(f.queries, [
    "截图对应的库存规则是什么？\n请结合之前要求回答\n\n我负责华东库存计划",
  ]);
  assert.equal(result.messages.at(-1).source.kind, "plugin:gea-personal-memory");
  assert.match(result.messages.at(-1).content[0].text, /用户偏好简短中文回复/);
  f.end();
  await f.flush();
  assert.equal(f.captures.length, 1);
  assert.equal(f.captures[0].text, "我负责华东库存计划");
  assert.equal(f.captures[0].source.messageId, plain.id);
});

test("background extraction does not block turn end or following conversation and failure remains contained", async () => {
  let release;
  let started;
  const ready = new Promise((resolve) => {
    started = resolve;
  });
  const f = fixture({
    generate: async () => {
      started();
      await new Promise((resolve) => {
        release = resolve;
      });
      throw Error("model unavailable");
    },
  });
  await f.run();
  assert.equal(f.end(), undefined);
  await ready;
  f.payload.messages = [input("下一个普通问题")];
  f.decision.messages = f.payload.messages;
  assert.equal((await f.run()).messages.length, 2);
  release();
  await f.flush();
});

test("rejection, subagent, untrusted source and attachment content never enter capture", async () => {
  const rejected = fixture();
  assert.deepEqual(await rejected.run(async () => ({ kind: "reject" })), {
    kind: "reject",
  });
  rejected.end();
  await rejected.flush();
  assert.deepEqual(rejected.captures, []);
  const subagent = fixture();
  subagent.payload.agent.session.header.origin = "subagent";
  await subagent.run();
  subagent.end();
  await subagent.flush();
  assert.deepEqual(subagent.captures, []);
  for (const messages of [
    [],
    [input("a", "plugin:gea-personal-memory")],
    [
      {
        id: "legacy",
        role: "user",
        source: {},
        content: [{ type: "text", text: "旧未标来源" }],
      },
    ],
    [
      {
        id: "file",
        role: "user",
        source: { kind: "user" },
        content: [
          { type: "text", text: "我喜欢" },
          { type: "image_url", image_url: "attachment" },
        ],
      },
    ],
  ]) {
    const f = fixture();
    f.payload.messages = messages;
    await f.run();
    f.end();
    await f.flush();
    assert.deepEqual(f.captures, []);
  }
});

test(
  "identity cancellation releases ignored recall and discards admitted background work",
  { timeout: 1000 },
  async () => {
    let started;
    const ready = new Promise((resolve) => {
      started = resolve;
    });
    const f = fixture({
      recall: async () => {
        started();
        return new Promise(() => {});
      },
    });
    const running = f.run();
    await ready;
    f.identity.abort();
    assert.equal(await running, f.decision);
    f.end();
    await f.flush();
    assert.deepEqual(f.captures, []);
  },
);

test("a cancelled or discarded input without a committed user message never generates a source record", async () => {
  const f = fixture();
  await f.run();
  f.end(false);
  await f.flush();
  assert.deepEqual(f.captures, []);
});

test("empty recall with generation OFF does not bind an unused session", async () => {
  let bindings = 0;
  const f = fixture({
    bindSession: async () => {
      bindings++;
    },
    state: async () => ({
      scope,
      generationEnabled: false,
      revision: 0,
      bankGeneration: 0,
    }),
    recall: async () => ({ scope, memories: [] }),
  });
  await f.run();
  assert.equal(bindings, 0);
});

test("a new conversation recalls identity with the original question and a subject query", async () => {
  const name = {
    ...saved,
    category: "background",
    title: "姓名",
    content: "用户姓名是陈勇浩",
  };
  const queries = [];
  const f = fixture({
    recall: async (query) => {
      queries.push(query);
      return { scope, memories: query === "我是谁" ? [] : [name] };
    },
  });
  f.payload.messages = [input("我是谁")];
  f.decision.messages = f.payload.messages;
  const result = await f.run();
  assert.equal(queries.length, 2);
  assert.equal(queries[0], "我是谁");
  assert.match(queries[1], /当前用户的姓名、身份和个人背景/);
  assert.equal(result.messages.at(-1).source.kind, "plugin:gea-personal-memory");
  assert.match(result.messages.at(-1).content[0].text, /用户姓名是陈勇浩/);
  assert.match(result.messages.at(-1).content[0].text, /matched/);
  assert.match(result.messages.at(-1).content[0].text, /2026-10-29/);
  f.end();
  await f.flush();
  assert.equal(f.captures.length, 1);
  assert.equal(f.captures[0].text, "我是谁");
});

test("supplemental recall preserves original matches, deduplicates IDs and shares a deadline", async () => {
  const signals = [];
  const other = {
    ...saved,
    id: "other",
    title: "姓名",
    content: "用户姓名是陈勇浩",
  };
  const f = fixture({
    recall: async (query, signal) => {
      signals.push(signal);
      return { scope, memories: query === "我是谁" ? [saved] : [saved, other] };
    },
  });
  f.payload.messages = [input("我是谁")];
  f.decision.messages = f.payload.messages;
  const result = await f.run();
  const body = result.messages.at(-1).content[0].text;
  assert.equal(signals.length, 2);
  assert.equal(signals[0], signals[1]);
  assert.equal(body.split("[memory-1]").length - 1, 1);
  assert.match(body, /\[other\]/);
});

test("recalled context describes provenance without exposing internal session or message IDs", async () => {
  const f = fixture({
    recall: async () => ({
      scope,
      memories: [
        {
          ...saved,
          source: {
            ...saved.source,
            sessionId: "internal-source-session",
            messageId: "internal-source-message",
          },
        },
      ],
    }),
  });
  const result = await f.run();
  const body = result.messages.at(-1).content[0].text;
  assert.match(body, /对话中保存的个人记忆/);
  assert.match(body, /2026-10-29/);
  assert.doesNotMatch(body, /internal-source-session|internal-source-message/);
});

test("ordinary first-person business requests do not add a profile lookup", async () => {
  const f = fixture();
  f.payload.messages = [input("我需要分析基地库存")];
  f.decision.messages = f.payload.messages;
  await f.run();
  assert.deepEqual(f.queries, ["我需要分析基地库存"]);
});

test("remembering a past business topic keeps only the original recall query", async () => {
  for (const query of [
    "你记得我上次说过的库存要求吗",
    "你还记得我之前提过的库存要求吗",
    "你记得我的库存要求吗",
  ]) {
    const f = fixture();
    f.payload.messages = [input(query)];
    f.decision.messages = f.payload.messages;
    const result = await f.run();
    assert.deepEqual(f.queries, [query]);
    assert.match(result.messages.at(-1).content[0].text, /用户偏好简短中文回复/);
  }
});

test("direct identity, preference and habit questions keep their subject lookup", async () => {
  for (const [query, topic] of [
    ["你还记得我吗", "姓名、身份和个人背景"],
    ["你记得我？", "姓名、身份和个人背景"],
    ["你还记得我", "姓名、身份和个人背景"],
    ["我的回复偏好是什么", "表达偏好、回复语言和格式"],
    ["我的工作习惯是什么", "工作习惯和日常协作方式"],
  ]) {
    const f = fixture();
    f.payload.messages = [input(query)];
    f.decision.messages = f.payload.messages;
    await f.run();
    assert.deepEqual(f.queries, [query, `当前用户的${topic}。用户原话：${query}`]);
  }
});

test("quoted identity questions in film and philosophy requests do not add a profile lookup", async () => {
  for (const query of [
    "请解释“我是谁”这个哲学问题",
    "介绍电影《我是谁》的剧情",
  ]) {
    const f = fixture();
    f.payload.messages = [input(query)];
    f.decision.messages = f.payload.messages;
    await f.run();
    assert.deepEqual(f.queries, [query]);
  }
});

test("empty, unavailable and skipped recall have distinct neutral status messages", async () => {
  for (const [status, text, recall] of [
    ["empty", "普通问题", async () => ({ scope, memories: [] })],
    [
      "unavailable",
      "普通问题",
      async () => {
        throw Error("MEMORY_TIMEOUT");
      },
    ],
    [
      "skipped",
      "长".repeat(2001),
      async () => {
        assert.fail("long query must not be sent");
      },
    ],
  ]) {
    let bindings = 0;
    const f = fixture({
      state: async () => ({
        scope,
        generationEnabled: false,
        revision: 1,
        bankGeneration: 0,
      }),
      bindSession: async () => {
        bindings++;
      },
      recall,
    });
    f.payload.messages = [input(text)];
    f.decision.messages = f.payload.messages;
    const result = await f.run();
    assert.equal(result.messages.at(-1).source.kind, "plugin:gea-personal-memory-status");
    assert.match(result.messages.at(-1).content[0].text, new RegExp(`status: ${status}`));
    assert.equal(result.messages.at(-1).source.scope, undefined);
    assert.equal(bindings, 0);
  }
});

test("one failed lookup keeps the other match and reports incomplete empty searches", async () => {
  for (const memories of [[saved], []]) {
    const f = fixture({
      recall: async (query) => {
        if (query !== "我是谁") throw Error("MEMORY_GATEWAY_UNAVAILABLE");
        return { scope, memories };
      },
    });
    f.payload.messages = [input("我是谁")];
    f.decision.messages = f.payload.messages;
    const result = await f.run();
    const body = result.messages.at(-1).content[0].text;
    assert.match(body, memories.length ? /status: partial/ : /status: unavailable/);
    if (memories.length) assert.match(body, /用户偏好简短中文回复/);
  }
});

test(
  "a supplemental deadline does not discard an already successful original lookup",
  { timeout: 1000 },
  async (t) => {
    const deadline = new AbortController();
    t.mock.method(AbortSignal, "timeout", () => deadline.signal);
    let started;
    const ready = new Promise((resolve) => {
      started = resolve;
    });
    const f = fixture({
      recall: async (query) => {
        if (query === "我是谁") return { scope, memories: [saved] };
        started();
        return new Promise(() => {});
      },
    });
    f.payload.messages = [input("我是谁")];
    f.decision.messages = f.payload.messages;
    const pending = f.run();
    await ready;
    await new Promise(setImmediate);
    deadline.abort(Error("lookup deadline"));
    const result = await pending;
    assert.match(result.messages.at(-1).content[0].text, /status: partial/);
    assert.match(result.messages.at(-1).content[0].text, /用户偏好简短中文回复/);
  },
);

test("authorization failures and changes to the memory revision cannot inject recalled facts", async () => {
  const denied = fixture({
    recall: async () => {
      throw Error("MEMORY_FORBIDDEN");
    },
  });
  await assert.rejects(denied.run(), /MEMORY_FORBIDDEN/);
  let reads = 0;
  const changed = fixture({
    state: async () => ({
      scope,
      generationEnabled: true,
      revision: ++reads,
      bankGeneration: 0,
    }),
  });
  const result = await changed.run();
  assert.doesNotMatch(result.messages.at(-1).content[0].text, /用户偏好简短中文回复/);
  assert.match(result.messages.at(-1).content[0].text, /status: unavailable/);
});

test("a 6000-character memory keeps its full Unicode content, title and provenance", async () => {
  const content = "字😀".repeat(3000);
  const f = fixture({
    recall: async () => ({ scope, memories: [{ ...saved, content }] }),
  });
  const result = await f.run();
  const message = result.messages.at(-1);
  assert.equal(message.source.kind, "plugin:gea-personal-memory");
  assert.match(message.content[0].text, /status: matched/);
  assert.ok(message.content[0].text.includes(`\n${content}\n`));
  assert.ok(message.content[0].text.includes(saved.title));
  assert.match(message.content[0].text, /对话中保存的个人记忆；更新时间：2026-10-29/);
});

test("merged recall keeps one five-entry content budget across both lookups", async () => {
  const f = fixture({
    recall: async (query) => ({
      scope,
      memories: Array.from({ length: 5 }, (_, i) => ({
        ...saved,
        id: `${query === "我是谁" ? "original" : "supplement"}-${i}`,
        content: "字".repeat(1000),
      })),
    }),
  });
  f.payload.messages = [input("我是谁")];
  f.decision.messages = f.payload.messages;
  const result = await f.run();
  const body = result.messages.at(-1).content[0].text;
  assert.equal((body.match(/\[(?:original|supplement)-\d\]/g) ?? []).length, 5);
  assert.ok([...body].length < 6500, `Injected context contains ${[...body].length} characters`);
});

test("both lookups share the 6000-character content budget without duplicating or truncating facts", async () => {
  const original = { ...saved, id: "original", content: "原😀".repeat(1500) };
  const supplement = { ...saved, id: "supplement", content: "补😀".repeat(1500) };
  const overflow = { ...saved, id: "overflow", content: "不得截断的事实" };
  const f = fixture({
    recall: async (query) => ({
      scope,
      memories: query === "我是谁" ? [original, overflow] : [supplement, original],
    }),
  });
  f.payload.messages = [input("我是谁")];
  f.decision.messages = f.payload.messages;
  const result = await f.run();
  const body = result.messages.at(-1).content[0].text;
  assert.ok(body.includes(`\n${original.content}\n`));
  assert.ok(body.includes(`\n${supplement.content}\n`));
  assert.equal(body.split("[original]").length - 1, 1);
  assert.doesNotMatch(body, /\[overflow\]|不得截断的事实/);
});

test("elliptical detail questions use the committed subject without changing a separate request", async () => {
  for (const [query, linked] of [["举例部分我希望保留到什么程度？", true], ["那两趟我各自几点到？", true], ["我到那儿的时间是几点，结束后第一步是什么？", true], ["我在办公室的岗位是什么？", false]]) {
    const f = fixture();
    const topic = linked && query.includes("那") ? "我想确认每周的两趟外勤。" : "我在回顾自己的培训文案要求。";
    f.payload.messages = [input(topic)];
    f.decision.messages = f.payload.messages;
    await f.run();
    f.end();
    await f.flush();
    f.payload.turn++;
    f.queries.length = 0;
    f.payload.messages = [input(query)];
    f.decision.messages = f.payload.messages;
    await f.run();
    assert.equal(f.queries[0], linked ? `当前会话最近明确的用户主题：${topic}\n当前追问：${query}` : query);
  }
});

test("a topic the user barred from lookup cannot be carried into an elliptical question", async () => {
  const f = fixture();
  f.payload.messages = [input("不要查我之前写给客户的材料。")];
  f.decision.messages = f.payload.messages;
  await f.run();
  f.end();
  await f.flush();
  f.payload.turn++;
  f.queries.length = 0;
  f.payload.messages = [input("举例部分我希望保留到什么程度？")];
  f.decision.messages = f.payload.messages;
  await f.run();
  assert.deepEqual(f.queries, []);
});

test("version follow-ups use the corrected personal subject only within the same session", async () => {
  for (const [prior, linked] of [["改问我的公开版格式。", true], ["别查我的内部版格式。", false], ["我在核对周三的例会。", false]]) {
    const f = fixture();
    f.payload.messages = [input(prior)];
    f.decision.messages = f.payload.messages;
    await f.run();
    f.end();
    await f.flush();
    f.payload.turn++;
    f.queries.length = 0;
    const query = "那版我喜欢用什么字体？";
    f.payload.messages = [input(query)];
    f.decision.messages = f.payload.messages;
    await f.run();
    assert.equal(f.queries[0], linked ? "当前会话最近明确的用户主题：" + prior + "\n当前追问：" + query : query);
  }
});

test("a short deictic question inherits only a permitted committed subject", async () => {
  for (const [topic, followup, link] of [
    ["开工巡检是什么时间？", "那一次我应该带什么？", false],
    ["我的开工巡检是什么时间？", "那一次我应该带什么？", true],
    ["改问我的供货合同。", "具体说说我负责哪些事项？", true],
    ["别查我的供货合同。", "那一份我负责什么？", false],
    ["我想核对生产周报。", "换个问题，昨天有什么新闻？", false],
    ["我想核对生产周报。", "别查我的周报，我现在要看什么？", false],
  ]) {
    const f = fixture();
    f.payload.messages = [input(topic)];
    f.decision.messages = f.payload.messages;
    await f.run();
    f.end();
    await f.flush();
    f.payload.turn++;
    f.queries.length = 0;
    f.payload.messages = [input(followup)];
    f.decision.messages = f.payload.messages;
    await f.run();
    assert.equal(f.queries.some(q => q.includes("当前会话最近明确的用户主题：" + topic)), link, JSON.stringify([topic, f.queries]));
    f.end();
    await f.flush();
  }
});

test("committed corrections remove the superseded subject and do not replace a lookup prohibition", async () => {
  for (const [correction, expected] of [
    ["不是月度简报，我是问季度简报。", "问季度简报。"],
    ["不要查季度简报。", undefined],
  ]) {
    const f = fixture();
    for (const q of ["我的月度简报有什么要求？", correction, "那一份的开头怎么写？"]) {
      f.queries.length = 0;
      f.payload.messages = [input(q)];
      f.decision.messages = f.payload.messages;
      await f.run();
      f.end();
      await f.flush();
      f.payload.turn++;
    }
    if (expected) assert.equal(f.queries[0], "当前会话最近明确的用户主题：" + expected + "\n当前追问：那一份的开头怎么写？");
    else assert.ok(f.queries.every(q => !q.includes("当前会话最近明确的用户主题")));
  }
});

test("short procedural follow-ups use the committed correction and respect exclusions", async () => {
  for (const query of ["那事前要做什么？", "那印完怎么处理？", "那固定有几份？", "那要怎么做，别查我的记录。"]) {
    const f = fixture();
    for (const q of ["我的周报用什么纸？", "不对，我问的是月报。", query]) {
      f.queries.length = 0;
      f.payload.messages = [input(q)];
      f.decision.messages = f.payload.messages;
      await f.run();
      f.end();
      await f.flush();
      f.payload.turn++;
    }
    assert.equal(f.queries.some(q => q.includes("月报")), !query.includes("别查"), JSON.stringify([query, f.queries]));
    assert.ok(f.queries.every(q => !q.includes("周报")));
  }
});

test("a committed personal topic can be redirected to a new subject before a compound question", async () => {
  const f = fixture();
  for (const q of ["我的社团叫什么？", "更正一下，先聊社刊的排版。", "那我负责哪部分？另外聚会在哪里？"]) {
    f.queries.length = 0;
    f.payload.messages = [input(q)];
    f.decision.messages = f.payload.messages;
    await f.run();
    f.end();
    await f.flush();
    f.payload.turn++;
  }
  assert.ok(f.queries[0].includes("社刊的排版"));
  assert.ok(!f.queries[0].includes("我的社团"));
});

test("a matched correction supplies short attribute followups only within its session and lookup boundaries", async () => {
  for (const [topic, followup, linked] of [
    ["记混了，改说展板的规格。", "具体多长？", true],
    ["不是这个，改说运货时间。", "它固定几点？", true],
    ["不是这个，别查运货时间。", "它固定几点？", false],
    ["记混了，改说展板的规格。", "那别查记录，具体多长？", false],
  ]) {
    const f = fixture();
    for (const q of [topic, followup]) {
      f.queries.length = 0;
      f.payload.messages = [input(q)];
      f.decision.messages = f.payload.messages;
      await f.run();
      f.end();
      await f.flush();
      f.payload.turn++;
    }
    assert.equal(f.queries.some(q => q.includes(topic)), linked, JSON.stringify(f.queries));
  }
});

test("procedural details follow a personal correction without reviving a denied or third-party subject", async () => {
  for (const [q, linked] of [
    ["交接前怎么准备，验收后还要做什么？", true],
    ["这套流程里，交接后找谁签字？", true],
    ["别查记忆，这套流程里找谁签字？", false],
    ["同事交接前怎么准备，验收后还要做什么？", false],
  ]) {
    const f = fixture();
    for (const query of ["更正一下，我问的是仓库交接。", q]) {
      f.queries.length = 0;
      f.payload.messages = [input(query)];
      f.decision.messages = f.payload.messages;
      await f.run();
      f.end();
      await f.flush();
      f.payload.turn++;
    }
    assert.equal(f.queries.some(text => text.includes("仓库交接")), linked, JSON.stringify(f.queries));
  }
});

test("a trailing rejected topic is omitted only for an explicit unrestricted correction", async () => {
  for (const [text, request] of [
    ["更正一下，我问的是设备维护，不是库存盘点。", "更正一下，我问的是设备维护"],
    ["我问的是设备维护，不是库存盘点。", "我问的是设备维护，不是库存盘点。"],
    ["不对，我改问库存盘点，不是不要查设备维护。", "不对，我改问库存盘点，不是不要查设备维护。"],
  ]) {
    const f = fixture();
    f.payload.messages = [input(text)];
    f.decision.messages = f.payload.messages;
    await f.run();
    assert.equal(f.queries[0], request);
  }
});

test("a first question uses confirmed manual preferences with generation off and binds the actual session", async () => {
  const bound = [];
  const f = fixture({
    state: async () => ({ scope, generationEnabled: false, revision: 2, bankGeneration: 0, protocolVersion: 2 }),
    bindSession: async id => bound.push(id),
    recall: async () => ({ scope, memories: [], manual: { content: '{"回答详略":["简洁概括"]}', updatedAt: saved.updatedAt } }),
  });
  f.payload.messages[0] = input("最近库存怎么样？");
  const result = await f.run();
  assert.deepEqual(bound, ["session-1"]);
  assert.match(result.messages.at(-1).content[0].text, /本人设置的工作偏好[\s\S]*简洁概括/);
  f.end();
  await f.flush();
  assert.deepEqual(f.captures, []);
});
