/**
 * Zero-dependency Node.js 22+ Chrome DevTools Protocol (CDP) client & launcher.
 * Mirrors `tools/video/flow-music-mcp/drivers/chrome-cdp-driver.mjs` and adds
 * DOM file upload (`DOM.setFileInputFiles`), keyboard/text input, and screenshot
 * helpers needed for YouTube Studio automation.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { resolveChromeBinary, resolveChromeProfileDir, resolveRuntimeHome, sanitizeProfileName } from "./config.mjs";

export function sleep(ms, signal = null) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Operation cancelled."));
      return;
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Operation cancelled."));
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function allocateFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      server.close(() => resolve(addr.port));
    });
  });
}

export class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
  }

  async connect(timeoutMs = 15_000) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {
          // ignore
        }
        reject(new Error(`Timed out connecting to CDP endpoint ${this.wsUrl}`));
      }, timeoutMs);

      ws.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener("error", (ev) => {
        clearTimeout(timer);
        reject(new Error(`CDP WebSocket error: ${ev?.message || "connection failed"}`));
      });
      ws.addEventListener("message", (ev) => {
        try {
          const msg = JSON.parse(String(ev.data));
          if (msg.method === "Page.javascriptDialogOpening") {
            // Auto-accept beforeunload / confirm prompts so Page.navigate never hangs
            this.send("Page.handleJavaScriptDialog", { accept: true }).catch(() => {});
            return;
          }
          if (msg.id && this.pending.has(msg.id)) {
            const { resolve: res, reject: rej } = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            if (msg.error) {
              rej(new Error(msg.error.message || JSON.stringify(msg.error)));
            } else {
              res(msg.result);
            }
          }
        } catch {
          // ignore non-JSON frame
        }
      });
      ws.addEventListener("close", () => {
        for (const [, { reject: rej }] of this.pending) {
          rej(new Error("CDP connection closed before response arrived."));
        }
        this.pending.clear();
      });
    });
  }

  send(method, params = {}, timeoutMs = 120_000) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("CDP WebSocket is not open."));
    }
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP call "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression, { timeoutMs = 60_000, returnByValue = true } = {}) {
    const res = await this.send(
      "Runtime.evaluate",
      {
        expression,
        awaitPromise: true,
        returnByValue,
      },
      timeoutMs,
    );
    if (res?.exceptionDetails) {
      const msg =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        "JavaScript evaluation failed";
      throw new Error(msg);
    }
    return returnByValue ? res?.result?.value : res?.result;
  }

  /**
   * Assigns one or more local files to an `<input type="file">` element located
   * by a JS expression (works even inside deeply nested Shadow DOM).
   */
  async setFileInputFilesByExpr(findElementExpr, filePaths, { timeoutMs = 30_000 } = {}) {
    const resolved = (Array.isArray(filePaths) ? filePaths : [filePaths]).map((p) => path.resolve(String(p)));
    for (const file of resolved) {
      if (!fs.existsSync(file)) {
        throw new Error(`Upload file does not exist: ${file}`);
      }
    }
    const remoteObj = await this.evaluate(findElementExpr, { timeoutMs, returnByValue: false });
    if (!remoteObj?.objectId) {
      throw new Error("Target <input type='file'> element not found for DOM.setFileInputFiles.");
    }
    try {
      await this.send("DOM.enable");
      await this.send("DOM.setFileInputFiles", {
        objectId: remoteObj.objectId,
        files: resolved,
      });
    } finally {
      await this.send("Runtime.releaseObject", { objectId: remoteObj.objectId }).catch(() => {});
    }
    return resolved;
  }

  async insertText(text) {
    await this.send("Input.insertText", { text: String(text) });
  }

  async pressKey(key, { code = key, windowsVirtualKeyCode = 0, modifiers = 0 } = {}) {
    await this.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key,
      code,
      windowsVirtualKeyCode,
      modifiers,
    });
    await this.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key,
      code,
      windowsVirtualKeyCode,
      modifiers,
    });
  }

  async selectAllAndClear() {
    const mod = process.platform === "darwin" ? 4 : 2; // Meta or Ctrl
    await this.pressKey("a", { code: "KeyA", windowsVirtualKeyCode: 65, modifiers: mod });
    await sleep(60);
    await this.pressKey("Backspace", { code: "Backspace", windowsVirtualKeyCode: 8 });
    await sleep(60);
  }

  async clickPoint(x, y) {
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x,
      y,
      button: "none",
      clickCount: 0,
    });
    await this.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button: "left",
      clickCount: 1,
    });
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x,
      y,
      button: "left",
      clickCount: 1,
    });
  }

  async navigate(url, { waitMs = 1800, signal = null } = {}) {
    await this.send("Page.navigate", { url });
    await sleep(400, signal);
    for (let i = 0; i < 60; i += 1) {
      const state = await this.evaluate("({ href: location.href, ready: document.readyState })").catch(() => null);
      if (state?.href && String(state.href).startsWith("http") && state.ready === "complete") {
        break;
      }
      await sleep(250, signal);
    }
    if (waitMs > 0) await sleep(waitMs, signal);
  }

  async captureScreenshot(outputPath) {
    const res = await this.send("Page.captureScreenshot", { format: "png" });
    if (!res?.data) throw new Error("Page.captureScreenshot returned empty data.");
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, Buffer.from(res.data, "base64"));
    return outputPath;
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
  }
}

