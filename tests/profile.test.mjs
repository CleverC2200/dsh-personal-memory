import assert from "node:assert/strict";
import test from "node:test";
import { createPersonalProfile } from "../profile.mjs";

const initial = {
  scope: { environment: "test", tenantId: "10", userId: "a" },
  state: { revision: 1, bankGeneration: 0 },
  status: "new",
  version: 0,
  values: {},
  binding: "a".repeat(64),
};
const data = { category: ["水饺"] };
async function start(request) {
  const store = createPersonalProfile({ request, refresh: () => {} });
  await store.load();
  store.open("home", true);
  return store;
}
test("a late receipt cannot initiate another account's profile read", async () => {
  let finish,
    reads = 0;
  const store = await start(async (name, body) => {
    if (name === "profile") {
      reads++;
      return initial;
    }
    return new Promise((resolve) => {
      finish = () => resolve({ operationId: body.operationId, status: "completed" });
    });
  });
  const action = store.submit("saved", data);
  store.reset();
  finish();
  await action;
  assert.equal(reads, 1);
  assert.equal(store.getSnapshot().profile, null);
  assert.equal(store.getSnapshot().pending, null);
});
test("processing only polls, and unknown retries reuse the immutable request", async () => {
  const writes = [];
  let current = initial;
  const store = await start(async (name, body) => {
    if (name === "profile") return current;
    if (name === "operations") return { ...body, status: "unknown" };
    writes.push(body);
    if (writes.length === 1) return { operationId: body.operationId, status: "processing" };
    current = { ...initial, values: data, status: "done", version: 1 };
    return { operationId: body.operationId, status: "completed" };
  });
  await store.submit("saved", data);
  await store.submit("retry");
  assert.equal(writes.length, 1);
  await store.submit("verify");
  await store.submit("retry");
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0], writes[1]);
  assert.equal(store.getSnapshot().owner, null);
  assert.deepEqual(store.getSnapshot().profile, current);
});
test("an acknowledgement alone cannot report success if confirmed readback differs", async () => {
  const store = await start(async (name, body) =>
    name === "profile" ? initial : { operationId: body.operationId, status: "completed" },
  );
  await store.submit("saved", data);
  assert.equal(store.getSnapshot().notice, "");
  assert.equal(store.getSnapshot().owner, "home");
  assert.match(store.getSnapshot().error, /不一致/);
});
test("returning accounts never enter the guide automatically", async () => {
  for (const status of ["done", "skipped", "later"]) {
    const store = await start(async () => ({ ...initial, status }));
    assert.equal(store.getSnapshot().owner, null);
    store.open("settings");
    assert.equal(store.getSnapshot().owner, "settings");
  }
});
