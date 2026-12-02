import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { CAPTION_FADE_MS, UI_FONT } from "./draw.ts";
import { cameraMoved, frameDrawer, STILL_CAMERA_PX } from "./frames.ts";
import { plan as planOf } from "./plan.ts";
import { frameCount } from "./render.ts";
import { hiddenSteps, outputOf } from "./script.ts";
import type { Recording, Script, Step } from "./types.ts";

/** Actions whose result shows in the video. Other steps get a tile only when they have a caption, except `save`, which shows nothing. */
const SHOWN: Step["action"][] = ["goto", "click", "hover", "drag", "type", "select", "zoom-in", "switch", "press", "scroll"];
const TILES_PER_SHEET = 6;
/** The longer side of a tile: big enough to read a caption and a zoomed-in form. */
const TILE_PX = 640;
const LABEL_PX = 30;
const GAP_PX = 10;

export interface Moment {
  step: number;
  frame: number;
}

/**
 * The frame to check each step the viewer sees by: its last frame, so what it did is on screen, where the camera is still,
 * no screens are changing and no caption is fading. When the step has no such frame, its stillest one.
 */
export function checkMoments(script: Script, rec: Recording): Moment[] {
  const plan = planOf(script, rec);
  const hidden = hiddenSteps(script);
  const frameMs = 1000 / outputOf(script).fps;
  const last = frameCount(script, rec) - 1;
  const motion = (i: number) => {
    const t = i * frameMs;
    const scene = plan.scene(t);
    if (!("screen" in scene)) return Infinity;
    if (plan.captions.some((c) => t >= c.start && t < c.end && Math.min(t - c.start, c.end - t) < CAPTION_FADE_MS)) return Infinity;
    const { camera, layout } = plan.screens[scene.screen]!;
    return Math.max(cameraMoved(layout, camera(t), camera(t - frameMs)), cameraMoved(layout, camera(t + frameMs), camera(t)));
  };
  return rec.steps.flatMap((log) => {
    const step = script.steps[log.index]!;
    if (hidden.has(log.index) || step.action === "save" || !(step.caption || SHOWN.includes(step.action))) return [];
    const from = Math.min(last, Math.ceil((log.actionAt ?? log.start) / frameMs));
    const to = Math.max(from, Math.min(last, Math.ceil(log.end / frameMs) - 1));
    let stillest = to;
    let least = Infinity;
    for (let i = to; i >= from; i--) {
      const moved = motion(i);
      if (moved < STILL_CAMERA_PX) return [{ step: log.index, frame: i }];
      if (moved < least) [stillest, least] = [i, moved];
    }
    return [{ step: log.index, frame: stillest }];
  });
}

/**
 * Draws the frames of `checkMoments` the way the video shows them, onto JPEGs of up to `TILES_PER_SHEET` tiles in `dir/check`,
 * each labelled with `label(step)` and its time in the video. Returns their paths.
 */
export async function writeCheckSheets(script: Script, rec: Recording, dir: string, label: (step: number) => string) {
  const moments = checkMoments(script, rec);
  const frames = await frameDrawer(script, rec, dir);
  const scale = TILE_PX / Math.max(frames.width, frames.height);
  const tileWidth = Math.round(frames.width * scale);
  const tileHeight = Math.round(frames.height * scale);
  const columns = frames.width >= frames.height ? 2 : 3;
  const frameMs = 1000 / outputOf(script).fps;
  const sheetsDir = join(dir, "check");
  await rm(sheetsDir, { recursive: true, force: true });
  await mkdir(sheetsDir, { recursive: true });
  const paths: string[] = [];
  for (let first = 0; first < moments.length; first += TILES_PER_SHEET) {
    const tiles = moments.slice(first, first + TILES_PER_SHEET);
    const rows = Math.ceil(tiles.length / columns);
    const sheet = createCanvas(columns * (tileWidth + GAP_PX) + GAP_PX, rows * (LABEL_PX + tileHeight + GAP_PX) + GAP_PX);
    const ctx = sheet.getContext("2d");
    ctx.fillStyle = "#18181b";
    ctx.fillRect(0, 0, sheet.width, sheet.height);
    ctx.font = `600 ${LABEL_PX * 0.6}px ${UI_FONT}`;
    ctx.textBaseline = "middle";
    ctx.imageSmoothingQuality = "high";
    for (const [k, { step, frame }] of tiles.entries()) {
      const x = GAP_PX + (k % columns) * (tileWidth + GAP_PX);
      const y = GAP_PX + Math.floor(k / columns) * (LABEL_PX + tileHeight + GAP_PX);
      ctx.fillStyle = "#fff";
      ctx.fillText(`${label(step)} at ${((frame * frameMs) / 1000).toFixed(1)}s`, x, y + LABEL_PX / 2, tileWidth);
      ctx.drawImage(await frames.draw(frame), x, y + LABEL_PX, tileWidth, tileHeight);
    }
    const path = join(sheetsDir, `${paths.length + 1}.jpg`);
    await Bun.write(path, await sheet.encode("jpeg", 85));
    paths.push(path);
  }
  return paths;
}
