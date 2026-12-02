import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";

let dir: string;
let out: string;
let err: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "showem-sheet-"));
  await Bun.write(
    join(dir, "page.html"),
    `<style>html, body { height: 100%; margin: 0; background: #fff }</style>
     <button id="red" onclick="document.body.style.background = 'red'">Red</button>`,
  );
  await Bun.write(
    join(dir, "sheet.demo.yaml"),
    `url: ./page.html
viewport: { width: 640, height: 360 }
device-scale-factor: 1
output: { width: 960, height: 540, fps: 30 }
style: { motion-blur: 0 }
steps:
  - action: wait
    ms: 300
  - action: hover
    target: "#red"
  - action: click
    target: "#red"
  - action: press
    key: Shift
  - action: press
    key: Shift
  - action: press
    key: Shift
  - action: press
    key: Shift
  - action: wait
    ms: 300
    caption: Red now
`,
  );
  const proc = Bun.spawnSync(["bun", join(import.meta.dir, "../src/cli.ts"), "run", join(dir, "sheet.demo.yaml"), "--out", join(dir, "sheet.mp4")]);
  out = proc.stdout.toString().trim();
  err = proc.stderr.toString();
}, 60_000);

afterAll(() => rm(dir, { recursive: true, force: true }));

/** The color in the middle of tile `k` of a 2-column sheet of 640x360 tiles. */
async function tileCenter(path: string, k: number) {
  const img = await loadImage(path);
  const ctx = createCanvas(img.width, img.height).getContext("2d");
  ctx.drawImage(img, 0, 0);
  const x = 10 + (k % 2) * 650 + 320;
  const y = 10 + Math.floor(k / 2) * 400 + 30 + 180;
  const [r, g, b] = ctx.getImageData(x, y, 1, 1).data;
  return { r: r!, g: g!, b: b! };
}

test("run prints the check images on one line, and the video last", () => {
  expect(out.split("\n").at(-1)).toBe(join(dir, "sheet.mp4"));
  const line = err.split("\n").find((l) => l.startsWith("Check the video with these images"));
  expect(line).toMatch(/: \S+\/check\/1\.jpg \S+\/check\/2\.jpg$/);
});

test("the check images have a tile for each step that shows something, six to an image, each showing what the step did", async () => {
  const [first, second] = [...err.matchAll(/(\S+\/check\/\d\.jpg)/g)].map((m) => m[1]!);
  // Hover, click, four presses and the captioned wait: two columns, three rows, then one more.
  const sizes = await Promise.all([first, second].map(async (path) => {
    const img = await loadImage(path!);
    return [img.width, img.height];
  }));
  expect(sizes).toEqual([[1310, 1210], [1310, 410]]);
  const hover = await tileCenter(first!, 0);
  expect(hover.r).toBeGreaterThan(230);
  expect(hover.g).toBeGreaterThan(230);
  for (const [path, k] of [[first, 1], [first, 5], [second, 0]] as const) {
    const after = await tileCenter(path!, k);
    expect(after.r).toBeGreaterThan(200);
    expect(after.g).toBeLessThan(60);
  }
  const empty = await tileCenter(second!, 1);
  expect(Math.max(empty.r, empty.g, empty.b)).toBeLessThan(40);
});
