import React, { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Modal, Button } from "@deepseek-ai/dsh-client-ui-primitives";
import styles from "./memory.css";

const regions = {
  华东大区: ["浙江省区", "江苏省区", "上海省区", "安徽省区", "江西省区"],
  华中大区: ["河南省区", "湖北省区", "湖南省区"],
  华南大区: ["广东省区", "广西省区", "海南省区"],
};
const rules = {
  region: ["大区", Object.keys(regions)],
  province: ["省区", Object.values(regions).flat()],
  base: ["基地", ["郑州基地", "遂平基地", "湖州基地"]],
  branch: ["分仓", ["长沙分仓", "南昌分仓", "南京分仓"]],
  category: ["品类", ["水饺", "汤圆", "面点", "休闲"]],
  metrics: [
    "关注指标",
    [
      "销售预算达成率",
      "销售计划量",
      "实际销量",
      "销售提报准确率",
      "日排产计划达成率",
      "计划产量",
      "实际产量",
      "建议补货量",
      "缺货量",
      "目标库存",
      "库存量",
      "库存周转",
      "高货龄库存",
      "可发货天数",
      "60天及以上货龄占比",
      "订单满足率",
      "准交率",
      "改单率",
      "作废率",
    ],
  ],
  workNotes: ["补充说明", "例如，每周关注重点门店的缺货原因。"],
  style: ["回答详略", ["简洁概括", "适中说明", "详细展开"]],
  format: ["呈现方式", ["结论先行", "分点列举", "表格对比", "图表展示", "标明单位", "少用术语"]],
  styleNotes: ["补充说明", "例如，管理层摘要控制在 150 字以内。"],
  order: ["分析顺序", ["先看整体再看明细", "先看异常再看原因", "先看进度再看差距"]],
  steps: ["常用步骤", ["对比同期", "对比上期", "核对数据时间", "标出异常项", "给出处理建议"]],
  habitNotes: ["补充说明", "例如，先列出影响最大的三个分仓。"],
};
const sections = [
  [
    "业务范围",
    "你主要负责哪些业务范围？",
    ["region", "province", "base", "branch", "category", "metrics", "workNotes"],
  ],
  ["表达偏好", "你希望 GEA 怎么回答？", ["style", "format", "styleNotes"]],
  ["工作习惯", "你通常怎样分析问题？", ["order", "steps", "habitNotes"]],
  ["确认设置", "这些设置符合你的习惯吗？", []],
];
const clean = (value) => Object.fromEntries(Object.entries(value).filter(([, v]) => v?.length));
const same = (a, b) =>
  JSON.stringify(a, Object.keys(a).sort()) === JSON.stringify(b, Object.keys(b).sort());
