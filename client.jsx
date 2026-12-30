import React, { useEffect, useState, useSyncExternalStore } from "react";
import {
  Button,
  Input,
  Switch,
  Modal,
} from "@deepseek-ai/dsh-client-ui-primitives";
import { createMemorySettings } from "./settings.mjs";
import { ProfileEntry } from "./guide.jsx";
import { createPersonalProfile } from "./profile.mjs";
import styles from "./memory.css";
export { pluginPackageVersion } from "./package-version.mjs";

export const inject = ["slots", "geaIdentity", "uiWorkspace"];
export const sectionId = "gea-personal-memory";
const categories = [
  ["", "全部"],
  ["background", "工作背景"],
  ["preference", "表达偏好"],
  ["habit", "工作习惯"],
];
const categoryLabels = Object.fromEntries(categories);
function timeLabel(value) {
  if (!value) return "尚无更新";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "时间未知"
    : date.toLocaleString("zh-CN", {
        month: "long",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
}
const generationLabels = {
  disabled: "本轮未生成，自动生成已关闭。",
  skipped: "本轮无需生成记忆。",
  processing: "正在处理，尚未确认保存结果。",
  created: "已新增记忆。",
  updated: "已更新记忆。",
  unchanged: "内容相同，无需更新。",
  no_candidate: "没有符合保存条件的信息。",
  partial: "部分处理完成，仍有内容未确认保存。",
  applied_cleanup: "新内容已生效，旧版清理待确认。",
  completed: "已处理，旧版回执未说明是否新增或更新。",
  failed: "保存失败。请重新表达需要记住的信息。",
  unknown: "保存结果待确认，目前无法确认是否已保存。",
  invalidated: "原保存请求已失效，未继续处理。",
};
function recallLabel(recall) {
  if (recall.status === "skipped") return "本轮未查询个人记忆。";
  if (recall.status === "empty") return "本轮已查询，未找到相关记忆。";
  if (recall.status === "unavailable") return "本轮查询未能完成。";
  if (!["matched", "partial"].includes(recall.status)) return "查询结果未知。";
  const provided = `提供给模型 ${recall.injectedCount} 条。`;
  const count =
    recall.candidateCount === undefined
      ? provided
      : `召回 ${recall.candidateCount} 条，${provided}`;
  return recall.status === "partial" ? `本轮查询部分完成或受限，${count}` : `已找到相关记忆，${count}`;
}
function MemoryActivity({ activity, loading, refresh, identityEpoch }) {
  return (
    <details className="gea-memory-activity" key={identityEpoch}>
      <summary>
        最近查询与写入结果 <span>{activity.length} 轮</span>
      </summary>
      <div className="gea-memory-activity-heading">
        <p>仅显示当前账号在本机的最近 10 轮结果，不代表模型已采用记忆。</p>
        <Button size="sm" disabled={loading} onClick={refresh}>
          {loading ? "刷新中…" : "刷新结果"}
        </Button>
      </div>
      {activity.length === 0 ? (
        <p className="gea-memory-activity-empty">本机暂无最近结果。</p>
      ) : (
        <ol>
          {activity.map((entry, index) => (
            <li key={index}>
              <time dateTime={entry.at}>{timeLabel(entry.at)}</time>
              {entry.recall && <p>查询：{recallLabel(entry.recall)}</p>}
              {entry.generation && (
                <p>
                  写入：{generationLabels[entry.generation] ?? generationLabels.unknown}
                </p>
              )}
            </li>
          ))}
        </ol>
      )}
    </details>
  );
}
function MemoryIcon() {
  return (
    <svg
      width="20"
      height="24"
      viewBox="0 0 20 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
    >
      <path d="M7 19h6M8 22h4M6 15c-5-5-3-12 4-12s9 7 4 12v2H6v-2Z" />
      <path d="M10 6v8M7 10h6" />
    </svg>
  );
}
export function MemorySection({ controller, actions, close, store, identity }) {
  const view = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  const profileState = useSyncExternalStore(store.subscribe,store.getSnapshot,store.getSnapshot);
  const hasProfile=!!profileState.profile?.version;
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  useEffect(() => {
    void controller.load();
  }, [controller]);
  useEffect(() => {
    setQuery("");
    setCategory("");
  }, [view.identityEpoch]);
  const items = view.items.filter(
    (item) =>
      (!category || item.category === category) &&
      (item.title + "\n" + item.content)
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()),
  );
  return (
    <section
      className="gea-memory"
      aria-label="记忆与进化"
      aria-busy={view.loading}
    >
      <style>{styles}</style>
      <header className="gea-memory-heading">
        <h1>记忆与进化</h1>
        <p>让 GEA 记住你的偏好与工作习惯，协作越多，越懂你。</p>
      </header>
      {store && <ProfileEntry store={store} controller={controller} identity={identity}/> }
      <div className="gea-memory-generation">
        <div className="gea-memory-generation-title">
          <MemoryIcon />
          <h2 id="gea-memory-generation">生成对话记忆</h2>
        </div>
        <div className="gea-memory-toggle">
          <span aria-live="polite">
            {view.saving
              ? "保存中…"
              : !view.state
                ? view.loading
                  ? "读取中…"
                  : "暂不可用"
                : view.state.generationEnabled
                  ? "已开启"
                  : "已关闭"}
          </span>
          <Switch
            checked={view.state?.generationEnabled === true}
            onChange={(enabled) => void controller.toggle(enabled)}
            disabled={
              !view.state ||
              view.saving ||
              !!view.pending ||
              view.editSaving ||
              !!view.editPending ||
              view.removalSaving ||
              !!view.removalPending
            }
            label="生成对话记忆"
          />
        </div>
        <p>允许 GEA 从后续对话中提取并更新与你有关的记忆。</p>
        <p className="gea-memory-detail">
          关闭后不再生成新记忆，已有记忆仍可用于回答。
        </p>
      </div>
      {view.activity !== null && (
        <MemoryActivity
          activity={view.activity}
          loading={view.loading}
          refresh={() => void controller.load()}
          identityEpoch={view.identityEpoch}
        />
      )}
      <div className="gea-memory-list-heading">
        <h2>
          {hasProfile?"对话记忆":"我的记忆"} <span>{view.state ? `${view.state.count} 条` : ""}</span>
        </h2>
        {actions?.clear && (
          <Button
            size="sm"
            className="gea-memory-danger"
            disabled={
              !view.state ||
              view.saving ||
              !!view.pending ||
              view.editSaving ||
              !!view.editPending ||
              view.removalSaving ||
              !!view.removalPending
            }
            onClick={() => actions.clear()}
          >
            清空记忆
          </Button>
        )}
      </div>
      <p className="gea-memory-summary">
        {hasProfile?"来自对话的记忆":"当前账号的个人记忆"} · 最近更新 {timeLabel(view.state?.updatedAt)}
      </p>
      {view.error && (
        <div className="gea-memory-error" role="alert">
          <span>{view.error}</span>
          <Button
            size="sm"
            onClick={() =>
              void (view.pending ? controller.verify() : controller.load())
            }
            disabled={view.loading || view.saving}
          >
            {view.pending ? "查询结果" : "重新加载"}
          </Button>
        </div>
      )}
      <Input
        className="gea-memory-search"
        type="search"
        aria-label="搜索记忆内容"
        placeholder="搜索记忆内容"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        disabled={!view.state}
      />
      <div className="gea-memory-categories" role="group" aria-label="记忆分类">
        {categories.map(([id, label]) => (
          <Button
            key={id}
            size="sm"
            aria-pressed={category === id}
            onClick={() => setCategory(id)}
          >
            {label}
          </Button>
        ))}
      </div>
      <div className="gea-memory-items" aria-live="polite">
        {view.loading && !view.state ? (
          <p className="gea-memory-empty" role="status">
            正在读取当前账号的记忆…
          </p>
        ) : !view.state ? (
          <p className="gea-memory-empty">暂时无法读取记忆，请重新加载。</p>
        ) : items.length === 0 ? (
          <div className="gea-memory-empty">
            <h3>{view.items.length ? "没有找到相关记忆" : hasProfile?"还没有对话记忆":"还没有记忆"}</h3>
            <p>
              {view.items.length
                ? "试试其他关键词或分类。"
                : "开启生成后，GEA 会从后续对话中记住你的稳定偏好。"}
            </p>
          </div>
        ) : (
          items.map((item) => (
            <article className="gea-memory-item" key={item.id}>
              <span className="gea-memory-category">
                {categoryLabels[item.category]}
              </span>
              <div className="gea-memory-item-body">
                <h3>{item.title}</h3>
                <p>{item.content}</p>
                <small>
                  {timeLabel(item.updatedAt)} ·{" "}
                  {item.manuallyEdited ? "你已编辑" : "来自对话"}
                </small>
              </div>
              {actions && (
                <div className="gea-memory-actions">
                  {actions.source && (
                    <Button
                      size="sm"
                      onClick={() => actions.source(item, close)}
                      disabled={!!view.sourceBusy}
                      aria-label={`查看来源：${item.title}`}
                    >
                      来源
                    </Button>
                  )}
                  {actions.edit && (
                    <Button
                      size="sm"
                      onClick={() => actions.edit(item)}
                      disabled={
                        view.saving ||
                        !!view.pending ||
                        !!view.editPending ||
                        view.removalSaving ||
                        !!view.removalPending
                      }
                      aria-label={`编辑记忆：${item.title}`}
                    >
                      编辑
                    </Button>
                  )}
                  {actions.delete && (
                    <Button
                      size="sm"
                      onClick={() => actions.delete(item)}
                      disabled={
                        view.saving ||
                        !!view.pending ||
                        view.editSaving ||
                        !!view.editPending ||
                        view.removalSaving ||
                        !!view.removalPending
                      }
                      aria-label={`删除记忆：${item.title}`}
                    >
                      删除
                    </Button>
                  )}
                </div>
              )}
            </article>
          ))
        )}
      </div>
      <Modal
        open={!!view.removal}
        title={
          view.removal?.kind === "delete"
            ? "删除这条记忆？"
            : view.removal?.kind === "settings"
              ? "关闭生成结果待确认"
              : "清空所有记忆？"
        }
        closeLabel="关闭清理确认"
        onClose={() => controller.cancelRemoval()}
        className="gea-memory-editor"
        contentClassName="gea-memory-edit-content"
        description={
          view.removal?.kind === "delete"
            ? "删除这条记忆及相关可用派生内容，不会删除原聊天记录。"
            : view.removal?.kind === "settings"
              ? "旧自动任务的清理结果尚未确认，已有记忆仍可用于回答。"
              : "清空当前账号的手动设置和所有对话记忆，不受搜索和分类筛选影响。生成开关和聊天记录会保留。"
        }
        footer={
          <>
            <Button
              onClick={() => controller.cancelRemoval()}
              disabled={view.removalSaving || !!view.removalPending}
            >
              取消
            </Button>
            <Button
              variant="primary"
              className="gea-memory-confirm-danger"
              disabled={
                view.removalSaving ||
                (!view.removalPending &&
                  view.removal?.kind === "clear" &&
                  view.confirmation !== "清空")
              }
              onClick={() =>
                void (view.removalPending
                  ? controller.verifyRemoval()
                  : controller.confirmRemoval())
              }
            >
              {view.removalSaving
                ? "处理中…"
                : view.removalPending
                  ? "查询结果"
                  : view.removal?.kind === "delete"
                    ? "确认删除"
                    : "确认清空"}
            </Button>
          </>
        }
      >
        {view.removal?.kind === "delete" && (
          <p className="gea-memory-delete-preview">
            {view.removal.item?.content}
          </p>
        )}
        {view.removal?.kind === "clear" && (
          <div className="gea-memory-edit-form">
            <label htmlFor="gea-memory-clear-word">输入“清空”以确认</label>
            <Input
              id="gea-memory-clear-word"
              data-modal-autofocus
              value={view.confirmation}
              disabled={view.removalSaving || !!view.removalPending}
              onChange={(event) =>
                controller.changeConfirmation(event.target.value)
              }
            />
          </div>
        )}
        {view.removalError && (
          <p role="alert" className="gea-memory-edit-error">
            {view.removalError}
          </p>
        )}
      </Modal>
      <Modal
        open={!!view.editing}
        title="编辑记忆"
        closeLabel="关闭编辑"
        onClose={() => controller.cancelEdit()}
        className="gea-memory-editor"
        contentClassName="gea-memory-edit-content"
        description="修改分类和内容，保存后自动生成不会覆盖这条记忆。"
        footer={
          <>
            <Button
              onClick={() => controller.cancelEdit()}
              disabled={view.editSaving || !!view.editPending}
            >
              取消
            </Button>
            <Button
              variant="primary"
              onClick={() =>
                void (view.editPending
                  ? controller.verifyEdit()
                  : controller.saveEdit())
              }
              disabled={
                view.editSaving ||
                (!view.editPending && !view.editing?.content.trim())
              }
            >
              {view.editSaving
                ? "保存中…"
                : view.editPending
                  ? "查询结果"
                  : "保存修改"}
            </Button>
          </>
        }
      >
        {view.editing && (
          <div className="gea-memory-edit-form">
            <label htmlFor="gea-memory-edit-category">分类</label>
            <select
              id="gea-memory-edit-category"
              value={view.editing.category}
              disabled={view.editSaving || !!view.editPending}
              onChange={(event) =>
                controller.changeEdit({ category: event.target.value })
              }
            >
              {categories
                .filter(([id]) => id)
                .map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
            </select>
            <label htmlFor="gea-memory-edit-content">记忆内容</label>
            <textarea
              id="gea-memory-edit-content"
              data-modal-autofocus
              value={view.editing.content}
              maxLength={6000}
              disabled={view.editSaving || !!view.editPending}
              rows={6}
              onChange={(event) =>
                controller.changeEdit({ content: event.target.value })
              }
            />
            <small className="gea-memory-edit-count">
              {view.editing.content.length} 字
            </small>
            <p className="gea-memory-edit-hint">
              来源：原对话。修改后将标记为“你已编辑”。
            </p>
            {!view.editing.content.trim() && (
              <p role="status">记忆内容不能为空。</p>
            )}
            {view.editError && (
              <div className="gea-memory-edit-error" role="alert">
                <p>{view.editError}</p>
                {view.editPending && view.editStatus === "unknown" && (
                  <Button
                    size="sm"
                    onClick={() => void controller.retryEdit()}
                    disabled={view.editSaving}
                  >
                    重试原操作
                  </Button>
                )}
                {!view.editPending && (
                  <Button
                    size="sm"
                    onClick={() => void controller.reloadEdit()}
                    disabled={view.editSaving}
                  >
                    重新加载
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
      </Modal>
    </section>
  );
}
export function apply(ctx) {
  const controller = createMemorySettings();
  const store = createPersonalProfile({request: controller.profileRequest, refresh: controller.load});
  const actions = {
    edit: (item) => controller.edit(item),
    delete: (item) => controller.remove(item),
    clear: () => controller.clear(),
    source: (item, close) =>
      controller.source(
        item,
        (sessionId) => ctx.uiWorkspace.openSession(sessionId),
        close,
      ),
  };
  let identity = JSON.stringify([
    ctx.geaIdentity.getSnapshot().scope,
    ctx.geaIdentity.getSnapshot().state,
  ]);
  ctx.effect(() => {
    const unwatch = ctx.geaIdentity.subscribe(() => {
      const current = ctx.geaIdentity.getSnapshot();
      const next = JSON.stringify([current.scope, current.state]);
      if (next !== identity) {
        identity = next;
        controller.reset();
        store.reset();
        void controller.load();
      }
    });
    return () => {
      unwatch();
      controller.dispose();
      store.reset();
    };
  });
  ctx.slots.inject("gea.home.personalization", () =>
    ctx.slots.register({
      name: "gea.home.personalization",
      id: sectionId,
      inject: () => ({ controller, store, home:true, identity:ctx.geaIdentity }),
    }, ProfileEntry),
  );
  ctx.slots.inject("settings.section", () =>
    ctx.slots.register(
      {
        name: "settings.section",
        id: sectionId,
        order: Number.MAX_VALUE,
        label: () => "记忆与进化",
        inject: () => ({ controller, actions, store, identity:ctx.geaIdentity }),
      },
      MemorySection,
    ),
  );
}
