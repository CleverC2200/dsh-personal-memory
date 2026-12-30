export function createPersonalProfile({ request, refresh }) {
  const listeners = new Set();
  const initial = () => ({
    profile: null,
    loading: false,
    saving: false,
    error: "",
    pending: null,
    owner: null,
    notice: "",
  });
  let state = initial();
  let epoch = 0;
  let prompted = false;
  let read = 0;
  const publish = (patch) => {
    state = { ...state, ...patch };
    for (const listen of listeners) listen();
  };
  async function load() {
    if (state.loading || state.owner || state.saving) return;
    const key = ++read;
    publish({ loading: true, error: "" });
    try {
      const profile = await request("profile", {});
      if (key !== read) return;
      const pending = profile.pendingId
        ? state.pending?.operationId === profile.pendingId
          ? state.pending
          : { operationId: profile.pendingId }
        : state.pending;
      publish({
        profile,
        pending,
        loading: false,
        notice: state.profile?.version === profile.version ? state.notice : "",
      });
    } catch (error) {
      if (key === read)
        publish({
          loading: false,
          profile: null,
          error:
            error.message === "MEMORY_NOT_IMPLEMENTED"
              ? "当前服务暂不支持个性化设置。"
              : "个性化设置暂时无法读取。",
        });
    }
  }
  async function submit(mode, values = {}) {
    const { profile, pending, owner } = state;
    if (!profile || state.saving || state.loading || !owner) return;
    if (mode === "retry" && (!pending?.mode || !state.retryable)) return;
    if (mode === "verify" && !pending) return;
    const id = epoch;
    const attempt = pending ?? {
      operationId: crypto.randomUUID(),
      mode,
      values,
      binding: profile.binding,
      expectedVersion: profile.version,
      expectedRevision: profile.state.revision,
      bankGeneration: profile.state.bankGeneration,
    };
    const verify = () => request("operations", { operationId: attempt.operationId });
    publish({ saving: true, pending: attempt, error: "", retryable: false });
    try {
      let receipt;
      try {
        receipt =
          pending && mode !== "retry" ? await verify() : await request("profile-save", attempt);
      } catch (error) {
        if (id !== epoch) return;
        if (
          [
            "MEMORY_VERSION_CONFLICT",
            "MEMORY_OPERATION_CONFLICT",
            "MEMORY_OPERATION_PENDING",
            "MEMORY_INVALID_REQUEST",
            "MEMORY_FORBIDDEN",
            "MEMORY_UNAUTHENTICATED",
          ].includes(error.message)
        ) {
          publish({
            pending: null,
            error:
              error.message === "MEMORY_INVALID_REQUEST"
                ? "请检查重复、过长或敏感内容后再保存。"
                : "当前版本或权限已变化。请关闭后重新读取，原设置未覆盖。",
          });
          return;
        }
        if (pending) throw error;
        receipt = await verify();
      }
      if (id !== epoch) return;
      if (receipt.operationId !== attempt.operationId) throw Error("MEMORY_OPERATION_CONFLICT");
      if (receipt.status === "failed") {
        publish({ pending: null, error: "本次操作未成功。请关闭后重新读取。" });
        return;
      }
      if (receipt.status !== "completed") {
        publish({
          error: "结果待确认，请查询原操作。",
          retryable: receipt.status === "unknown" && !!attempt.mode,
        });
        return;
      }
      const current = await request("profile", {});
      if (id !== epoch) return;
      const saved = attempt.mode === "saved";
      const same =
        !saved ||
        (Object.keys(current.values).length === Object.keys(attempt.values).length &&
          Object.entries(attempt.values).every(
            ([k, v]) => JSON.stringify(v) === JSON.stringify(current.values[k]),
          ));
      if (
        current.binding !== profile.binding ||
        !same ||
        (saved && current.version !== attempt.expectedVersion + 1) ||
        (attempt.mode === "clear" && current.version !== 0) ||
        (["later", "skipped"].includes(attempt.mode) && current.status !== attempt.mode)
      ) {
        publish({ pending: null, error: "最新设置与本次提交不一致，请关闭后重新读取。" });
        return;
      }
      publish({
        profile: current,
        pending: null,
        owner: null,
        retryable: false,
        notice: saved
          ? "个性化设置已保存，可在「记忆与进化」中修改。"
          : attempt.mode === "clear"
            ? "手动设置已清空。"
            : "",
      });
      void refresh();
    } catch (error) {
      if (id === epoch)
        publish({
          error: "未能确认保存结果，请查询原操作。",
          retryable: !!attempt.mode && error.message === "MEMORY_NOT_FOUND",
        });
    } finally {
      if (id === epoch) publish({ saving: false });
    }
  }
  return {
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getSnapshot: () => state,
    load,
    submit,
    open(owner, automatic = false) {
      if (!state.profile || state.loading || state.saving || state.owner) return;
      if (
        automatic &&
        (prompted ||
          state.profile.status !== "new" ||
          state.pending ||
          state.profile.state.pendingCleanup)
      )
        return;
      prompted = true;
      publish({ owner, error: "", notice: "" });
    },
    close() {
      if (state.saving) return;
      publish({ owner: null, error: "" });
      void load();
    },
    reset() {
      ++epoch;
      ++read;
      prompted = false;
      state = initial();
      publish({});
    },
  };
}
