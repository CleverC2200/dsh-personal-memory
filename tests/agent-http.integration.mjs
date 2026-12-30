import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { Context } from "@deepseek-ai/cordis";
import LlmRuntime, { createUserMessage, LlmAdapter } from "@deepseek-ai/dsh-llm";
import AgentRegistry from "@deepseek-ai/dsh-agent";
import {
  createGeaMemoryService,
  PersonalMemoryGateway,
} from "../../dsh-gea-plugin/src/host/memory-service.ts";
import { MemorySessionLedger } from "../../dsh-gea-plugin/src/host/memory-session-ledger.ts";
import { mountMemorySessionGuard } from "../../dsh-gea-plugin/src/host/memory-session-guard.ts";
import * as MemoryPlugin from "../index.mjs";

const core = process.env.DSH_CORE_PATH ?? resolve("../../official-latest-standard");
const load = (path) => import(pathToFileURL(join(core, path, "lib/index.js")).href);
const [
  { default: SessionStore, SessionId },
  { default: SessionProjection },
  { default: SystemPrompt },
  { default: Tools },
  { default: AgentLoop },
  { default: Typert },
  { default: SessionController },
] = await Promise.all([
  load("packages/core/session"),
  load("packages/session/session-projection"),
  load("packages/core/system-prompt"),
  load("packages/core/tools"),
  load("packages/core/agent-loop"),
  load("packages/typert/registry"),
  load("packages/api/session-controller"),
]);
class ChatAdapter extends LlmAdapter {
  requests = [];
  async resolveModel(provider, model) {
    return { provider, id: model, name: model };
  }
  async *stream(options) {
    this.requests.push(options);
    yield { type: "block-start", index: 0, blockType: "text" };
    yield { type: "text-delta", index: 0, text: "收到" };
    yield {
      type: "block-end",
      index: 0,
      block: { type: "text", text: "收到" },
    };
    yield { type: "finish", reason: { kind: "stop" } };
  }
}

