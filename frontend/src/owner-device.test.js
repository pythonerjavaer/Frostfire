import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { OWNER_HINT, ownerDeviceClient } from "./owner-device.js";

function client(options = {}) {
  const writes = [], values = new Map(), requests = [], replies = [];
  const device = ownerDeviceClient({
    base: "/api", page: new URL("https://example.org/?admin=usage"), native: false,
    store: () => ({
      getItem: key => values.get(key) || null,
      setItem(key, value) { writes.push([key, value]); values.set(key, value); },
      removeItem: key => values.delete(key),
    }),
    send: async (url, init) => {
      requests.push({ url, ...init });
      const next = replies.shift();
      if (next instanceof Error) throw next;
      return next;
    },
    ...options,
  });
  return { device, writes, values, requests, replies };
}
const empty = () => new Response(null, { status: 204 });
const session = () => Response.json({ owner_usage: true, user: { id: 13 }, access_token: "new-access" });

test("ordinary browsers never call the owner flow without explicit opt-in", async () => {
  const { device, requests } = client();
  assert.equal(await device.resume(), null);
  await assert.rejects(device.bind("", "secret"));
  await assert.rejects(device.bind("user", ""));
  assert.equal(requests.length, 0);
});

test("binding alone transmits the admin token, and the marker contains no credentials", async () => {
  const { device, writes, requests, replies } = client();
  replies.push(empty(), session(), Response.json({}), empty());
  await device.bind("ordinary-jwt", "admin-secret");
  const auth = await device.resume();
  await device.usage(auth.access_token);
  await device.revoke();
  assert.deepEqual(requests.map(r => r.url), [
    "/api/owner/device/bind", "/api/owner/device/resume", "/api/admin/usage", "/api/owner/device/revoke",
  ]);
  for (const [i, r] of requests.entries()) {
    assert.equal(r.mode, "same-origin");
    assert.equal(r.credentials, "same-origin");
    assert.equal(r.redirect, "error");
    assert.equal(r.cache, "no-store");
    assert.equal(r.method, i === 2 ? "GET" : "POST");
    assert.equal(r.headers["X-Frostfire-Device"], "1");
    assert.equal(r.headers["X-Admin-Token"], i === 0 ? "admin-secret" : undefined);
    assert.equal(r.headers.Authorization, ["Bearer ordinary-jwt", undefined, "Bearer new-access", undefined][i]);
  }
  assert.deepEqual(writes, ["binding", "trusted", "revoking"].map(value => [OWNER_HINT, value]));
  assert.equal(device.hint(), null);
});

test("no native, external or non-HTTPS owner calls even with a forged opt-in marker", async () => {
  for (const options of [{ native: true }, { page: new URL("http://example.org/") },
    { base: "https://other.example.org/api" }, { base: "//attacker.example/api" },
    { base: "https://example.org:444/api" }, { base: "https://example.org@attacker.example/api" }]) {
    const { device, values, requests } = client(options);
    values.set(OWNER_HINT, "trusted");
    assert.equal(device.enabled, false);
    await assert.rejects(device.bind("a", "b"));
    assert.equal(await device.resume(), null);
    assert.equal(requests.length, 0);
  }
});

test("rejecting an owner bind never enables automatic login", async () => {
  const { device, replies, requests } = client();
  replies.push(new Response(null, { status: 403 }));
  await assert.rejects(device.bind("guest", "admin"), { status: 403 });
  assert.equal(device.hint(), null);
  assert.equal(await device.resume(), null);
  assert.equal(requests.length, 1);
});

test("expired or incomplete owner sessions are forgotten with no retry loop", async () => {
  for (const response of [new Response("", { status: 401 }), Response.json({ user: { id: 13 }, access_token: "guest" })]) {
    const { device, values, requests, replies } = client();
    values.set(OWNER_HINT, "trusted");
    replies.push(response);
    await assert.rejects(device.resume());
    assert.equal(await device.resume(), null);
    assert.equal(requests.length, 1);
  }
});

test("a failed offline sign-out suppresses login immediately and retries revocation", async () => {
  const { device, values, replies, requests } = client();
  values.set(OWNER_HINT, "trusted");
  replies.push(new TypeError("offline"), empty());
  const cancelled = device.revoke();
  assert.equal(device.hint(), "revoking");
  await assert.rejects(cancelled);
  assert.equal(await device.resume(), null);
  await device.revoke();
  assert.equal(device.hint(), null);
  assert.deepEqual(requests.map(r => r.url), Array(2).fill("/api/owner/device/revoke"));
});

test("a late resume after sign-out cannot re-open the account", async () => {
  const { device, replies, values } = client();
  values.set(OWNER_HINT, "trusted");
  let resolve;
  replies.push(new Promise(r => { resolve = r; }), empty());
  const result = device.resume();
  await device.revoke();
  resolve(session());
  assert.equal(await result, null);
});

test("app stores only a memory session and does not replace another user's session", async () => {
  const source = readFileSync(new URL("./app.js", import.meta.url), "utf8");
  const fn = source.slice(source.indexOf("async function resumeOwner("), source.indexOf("function metricAt("));
  const { device, replies, values } = client();
  values.set(OWNER_HINT, "trusted");
  replies.push(session(), session(), session());
  const state = { token: "original", user: { id: 13 } };
  let persisted = "other-user";
  const context = vm.createContext({
    state, ownerDevice: device, usageGeneration: 1, STORAGE_KEYS: { token: "userToken" },
    storage: { get: async () => persisted, remove: async () => { persisted = null; } },
    elements: { adminUsageLauncher: { classList: { remove() {} } } },
  });
  vm.runInContext(fn, context);
  assert.equal(await context.resumeOwner(true), false);
  assert.equal(persisted, "other-user");
  persisted = "original";
  assert.equal(await context.resumeOwner(true), true);
  assert.equal(persisted, null);
  assert.equal(state.token, "new-access");
  assert.equal(state.ownerUsage, true);
  state.user = null; state.token = null;
  assert.equal(await context.resumeOwner(), true);
  assert.equal(persisted, null);
  assert.equal(state.user.id, 13);
});