/**
 * Spawns an isolated Chrome window on an ephemeral loopback CDP port (or attaches
 * to an existing `--remote-debugging-port` if `attachPort` is specified).
 */
export async function withChromeCdpSession(
  {
    profile = "default",
    runtimeHome = resolveRuntimeHome(),
    chromeBin = resolveChromeBinary(),
    headless = false,
    navigateUrl = "https://studio.youtube.com",
    attachPort = null,
    keepOpen = false,
    signal = null,
  } = {},
  fn,
) {
  let proc = null;
  let port = attachPort ? Number(attachPort) : null;
  let stderr = "";
  const targetProfile = sanitizeProfileName(profile);

  if (!port) {
    if (!chromeBin) {
      throw new Error("Chrome binary not found. Install Google Chrome or set MOKAAIR_CHROME_BIN.");
    }
    const userDataDir = resolveChromeProfileDir(runtimeHome, targetProfile);
    fs.mkdirSync(userDataDir, { recursive: true });
    port = await allocateFreePort();

    const args = [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-timer-throttling",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      ...(headless ? ["--headless=new"] : ["--window-size=1366,900"]),
      navigateUrl,
    ];

    proc = spawn(chromeBin, args, {
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: headless,
    });
    proc.stderr?.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
  }

  const killProc = () => {
    if (!proc || keepOpen) return;
    try {
      proc.kill("SIGTERM");
    } catch {
      // ignore
    }
  };
  const onAbort = () => killProc();
  if (signal) signal.addEventListener("abort", onAbort, { once: true });

  try {
    const deadline = Date.now() + 25_000;
    let target = null;
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new Error("Cancelled waiting for Chrome CDP.");
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/list`);
        if (res.ok) {
          const targets = await res.json();
          target =
            targets.find((t) => t.type === "page" && String(t.url || "").includes("studio.youtube.com")) ||
            targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
          if (target?.webSocketDebuggerUrl) break;
        }
      } catch {
        // still starting
      }
      await sleep(300, signal);
    }

    if (!target?.webSocketDebuggerUrl) {
      throw new Error(
        `Chrome CDP did not become ready on port ${port}. Ensure no other Chrome window is using profile "${targetProfile}". ${stderr.slice(0, 240)}`,
      );
    }

    const cdp = new CdpClient(target.webSocketDebuggerUrl);
    await cdp.connect();
    try {
      await cdp.send("Page.enable");
      await cdp.send("Runtime.enable");
      await cdp.send("DOM.enable");
      await cdp.send("Page.handleJavaScriptDialog", { accept: true }).catch(() => {});
      if (!String(target.url || "").startsWith(navigateUrl)) {
        await cdp.navigate(navigateUrl, { waitMs: 1800, signal });
      } else {
        for (let i = 0; i < 60; i += 1) {
          const st = await cdp.evaluate("({ href: location.href, ready: document.readyState })").catch(() => null);
          if (st?.href && String(st.href).startsWith("http") && st.ready === "complete") break;
          await sleep(250, signal);
        }
        await sleep(1500, signal);
      }
      return await fn(cdp, { profile: targetProfile, port });
    } finally {
      cdp.close();
    }
  } finally {
    if (signal) signal.removeEventListener("abort", onAbort);
    if (proc && !keepOpen) {
      const exited =
        proc.exitCode !== null || proc.killed
          ? Promise.resolve()
          : new Promise((resolve) => {
              proc.once("exit", resolve);
              killProc();
              setTimeout(() => {
                try {
                  proc.kill("SIGKILL");
                } catch {
                  // ignore
                }
                resolve();
              }, 3000);
            });
      await exited;
    }
  }
}