test(
  "real Core rounds report protocol 2 recall and generation matching saved and injected memories",
  { timeout: 15000 },
  async (t) => {
    const temp = await mkdtemp(join(tmpdir(), "memory-agent-http-"));
    const python = spawn(
      "python3",
      [
        resolve("../dsh-gea-plugin/gateway/tests/generation_fixture.py"),
        join(temp, "metadata.sqlite"),
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    t.after(async () => {
      python.kill();
      await once(python, "exit");
      await rm(temp, { recursive: true, force: true });
    });
    const line = await new Promise((resolve, reject) => {
      createInterface({ input: python.stdout }).once("line", resolve);
      python.once("exit", () => reject(Error("fixture exited")));
    });
    const epoch = new AbortController();
    const recallRequests = [];
    const gateway = new PersonalMemoryGateway("http://127.0.0.1:" + JSON.parse(line).port, {
      allowPrivateHttp: true,
      timeoutMs: 3000,
      identity: () => ({
        token: "a",
        scope: { environment: "production", tenantId: "10", userId: "alice" },
        signal: epoch.signal,
      }),
      expire() {},
      fetch: async (url, init) => {
        const response = await fetch(url, init);
        if (new URL(url).pathname === "/v1/memory/recall") {
          recallRequests.push({
            query: JSON.parse(init.body).query,
            result: (await response.clone().json()).result,
          });
        }
        return response;
      },
    });
    const ctx = new Context();
    t.after(() => ctx.fiber.dispose());
    await ctx.plugin(Typert);
    await ctx.plugin(LlmRuntime);
    await ctx.plugin(SessionStore);
    await ctx.plugin(SessionProjection);
    await ctx.plugin(SystemPrompt);
    await ctx.plugin(Tools);
    await ctx.plugin(AgentRegistry);
    await ctx.plugin(AgentLoop, { agents: [] });
    const adapter = new ChatAdapter();
    ctx.llm.registerAdapter(["fixture"], adapter);
    ctx.provide("fileUploads", { registerAgentResolver: () => () => {} });
    const sessions = new SessionController(ctx, { nativeOpen: false });
    const scope = {
      environment: "production",
      tenantId: "10",
      userId: "alice",
    };
    const business = {
      memory: gateway,
      memoryScope: () => scope,
      identitySignal: () => epoch.signal,
      status: () => ({ authenticated: true }),
      watchIdentity: () => () => {},
    };
    const ledger = new MemorySessionLedger(temp);
    const service = createGeaMemoryService(business, { ledger, sessions });
    ctx.provide("geaMemory", service);
    mountMemorySessionGuard(ctx, business, service);
    const patch = await readFile(new URL("../cordis.patch.yml", import.meta.url), "utf8");
    assert.doesNotMatch(patch, /enabled:\s*false/);
    await ctx.plugin(MemoryPlugin);
    const agent = await ctx.agentLoop.create(SessionId("real-memory-session"), {
      provider: "fixture",
      model: "fixture",
    });
    const send = async (text) => {
      agent.followup(
        createUserMessage({
          source: { kind: "user" },
          content: [{ type: "text", text }],
        }),
      );
      await agent.whenIdle();
      await ctx.parallel("session/flush", agent.session);
    };
    const activity = async (expected) => {
      const result = await service.list({}, epoch.signal);
      assert.equal(result.state.protocolVersion, 2);
      assert.equal(result.activity.length, expected.length);
      assert.deepEqual(result.activity.map(({ at, ...entry }) => {
        assert.equal(new Date(at).toISOString(), at);
        return entry;
      }), expected);
      return result;
    };
    const emptyDisabled = {
      recall: { status: "empty", injectedCount: 0 },
      generation: "disabled",
    };
    const emptyCreated = {
      recall: { status: "empty", injectedCount: 0 },
      generation: "created",
    };
    const matchedUnchanged = {
      recall: { status: "matched", injectedCount: 1, candidateCount: 1 },
      generation: "unchanged",
    };
    const matchedDisabled = {
      recall: { status: "matched", injectedCount: 1, candidateCount: 1 },
      generation: "disabled",
    };
    await send("我喜欢简短中文回复");
    assert.equal((await activity([emptyDisabled])).items.length, 0);
    assert.equal(await ledger.scope(agent.id, epoch.signal), undefined);
    await gateway.settings(
      {
        generationEnabled: true,
        expectedRevision: 0,
        operationId: "enable-from-bundle",
      },
      epoch.signal,
    );
    await send("我喜欢简短中文回复");
    const list = await activity([emptyCreated, emptyDisabled]);
    assert.equal(list.items.length, 1);
    assert.deepEqual(await new MemorySessionLedger(temp).scope(agent.id, epoch.signal), scope);
    assert.deepEqual(await service.source(list.items[0].id, epoch.signal), {
      scope,
      sessionId: agent.id,
    });
    const source = agent.session
      .snapshotEvents()
      .find(
        (event) =>
          event.type === "user/message" && event.data.id === list.items[0].source.messageId,
      );
    assert.ok(source);
    assert.equal(list.items[0].source.time, new Date(source.time).toISOString());
    await send("我喜欢简短中文回复");
    const unchanged = await activity([matchedUnchanged, emptyCreated, emptyDisabled]);
    assert.equal(unchanged.items.length, 1);
    assert.equal(unchanged.items[0].id, list.items[0].id);
    assert.equal(unchanged.items[0].version, list.items[0].version);
    await gateway.settings(
      {
        generationEnabled: false,
        expectedRevision: unchanged.state.revision,
        operationId: "disable-from-bundle",
      },
      epoch.signal,
    );
    await send("请根据我的表达偏好回答");
    assert.equal((await activity([
      matchedDisabled, matchedUnchanged, emptyCreated, emptyDisabled,
    ])).items.length, 1);
    assert.ok(
      agent.session
        .snapshotEvents()
        .some(
          (event) =>
            event.type === "user/message" &&
            event.data.source.kind === "plugin:gea-personal-memory",
        ),
    );
    const beforeGeneralTask = recallRequests.length;
    await send("解释库存周转率是什么意思？");
    await activity([
      { recall: { status: "skipped", injectedCount: 0 }, generation: "disabled" },
      matchedDisabled, matchedUnchanged, emptyCreated, emptyDisabled,
    ]);
    assert.equal(recallRequests.length, beforeGeneralTask + 1);
    assert.equal(recallRequests.at(-1).query, "解释库存周转率是什么意思？");
    assert.equal(recallRequests.at(-1).result.skipped, true);
    assert.deepEqual(recallRequests.at(-1).result.memories, []);
    const generalTaskMessages = adapter.requests.at(-1).messages;
    assert.equal(generalTaskMessages.at(-1).source.kind, "plugin:gea-personal-memory-status");
    assert.match(generalTaskMessages.at(-1).content[0].text, /recall status: skipped/);
    await send("你好");
    await activity([
      { recall: { status: "skipped", injectedCount: 0 }, generation: "disabled" },
      { recall: { status: "skipped", injectedCount: 0 }, generation: "disabled" },
      matchedDisabled, matchedUnchanged, emptyCreated, emptyDisabled,
    ]);
    assert.equal(recallRequests.length, beforeGeneralTask + 1);
    assert.deepEqual(adapter.requests.map((request) => {
      const current = request.messages.findLastIndex((message) => message.source.kind === "user");
      return request.messages.slice(current + 1)
        .filter((message) => message.source.kind === "plugin:gea-personal-memory").length;
    }), [0, 0, 1, 1, 0, 0]);
    const finalMessages = adapter.requests.at(-1).messages;
    assert.equal(finalMessages.at(-1).source.kind, "plugin:gea-personal-memory-status");
    assert.match(finalMessages.at(-1).content[0].text, /recall status: skipped/);
    assert.equal(adapter.requests.length, 6);
    const initial = await gateway.profile(epoch.signal);
    const operation = await gateway.saveProfile({
      mode: "saved",
      binding: initial.binding,
      expectedVersion: initial.version,
      expectedRevision: initial.state.revision,
      bankGeneration: initial.state.bankGeneration,
      operationId: "manual-guide-once",
      values: {
        category: ["水饺"],
        province: ["浙江省区"],
        style: ["简洁概括"],
        workNotes: ["负责上海的汤圆"],
        styleNotes: ["只查南京分仓"],
      },
    }, epoch.signal);
    assert.equal(operation.status, "completed");
    assert.equal(operation.state.generationEnabled, false);
    await send("本周的订单满足率怎么样？");
    const manual = adapter.requests.at(-1).messages.at(-1);
    assert.equal(manual.source.kind, "plugin:gea-personal-memory");
    assert.match(manual.content[0].text, /简洁概括/);
    assert.doesNotMatch(manual.content[0].text, /水饺|浙江省区|上海|南京分仓|默认偏好/);
    await send("我设置的业务范围是什么？");
    const profileAnswer = adapter.requests.at(-1).messages.at(-1);
    assert.match(profileAnswer.content[0].text, /浙江省区/);
    assert.match(profileAnswer.content[0].text, /水饺/);
    assert.doesNotMatch(profileAnswer.content[0].text, /南京分仓/);
    await send("不要使用个人记忆，最近库存怎么样？");
    assert.doesNotMatch(adapter.requests.at(-1).messages.at(-1).content[0].text, /水饺/);
  },
);