const provinces = (v) => (v.region ?? Object.keys(regions)).flatMap((r) => regions[r] ?? []);
function Choices({ field, value, change, dimension = false }) {
  const [title, items] = rules[field],
    picked = value[field] ?? [];
  const options = field === "province" ? provinces(value) : items;
  const one = field === "style" || field === "order";
  const all = options.every((x) => picked.includes(x));
  return (
    <div
      className={dimension ? "mg-dimension" : one ? "mg-field mg-single" : "mg-field"}
      role="group"
      aria-label={title}
    >
      <strong>
        {title}
        {!dimension && <small>{one ? "单选" : "可多选"}</small>}
      </strong>
      <div className="mg-options">
        {options.map((item) => (
          <button
            key={item}
            type="button"
            aria-label={item}
            aria-pressed={picked.includes(item)}
            onClick={() =>
              change(
                field,
                picked.includes(item)
                  ? picked.filter((x) => x !== item)
                  : one
                    ? [item]
                    : [...picked, item],
              )
            }
          >
            {item}
          </button>
        ))}
      </div>
      {dimension && (
        <button
          type="button"
          className="mg-link"
          aria-label={title + (all ? "清空" : "全选")}
          onClick={() => change(field, all ? [] : options)}
        >
          {all ? "清空" : "全选"}
        </button>
      )}
    </div>
  );
}
function Example({ value }) {
  const has = (x) => value.format?.includes(x),
    length = value.style?.[0];
  const lead = has("结论先行") ? "本周达标，但低于上周。" : "本周订单满足率达标。";
  const lines = [lead];
  if (!has("表格对比") && !has("图表展示"))
    lines.push(
      length === "简洁概括"
        ? "满足率 96.02%。"
        : has("少用术语")
          ? "每 100 件订单中，约 96 件得到满足。"
          : "本周为 96.02%，比上周低 0.69 个百分点。",
    );
  if (length === "详细展开") lines.push("建议按基地核对缺货量，优先查看降幅最大的基地。");
  return (
    <section className="mg-example" aria-live="polite">
      <div className="mg-bar">
        <b>回答示例</b>
        <small>示例数据</small>
      </div>
      {has("分点列举") ? (
        <ul>
          {lines.map((x) => (
            <li key={x}>{x}</li>
          ))}
        </ul>
      ) : (
        <p>{lines.join(" ")}</p>
      )}
      {has("表格对比") && (
        <table>
          <tbody>
            <tr>
              <th>订单满足率</th>
              <td>本周 96.02%</td>
              <td>上周 96.71%</td>
              <td>−0.69 个百分点</td>
            </tr>
          </tbody>
        </table>
      )}
      {has("图表展示") &&
        [
          ["本周", 96.02],
          ["上周", 96.71],
        ].map(([label, n]) => (
          <div className="mg-bar" key={label}>
            {label}
            <meter max="100" value={n} aria-label={label + "订单满足率"} />
            {n}%
          </div>
        ))}
      {has("标明单位") && <small>满足率单位为 %，变化量单位为百分点。</small>}
    </section>
  );
}
function Review({ value, edit }) {
  return sections.slice(0, 3).map(([name, , fields], index) => {
    const active = fields.filter((k) => value[k]?.length);
    return (
      <section className="mg-review" key={name}>
        <div className="mg-bar">
          <strong>{name}</strong>
          <button type="button" className="mg-link" onClick={() => edit(index)}>
            {active.length ? "修改" : "补充"}
          </button>
        </div>
        {active.length ? (
          active.map((k) => (
            <div key={k} className="mg-summary">
              <span>{rules[k][0]}</span>
              <span>{value[k].join("、")}</span>
            </div>
          ))
        ) : (
          <small>{index ? "暂不设置" : "未填写业务范围"}</small>
        )}
      </section>
    );
  });
}
function Guide({ store, state, home }) {
  const original = state.profile.values;
  const [draft, setDraft] = useState(original);
  const [step, setStep] = useState(0);
  const [undo, setUndo] = useState(null);
  const [error, setError] = useState("");
  const [notes, setNotes] = useState(["", "", ""]);
  const [confirm, setConfirm] = useState(null);
  const title = useRef(null);
  const review = step === 3,
    fields = sections[step][2],
    noteKey = fields.at(-1);
  const locked = state.saving || !!state.pending;
  const dirty = !same(draft, original) || notes.some((x) => x.trim());
  const pending = state.pending;
  useEffect(() => {
    title.current?.focus({ preventScroll: true });
    title.current?.parentElement?.scrollTo(0, 0);
  }, [step]);
  function ask(text, run) {
    setConfirm({ text, run });
  }
  function close() {
    if (state.saving) return;
    if (confirm) {
      setConfirm(null);
      return;
    }
    if (pending) return store.close();
    const action = () =>
      home && state.profile.status === "new" ? store.submit("later") : store.close();
    if (dirty) ask("退出会放弃尚未保存的修改，确定退出吗？", action);
    else action();
  }
  function change(k, list) {
    const next = clean({ ...draft, [k]: list });
    const apply = () => {
      setError("");
      setDraft(next);
    };
    if (k === "region" && draft.province?.some((x) => !provinces(next).includes(x))) {
      const filtered = draft.province.filter((x) => provinces(next).includes(x));
      if (filtered.length) next.province = filtered;
      else delete next.province;
      return ask("修改大区将取消不在范围内的省区，继续吗？", apply);
    }
    apply();
  }
  function typeNote(text) {
    setNotes(notes.map((v, i) => (i === step ? text : v)));
    setError("");
  }
  function append() {
    const text = notes[step]?.trim();
    if (!text) return true;
    if (fields.some((k) => draft[k]?.includes(text))) {
      setError("说明与已选内容重复，请修改。");
      return false;
    }
    if ((draft[noteKey]?.length ?? 0) >= 64) {
      setError("本类最多添加 64 条说明。");
      return false;
    }
    change(noteKey, [...(draft[noteKey] ?? []), text]);
    typeNote("");
    return true;
  }
  function navigate(to) {
    if (to === step || locked) return;
    if (!review && !append()) return;
    setError("");
    setUndo(review ? draft : null);
    setStep(to);
  }
  function skip() {
    if (review) {
      const act = () => (home && !state.profile.version ? store.submit("skipped") : store.close());
      return dirty ? ask("放弃本次设置并进入？原有记忆会保留。", act) : act();
    }
    const act = () => {
      const next = { ...draft };
      for (const k of fields) next[k] = original[k];
      setDraft(clean(next));
      typeNote("");
      setStep(step + 1);
    };
    return fields.some((k) => JSON.stringify(original[k]) !== JSON.stringify(draft[k])) ||
      notes[step].trim()
      ? ask("跳过将放弃本步的修改，确定吗？", act)
      : act();
  }
  function finish() {
    if (!dirty && state.profile.status !== "new" && state.profile.version) return store.close();
    if (!Object.keys(draft).length) {
      if (state.profile.version)
        return ask("清空所有手动设置？对话记忆与自动提取开关保持不变。", () =>
          store.submit("clear"),
        );
      return store.submit("skipped");
    }
    if (JSON.stringify(draft).length > 4800) {
      setError("内容过长，请精简补充说明。");
      return;
    }
    void store.submit("saved", draft);
  }
  const noteEditor = !review && (
    <div className="mg-notes">
      {(draft[noteKey] ?? []).map((v, i) => (
        <div className="mg-bar" key={v}>
          <span>{v}</span>
          <button
            type="button"
            className="mg-link"
            disabled={!!notes[step]}
            onClick={() => {
              typeNote(v);
              change(
                noteKey,
                draft[noteKey].filter((_, j) => i !== j),
              );
            }}
          >
            编辑
          </button>
          <button
            type="button"
            className="mg-link"
            onClick={() =>
              change(
                noteKey,
                draft[noteKey].filter((_, j) => i !== j),
              )
            }
          >
            移除
          </button>
        </div>
      ))}
      <textarea
        rows={2}
        maxLength={200}
        aria-label="补充说明"
        placeholder={rules[noteKey][1]}
        value={notes[step]}
        onChange={(e) => typeNote(e.target.value)}
      />
      <div className="mg-bar">
        <small>请勿填写凭据或密钥 · {notes[step].length}/200</small>
        <button type="button" className="mg-link" disabled={!notes[step].trim()} onClick={append}>
          添加一条
        </button>
      </div>
    </div>
  );
  return (
    <Modal open headless title="GEA 个性化设置" onClose={close} className="mg-dialog">
      <div className="mg-head">
        <div className="mg-bar">
          <strong>GEA 个性化设置</strong>
          <button type="button" aria-label="关闭个性化设置" onClick={close} disabled={state.saving}>
            ×
          </button>
        </div>
        <nav aria-label="设置步骤">
          {sections.map(([label, , keys], i) => (
            <button
              type="button"
              key={label}
              aria-label={label}
              aria-current={i === step ? "step" : undefined}
              disabled={locked || !!confirm}
              onClick={() => navigate(i)}
            >
              <span>{i !== step && keys.some((k) => draft[k]?.length) ? "✓" : i + 1}</span>
              {label}
            </button>
          ))}
        </nav>
      </div>
      <div className="mg-body">
        <h2 tabIndex={-1} ref={title}>
          {sections[step][1]}
        </h2>
        <p>
          {
            [
              "可多选。仅记录你关注的业务，不会自动设置查询条件。",
              "选择回答详略和呈现方式，查看下方示例。",
              "按你的分析习惯选择，随时可以修改。",
              "确认后保存到「记忆与进化」，以后可以随时修改。",
            ][step]
          }
        </p>
        <fieldset disabled={locked || !!confirm} key={step}>
          <legend>{sections[step][0]}</legend>
          {review ? (
            <Review value={draft} edit={navigate} />
          ) : (
            <>
              <div className={step === 0 ? "mg-scope" : ""}>
                {fields.slice(0, step === 0 ? 5 : 2).map((k) => (
                  <Choices key={k} field={k} value={draft} change={change} dimension={!step} />
                ))}
              </div>
              {step === 1 && <Example value={draft} />}
              <details>
                <summary>
                  {step === 0 ? "更多偏好 · 关注指标与补充说明" : "补充说明（选填）"}
                </summary>
                {step === 0 && <Choices field="metrics" value={draft} change={change} />}
                {noteEditor}
              </details>
            </>
          )}
          {review && state.profile.version > 0 && Object.keys(draft).length > 0 && (
            <button
              className="mg-link"
              type="button"
              onClick={() =>
                ask("清空所有手动设置？对话记忆与自动提取开关保持不变。", () =>
                  store.submit("clear"),
                )
              }
            >
              清空手动设置
            </button>
          )}
        </fieldset>
      </div>
      {(error || state.error || pending || confirm) && (
        <div className="mg-alert" role="status">
          {confirm?.text ??
            (state.saving ? "正在核对保存结果…" : error || state.error || "上次操作结果待确认。")}
        </div>
      )}
      <footer>
        {confirm ? (
          <>
            <Button onClick={() => setConfirm(null)}>取消</Button>
            <Button
              variant="primary"
              onClick={() => {
                setConfirm(null);
                confirm.run();
              }}
            >
              确定
            </Button>
          </>
        ) : pending ? (
          <>
            <Button disabled={state.saving} onClick={close}>
              关闭
            </Button>
            {state.retryable && (
              <Button onClick={() => store.submit("retry")} disabled={state.saving}>
                重试原操作
              </Button>
            )}
            <Button
              variant="primary"
              disabled={state.saving}
              onClick={() => store.submit("verify")}
            >
              查询原操作
            </Button>
          </>
        ) : (
          <>
            <button type="button" className="mg-link" onClick={review ? skip : close}>
              {home ? (review ? "跳过并进入" : "稍后设置") : "取消"}
            </button>
            {!review && !undo && (
              <button type="button" className="mg-link" onClick={skip}>
                跳过本步
              </button>
            )}
            {undo ? (
              <Button
                onClick={() => {
                  setDraft(undo);
                  typeNote("");
                  setUndo(null);
                  setStep(3);
                }}
              >
                取消修改
              </Button>
            ) : (
              step > 0 && <Button onClick={() => navigate(step - 1)}>上一步</Button>
            )}
            <Button
              variant="primary"
              onClick={() => (review ? finish() : navigate(undo ? 3 : step + 1))}
            >
              {review ? (home ? "确认并开始问数" : "确认保存") : undo ? "查看并确认" : "下一步"}
            </Button>
          </>
        )}
      </footer>
    </Modal>
  );
}
export function ProfileEntry({ store, identity, controller, home = false }) {
  const who = useSyncExternalStore(identity.subscribe, identity.getSnapshot, identity.getSnapshot);
  const view = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const enabled = who.state === "confirmed" && !!who.status?.authenticated && !!who.scope;
  const owner = home ? "home" : "settings";
  const active = state.owner === owner;
  useEffect(() => {
    if (enabled) void store.load();
  }, [enabled, store, view.identityEpoch, view.state?.revision]);
  useEffect(() => {
    if (home && enabled && state.profile && !state.loading) store.open(owner, true);
  }, [enabled, home, state.profile, state.loading, store, owner]);
  useEffect(
    () => () => {
      if (store.getSnapshot().owner === owner) store.close();
    },
    [owner, store],
  );
  if (!enabled) return null;
  const profile = state.profile;
  return (
    <>
      {home && <style>{styles}</style>}
      {active && <Guide key={view.identityEpoch} state={state} store={store} home={home} />}
      {home ? (
        state.notice ? (
          <div className="mg-notice" role="status">
            {state.notice}
          </div>
        ) : profile &&
          !active &&
          (profile.status === "later" || state.pending || profile.status === "new") ? (
          <button className="mg-launch" type="button" onClick={() => store.open(owner)}>
            继续个性化设置
          </button>
        ) : null
      ) : (
        <div className="mg-settings">
          <div>
            <strong>我的个性化设置</strong>
            <p>
              {profile?.version
                ? "已保存个人偏好，不会自动修改数据筛选条件。"
                : "设置业务范围、表达偏好和工作习惯。"}
            </p>
            {state.notice && <small role="status">{state.notice}</small>}
            {!profile && state.error && <small>{state.error}</small>}
          </div>
          <Button
            size="sm"
            disabled={
              state.loading ||
              !!state.owner ||
              view.loading ||
              view.saving ||
              !!view.pending ||
              !!view.removalPending ||
              !!view.editPending
            }
            onClick={() => (profile ? store.open(owner) : store.load())}
          >
            {!profile && state.error
              ? "重试读取"
              : state.pending
                ? "核对结果"
                : profile?.version
                  ? "修改设置"
                  : "个性化设置"}
          </Button>
        </div>
      )}
    </>
  );
}
