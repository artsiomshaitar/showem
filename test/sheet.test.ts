import { expect, test } from "bun:test";
import { CAPTION_FADE_MS } from "../src/draw.ts";
import { cameraMoved, STILL_CAMERA_PX } from "../src/frames.ts";
import { plan } from "../src/plan.ts";
import { checkMoments } from "../src/sheet.ts";
import type { Recording, Script, StepLog } from "../src/types.ts";
import { makeRecording, makeScript } from "./fixtures.ts";

const FRAME_MS = 1000 / 30;
const output = { fps: 30 };
const log = (index: number, start: number, end: number, extra: Partial<StepLog> = {}): StepLog => ({ index, screen: "main", start, end, ...extra });

/** How far the camera moves into and out of the moment's frame. */
function motionAt(script: Script, rec: Recording, frame: number) {
  const { camera, layout } = plan(script, rec).screens.main!;
  const t = frame * FRAME_MS;
  return Math.max(cameraMoved(layout, camera(t), camera(t - FRAME_MS)), cameraMoved(layout, camera(t + FRAME_MS), camera(t)));
}

test("gives a tile to each step the viewer sees, in script order", () => {
  const script = makeScript({
    output,
    steps: [
      { action: "pause-recording" },
      { action: "goto", url: "https://example.com/form" },
      { action: "resume-recording" },
      { action: "wait", ms: 500, caption: "A form" },
      { action: "wait", ms: 500 },
      { action: "wait-for", target: "#name" },
      { action: "save", as: "id", from: "url" },
      { action: "type", target: "#name", text: "Ada" },
      { action: "zoom-out" },
      { action: "press", key: "Enter" },
    ],
  });
  const rec = makeRecording(script, {
    duration: 5000,
    steps: [log(0, 0, 0), log(1, 0, 0), log(2, 0, 0), log(3, 0, 1000), log(4, 1000, 1500), log(5, 1500, 1600), log(6, 1600, 1600), log(7, 1600, 3000, { actionAt: 1900 }), log(8, 3000, 3100), log(9, 3100, 3500)],
  });
  expect(checkMoments(script, rec).map((m) => m.step)).toEqual([3, 7, 9]);
});

test("takes the step's last frame when the camera is still", () => {
  const script = makeScript({ output, steps: [{ action: "click", target: "#a" }, { action: "click", target: "#b" }] });
  const rec = makeRecording(script, { duration: 3000, steps: [log(0, 0, 1000, { actionAt: 600, point: { x: 100, y: 100 } }), log(1, 1000, 2500, { actionAt: 1800, point: { x: 900, y: 600 } })] });
  expect(checkMoments(script, rec)).toEqual([{ step: 0, frame: 29 }, { step: 1, frame: 74 }]);
});

test("steps back from where the camera starts moving for the next step, staying inside the step", () => {
  const script = makeScript({ output, steps: [{ action: "click", target: "#a" }, { action: "click", target: "#b", zoom: true }] });
  // The second click zooms in from 900 ms before it acts, while the first step is still on.
  const rec = makeRecording(script, {
    duration: 4000,
    steps: [log(0, 0, 1500, { actionAt: 300, point: { x: 100, y: 100 } }), log(1, 1500, 3000, { actionAt: 1800, point: { x: 900, y: 600 } })],
  });
  const [first, second] = checkMoments(script, rec);
  const t = first!.frame * FRAME_MS;
  expect(t).toBeGreaterThanOrEqual(300);
  expect(t).toBeLessThan(900);
  expect(motionAt(script, rec, first!.frame)).toBeLessThan(STILL_CAMERA_PX);
  expect(second!.frame * FRAME_MS).toBeGreaterThanOrEqual(1800);
  expect(second!.frame * FRAME_MS).toBeLessThan(3000);
  expect(motionAt(script, rec, second!.frame)).toBeLessThan(STILL_CAMERA_PX);
  expect(plan(script, rec).screens.main!.camera(second!.frame * FRAME_MS).scale).toBeGreaterThan(1.7);
});

test("leaves out the frames where the step's caption fades out", () => {
  const script = makeScript({ output, steps: [{ action: "wait", ms: 1000, caption: "First" }, { action: "wait", ms: 1000, caption: "Second" }] });
  const rec = makeRecording(script, { duration: 2500, steps: [log(0, 0, 1000), log(1, 1000, 2000)] });
  const [first] = checkMoments(script, rec);
  expect(first!.frame * FRAME_MS).toBeLessThanOrEqual(1000 - CAPTION_FADE_MS);
  expect(first!.frame * FRAME_MS).toBeGreaterThan(1000 - CAPTION_FADE_MS - 2 * FRAME_MS);
});

test("takes the stillest frame of a step that is moving the whole time", () => {
  const script = makeScript({ output, steps: [{ action: "click", target: "#a" }, { action: "click", target: "#b", zoom: true }] });
  // The camera heads for the second click's zoom from 600 ms, through all of the first step.
  const rec = makeRecording(script, {
    duration: 3000,
    steps: [log(0, 900, 1000, { actionAt: 900, point: { x: 100, y: 100 } }), log(1, 1000, 2000, { actionAt: 1500, point: { x: 900, y: 600 } })],
  });
  const [moment] = checkMoments(script, rec);
  const frames = [27, 28, 29];
  expect(frames.every((f) => motionAt(script, rec, f) > STILL_CAMERA_PX)).toBe(true);
  expect(frames).toContain(moment!.frame);
  expect(motionAt(script, rec, moment!.frame)).toBe(Math.min(...frames.map((f) => motionAt(script, rec, f))));
});
