import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertRecordingMatches } from "../src/plan.ts";
import { record } from "../src/record.ts";
import { recordingKey } from "../src/script.ts";
import type { Script } from "../src/types.ts";

test("a recording uses the variables' values in the browser, and still matches the script when they change", async () => {
  const server = Bun.serve({ port: 0, fetch: () => new Response(`<input id="name">`, { headers: { "content-type": "text/html" } }) });
  const dir = await mkdtemp(join(tmpdir(), "showem-env-"));
  try {
    const script: Script = {
      url: `http://localhost:${server.port}/?ticket=\${{ env.TICKET }}`,
      deviceScaleFactor: 1,
      steps: [
        { action: "type", target: "#name", text: "${{ env.NAME }}", zoom: true },
        { action: "pause-recording" },
        { action: "type", target: "#name", text: "${{ env.PASSWORD }}" },
        { action: "resume-recording" },
      ],
    };
    const rec = await record(script, dir, undefined, { TICKET: "first-run", NAME: "Ada L", PASSWORD: "hunter2" });
    expect(rec.screens.main!.urls[0]!.url).toEndWith("?ticket=first-run");
    expect(rec.env).toEqual({ NAME: "xxx x" });
    expect(rec.key).toBe(recordingKey(script));
    assertRecordingMatches(script, rec);
  } finally {
    server.stop(true);
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
