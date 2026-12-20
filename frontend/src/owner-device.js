// This hint only records opt-in / pending sign-out. Authentication always
// requires the server's HttpOnly cookie, even if the hint is forged.
export const OWNER_HINT = "frostfire_owner_device_v1";

export function ownerDeviceClient({ base, page, native, store, send = fetch }) {
  let enabled = false;
  try {
    const api = new URL(base, page.href);
    enabled = !native && page.protocol === "https:" && api.origin === page.origin
      && !api.username && !api.password && !api.search && !api.hash;
  } catch { /* A malformed API URL must never receive credentials. */ }
  function hint() {
    try { return enabled ? store().getItem(OWNER_HINT) : null; }
    catch { return null; }
  }
  function mark(value) {
    if (value) store().setItem(OWNER_HINT, value);
    else store().removeItem(OWNER_HINT);
  }
  async function request(path, headers = {}, signal) {
    if (!enabled) throw new Error("请使用冰焰同源 HTTPS 网页。");
    const response = await send(base + path, {
      method: path === "/admin/usage" ? "GET" : "POST",
      headers: { "X-Frostfire-Device": "1", ...headers },
      redirect: "error", mode: "same-origin", credentials: "same-origin",
      cache: "no-store",
      // Resume can be the first request after the free Render instance sleeps.
      signal: signal || AbortSignal.timeout(path === "/owner/device/resume" ? 90_000 : 15_000),
    });
    if (!response.ok) {
      const failure = new Error("浏览器验证失败。");
      failure.status = response.status;
      throw failure;
    }
    return response;
  }

  let revoking;
  async function revoke() {
    if (revoking) return revoking;
    // Block auto-login synchronously, including after a failed network call.
    try { mark("revoking"); } catch { try { mark(null); } catch {} }
    revoking = request("/owner/device/revoke").then(response => {
      if (response.status !== 204) throw new Error("服务器尚未确认取消信任。");
      if (hint() === "revoking") mark(null);
    }).finally(() => { revoking = null; });
    return revoking;
  }
  async function bind(bearer, token) {
    if (!enabled || !bearer || !token || revoking) throw new Error("无法绑定此浏览器。");
    if (hint() === "revoking") await revoke();
    // Test storage before accepting a persistent grant.
    mark("binding");
    try {
      const result = await request("/owner/device/bind", {
        Authorization: "Bearer " + bearer, "X-Admin-Token": token,
      });
      if (result.status !== 204 || hint() !== "binding") throw new Error("绑定已取消。");
      mark("trusted");
    } catch (error) {
      if (hint() === "binding") mark(null);
      throw error;
    }
  }
  async function resume() {
    if (hint() !== "trusted") return null;
    try {
      const result = await (await request("/owner/device/resume")).json();
      if (hint() !== "trusted") return null;
      if (result?.owner_usage !== true || !result.user?.id || !result.access_token) {
        mark(null);
        throw new Error("设备验证结果不完整。");
      }
      return result;
    } catch (error) {
      if ([401, 403, 404, 503].includes(error.status) && hint() === "trusted") mark(null);
      throw error;
    }
  }
  function usage(bearer, signal) {
    if (!bearer || hint() !== "trusted") throw new Error("此浏览器尚未通过验证。");
    return request("/admin/usage", { Authorization: "Bearer " + bearer }, signal);
  }
  return { enabled, hint, bind, resume, revoke, usage };
}
