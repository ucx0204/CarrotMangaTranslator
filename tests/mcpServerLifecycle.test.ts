import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { it, vi } from "vitest";
import { McpServerLifecycle } from "../src/main/mcp/mcpServerLifecycle";
import { mcpAppEnvironment } from "./mcpAppEnvironment.fixture";

it("exposes page previews only on explicit opt-in when the read-only runtime starts", async () => {
  const profile = await mcpAppEnvironment();
  try {
    const { createMcpRuntime } = await import("../src/main/mcpRuntime");
    const { reserveFreePort } =
      await import("../src/main/ipc/settingsModelTestPort");
    const reports = { reportInfo: vi.fn(), reportError: vi.fn() };
    const disabled = createMcpRuntime({ ...reports, env: {} });
    await disabled.start();
    await disabled.dispose();
    assert.equal(reports.reportInfo.mock.calls.length, 0);
    const token = randomBytes(32).toString("base64url");
    const inventories: string[][] = [];
    for (const images of [false, true]) {
      const port = await reserveFreePort();
      const url = `http://127.0.0.1:${port}/mcp`;
      const runtime = createMcpRuntime({
        ...reports,
        env: {
          CARROT_MCP_ENABLED: "1",
          CARROT_MCP_TOKEN: token,
          CARROT_MCP_PORT: String(port),
          CARROT_MCP_ALLOW_IMAGES: images ? "1" : "0",
        },
      });
      try {
        await Promise.all([runtime.start(), runtime.start()]);
        const status = reports.reportInfo.mock.lastCall?.[1];
        assert.equal(status?.url, url);
        assert.equal(status?.imageTransfer, images);
        const response = await fetch(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/json, text/event-stream",
            "Content-Type": "application/json",
            "MCP-Protocol-Version": "2025-11-25",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        });
        assert.equal(response.status, 200);
        const { tools } = (await response.json()).result;
        const names = tools.map((tool: { name: string }) => tool.name);
        assert.ok(names.includes("carrot_list_works"));
        assert.ok(!names.includes("carrot_update_translations"));
        assert.equal(names.includes("carrot_get_page_preview"), images);
        inventories.push(names.sort());
      } finally {
        await runtime.dispose();
      }
    }
    assert.deepEqual(
      inventories[1],
      [...inventories[0], "carrot_get_page_preview"].sort(),
    );
    assert.equal(reports.reportInfo.mock.calls.length, 2);
    assert.equal(reports.reportError.mock.calls.length, 0);
    assert.ok(!JSON.stringify(reports.reportInfo.mock.calls).includes(token));
  } finally {
    await profile.close();
  }
});

function lease() {
  const calls = { stopped: 0, closed: 0 };
  return {
    calls,
    stopAccepting: () => {
      calls.stopped++;
    },
    close: async () => {
      calls.closed++;
    },
  };
}

it("creates a single lease for concurrent starts and closes it once", async () => {
  const server = lease();
  let starts = 0;
  const lifecycle = new McpServerLifecycle(async () => {
    starts++;
    return server;
  });
  await Promise.all([lifecycle.start(), lifecycle.start()]);
  assert.equal(starts, 1);
  const closing = lifecycle.dispose();
  assert.equal(lifecycle.dispose(), closing);
  await closing;
  assert.equal(server.calls.closed, 1);
});

it("does not start after disposal, including when it was never enabled", async () => {
  let starts = 0;
  const lifecycle = new McpServerLifecycle(async () => {
    starts++;
    return null;
  });
  await lifecycle.dispose();
  await assert.rejects(lifecycle.start());
  assert.equal(starts, 0);
});

it("closes a late listener when shutdown overtakes startup", async () => {
  const server = lease();
  let release!: (value: typeof server) => void;
  const pending = new Promise<typeof server>((resolve) => {
    release = resolve;
  });
  const lifecycle = new McpServerLifecycle(() => pending);
  const starting = lifecycle.start();
  const closing = lifecycle.dispose();
  release(server);
  await Promise.all([starting, closing]);
  assert.equal(server.calls.closed, 1);
  assert.ok(server.calls.stopped > 0);
});

it("reports startup failure to its caller without inventing a cleanup lease", async () => {
  const failure = new Error("listener unavailable");
  const lifecycle = new McpServerLifecycle(async () => {
    throw failure;
  });
  await assert.rejects(lifecycle.start(), (error) => error === failure);
  await lifecycle.dispose();
});

it("preserves close failures on repeated disposal", async () => {
  const failure = new Error("close failed");
  const lifecycle = new McpServerLifecycle(async () => ({
    stopAccepting: () => {},
    close: async () => {
      throw failure;
    },
  }));
  await lifecycle.start();
  const closing = lifecycle.dispose();
  assert.equal(lifecycle.dispose(), closing);
  await assert.rejects(closing, (error) => error === failure);
});

it("closes intake synchronously before asynchronous cleanup", async () => {
  const server = lease();
  const lifecycle = new McpServerLifecycle(async () => server);
  await lifecycle.start();
  lifecycle.stopAccepting();
  assert.equal(server.calls.stopped, 1);
  assert.equal(server.calls.closed, 0);
  await lifecycle.dispose();
});

it("allows the explicitly disabled factory to start and dispose without resources", async () => {
  const lifecycle = new McpServerLifecycle(async () => null);
  await lifecycle.start();
  await lifecycle.dispose();
});
