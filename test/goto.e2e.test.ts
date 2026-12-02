import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toolPath } from "../src/deps.ts";
import { record } from "../src/record.ts";
import { render } from "../src/render.ts";
import { readingMs } from "../src/script.ts";
import type { Recording, Script, Step } from "../src/types.ts";

const LOAD_MS = 1200;
const SPINNER_MS = 700;
const FPS = 30;
const COLORS = { green: [0, 255, 0], blue: [0, 0, 255], yellow: [255, 255, 0], red: [255, 0, 0], magenta: [255, 0, 255], white: [255, 255, 255] } as const;

// The old page is green. A slow page says LOADING on red until its late script loads, then shows a magenta spinner
// until it is ready, in the color the URL asks for.
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    const page = (body: string) => new Response(`<style>html, body { height: 100%; margin: 0 }</style>${body}`, { headers: { "content-type": "text/html" } });
    if (url.pathname === "/start") return page(`<body style="background: #0f0">Start</body>`);
    if (url.pathname === "/slow") return page(`<body style="background: #f00">LOADING<script src="/late.js?color=${url.searchParams.get("color")}"></script></body>`);
    await Bun.sleep(LOAD_MS);
    return new Response(
      `document.body.style.background = "#f0f";
       document.body.textContent = "Spinner";
       setTimeout(() => {
         document.body.style.background = "#${url.searchParams.get("color")}";
         document.body.innerHTML = '<p id="ready">Ready</p>';
       }, ${SPINNER_MS});`,
      { headers: { "content-type": "text/javascript" } },
    );
  },
});

let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "showem-goto-"));
});

afterAll(async () => {
  server.stop(true);
  await rm(dir, { recursive: true, force: true });
});

async function recordAndRender(name: string, steps: Step[]) {
  const script: Script = {
    url: `${server.url}start`,
    viewport: { width: 640, height: 360 },
    deviceScaleFactor: 1,
    output: { width: 480, height: 270, fps: FPS, path: join(dir, `${name}.mp4`) },
    style: { motionBlur: 0 },
    steps,
  };
  const work = join(dir, name);
  const started = Date.now();
  const rec = await record(script, work);
  const wallMs = Date.now() - started;
  await render(script, rec, work, script.output!.path!);
  return { rec, wallMs, colors: colorsOf(script.output!.path!) };
}

/** The color at the middle of every frame of the video, as the nearest of `COLORS`. */
function colorsOf(path: string) {
  const out = Bun.spawnSync([
    toolPath("ffmpeg"), "-v", "error", "-i", path,
    "-vf", "crop=8:8:(iw-8)/2:(ih-8)/2,scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
  ]).stdout;
  const colors: (keyof typeof COLORS)[] = [];
  for (let i = 0; i + 2 < out.length; i += 3) {
    const pixel = [out[i]!, out[i + 1]!, out[i + 2]!];
    const distance = (c: readonly number[]) => c.reduce((sum, v, k) => sum + (v - pixel[k]!) ** 2, 0);
    colors.push((Object.keys(COLORS) as (keyof typeof COLORS)[]).reduce((a, b) => (distance(COLORS[a]) <= distance(COLORS[b]) ? a : b)));
  }
  return colors;
}

/** The colors in order, each once per stretch it shows for. */
const runs = (colors: readonly string[]) => colors.filter((c, i) => c !== colors[i - 1]);

test("a goto cuts from the old page straight to the ready one", async () => {
  const caption = "Open the report";
  const { rec, wallMs, colors } = await recordAndRender("cuts", [
    { action: "wait", ms: 300 },
    { action: "goto", url: "/slow?color=00f", caption },
    { action: "wait-for", target: "#ready" },
    { action: "wait-for", target: "#ready", caption: "It's ready" },
    { action: "goto", url: "/slow?color=ff0" },
    { action: "wait-for", target: "#ready" },
    { action: "wait", ms: 300 },
  ]);
  // Never the loading page, the spinner or a blank page in between.
  expect(runs(colors)).toEqual(["green", "blue", "yellow"]);
  const [, first, second] = rec.screens.main!.urls.map((u) => u.t);
  // The old page shows right up to the cut, and the new one from then on.
  const frameMs = 1000 / FPS;
  expect(Math.abs(colors.indexOf("blue") * frameMs - first!)).toBeLessThanOrEqual(frameMs);
  expect(Math.abs(colors.indexOf("yellow") * frameMs - second!)).toBeLessThanOrEqual(frameMs);
  // The caption on the goto is read before the cut.
  expect(first! - rec.steps[1]!.start).toBeGreaterThanOrEqual(readingMs(caption));
  // The wait-for right after the goto is part of the cut; one with a caption shows.
  expect(rec.steps[2]!.end).toBe(rec.steps[2]!.start);
  expect(rec.steps[3]!.end - rec.steps[3]!.start).toBeGreaterThanOrEqual(readingMs("It's ready"));
  // Neither page load is in the video.
  expect(rec.duration).toBeLessThan(wallMs - 2 * (LOAD_MS + SPINNER_MS));
  expect(rec.stalls).toBeUndefined();
}, 60_000);

test("a first goto without a caption opens the video on the ready page", async () => {
  const { rec, wallMs, colors } = await recordAndRender("opens", [
    { action: "goto", url: "/slow?color=00f" },
    { action: "wait-for", target: "#ready" },
    { action: "wait", ms: 300 },
  ]);
  expect(runs(colors)).toEqual(["blue"]);
  expect(rec.screens.main!.urls[1]!.t).toBe(0);
  expect(rec.duration).toBeLessThan(wallMs - (LOAD_MS + SPINNER_MS));
}, 60_000);
