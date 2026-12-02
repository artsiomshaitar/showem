import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { PHONE_VIEWPORT } from "./device.ts";
import { clamp } from "./geometry.ts";
import { didYouMean } from "./schema.ts";
import { type FrameKind, type Script, type Size, type Step } from "./types.ts";

export const DEFAULT_VIEWPORT: Size = { width: 1440, height: 900 };
export const DEFAULT_FRAME: FrameKind = "browser-safari";
const SINGLE_SCREEN = "main";
const VAR = /\$\{(\w+)\}/g;
/** `${{ env.NAME }}`, GitHub Actions style. */
export const ENV_REF = /\$\{\{\s*env\.(\w+)\s*\}\}/;
const ENV = new RegExp(ENV_REF, "g");
/** A URL that isn't a file path: it has a scheme, or starts with a variable that holds the address. */
const FULL_URL = /^([a-z][a-z0-9+.-]*:|\$\{\{)/i;
/** Step options that only change how the video looks, not what the browser does. */
const VISUAL_OPTIONS = ["caption", "zoom", "scale", "transition"] as const;

export interface Screen {
  url: string;
  frame: FrameKind;
  viewport: Size;
}

export const isPhone = (frame: FrameKind) => frame.startsWith("mobile-");

/** Every screen with its defaults filled in. A script without `screens` has one screen. */
export function screensOf(script: Script): Record<string, Screen> {
  const options = script.screens ?? { [SINGLE_SCREEN]: { url: script.url ?? "" } };
  return Object.fromEntries(
    Object.entries(options).map(([name, o]) => {
      const frame = o.frame ?? DEFAULT_FRAME;
      const viewport = isPhone(frame) ? PHONE_VIEWPORT : (o.viewport ?? script.viewport ?? DEFAULT_VIEWPORT);
      return [name, { url: o.url, frame, viewport }];
    }),
  );
}

/** Replaces each `${name}` in `text` with its saved value. */
export function fillVars(text: string, vars: Readonly<Record<string, string>>) {
  return text.replace(VAR, (_, name: string) => {
    const value = vars[name];
    if (value === undefined) throw new Error(`\${${name}} is used before a save step stores it`);
    return value;
  });
}

/** The variables `value` names with `${{ env.NAME }}`, anywhere in it. */
export const envNames = (value: unknown) => [...new Set([...JSON.stringify(value ?? "").matchAll(ENV)].map((m) => m[1]!))];

/** Replaces each `${{ env.NAME }}` in `text` with its value. */
export const fillEnv = (text: string, env: Readonly<Record<string, string | undefined>>) => text.replace(ENV, (_, name: string) => env[name] ?? "");

/** The parts of a script the browser gets, where `${{ env.NAME }}` works: the starting URLs and the steps. */
const envParts = ({ url, screens, steps }: Script) => ({ url, screens, steps });

/** The variables a script uses. */
export const envOf = (script: Script) => envNames(envParts(script));

/**
 * The script for the browser, with `${{ env.NAME }}` filled in. The script as written is the one that's kept and compared
 * (`recordingKey`), so a value that changes every run, like a sign-in token, doesn't ask for a new recording.
 */
export function withEnv(script: Script, env: Readonly<Record<string, string | undefined>>): Script {
  return { ...script, ...JSON.parse(JSON.stringify(envParts(script)), (_, value) => (typeof value === "string" ? fillEnv(value, env) : value)) };
}

/** The step with `${name}` filled in, in every text field. */
export function fillStep(step: Step, vars: Readonly<Record<string, string>>): Step {
  return JSON.parse(JSON.stringify(step), (key, value) => (typeof value === "string" && key !== "action" ? fillVars(value, vars) : value));
}

export interface Problem {
  /** Index of the step it is about, if any. */
  step?: number;
  message: string;
}

/** Mistakes the format alone can't catch: unknown screens, unpaired pauses, values used before they are saved, options on steps that aren't shown. */
export function checkScript(script: Script): Problem[] {
  const problems: Problem[] = [];
  if (!script.screens && !script.url) problems.push({ message: "the script needs `url` (one page) or `screens`" });
  if (script.screens && !Object.keys(script.screens).length) problems.push({ message: "`screens` is empty. Add at least one screen, or use `url` instead" });
  const screens = Object.keys(script.screens ?? {});
  for (const { url } of Object.values(script.screens ?? { main: { url: script.url ?? "" } })) {
    if (envNames(url).length && !FULL_URL.test(url)) problems.push({ message: `"${url}" must be a full address to use \${{ env.NAME }}, like http://localhost:3000/${url}, or start with the variable` });
  }
  const saved = new Set<string>();
  const frames = Object.fromEntries(Object.entries(screensOf(script)).map(([name, s]) => [name, s.frame]));
  let screen = Object.keys(frames)[0];
  let pausedAt: number | undefined;
  script.steps.forEach((step, i) => {
    const add = (message: string) => problems.push({ step: i, message });
    if (step.action === "pause-recording" && pausedAt !== undefined) add(`recording is already paused at step ${pausedAt + 1}. Add \`- action: resume-recording\` before this step, or remove it`);
    if (step.action === "resume-recording" && pausedAt === undefined) add("recording is not paused here. Remove this step, or add `- action: pause-recording` before it");
    if (step.action === "pause-recording") pausedAt ??= i;
    if (step.action === "resume-recording") pausedAt = undefined;
    // `screen` is missing on a step that failed its field check; that step already has its own error.
    if (step.action === "switch" && script.screens && step.screen !== undefined && !screens.includes(step.screen)) add(`there is no screen "${step.screen}". ${didYouMean(step.screen, screens)}`);
    if (step.action === "switch" && !script.screens) add("`switch` needs `screens` at the top of the script");
    if (step.action === "switch" && step.screen in frames) screen = step.screen;
    if (step.action === "drag" && screen && isPhone(frames[screen]!)) add("`drag` doesn't work on phone screens yet. Use it on a browser screen");
    if ("keepInView" in step && step.keepInView && step.action !== "zoom-in" && !step.zoom) add("`keep-in-view` only works with `zoom`. Add `zoom: true`, or remove it");
    for (const [, name] of JSON.stringify(step).matchAll(VAR)) {
      if (name && !saved.has(name)) add(`"\${${name}}" is used before it's saved. Add a \`save\` step with \`as: ${name}\` before this step`);
    }
    if (step.action === "save") saved.add(step.as);
    if (step.caption && envNames(step.caption).length) add("a caption can't use `${{ env.NAME }}`: captions are drawn when rendering, which doesn't read variables. Write the text itself");
  });
  if (pausedAt !== undefined) {
    problems.push({ step: pausedAt, message: "pause-recording is never resumed. Add `- action: resume-recording` where the video should continue" });
  } else {
    for (const i of hiddenSteps(script)) {
      const { action } = script.steps[i]!;
      if (action === "zoom-in" || action === "zoom-out") {
        problems.push({ step: i, message: `this step runs while recording is paused, so the ${action} is never shown. Remove it` });
        continue;
      }
      const options = VISUAL_OPTIONS.filter((key) => (script.steps[i] as unknown as Record<string, unknown>)[key] !== undefined);
      if (!options.length) continue;
      const fields = options.map((key) => `\`${key}\``).join(" and ");
      problems.push({ step: i, message: `this step runs while recording is paused, so its ${fields} ${options.length > 1 ? "are" : "is"} never shown. Remove ${options.length > 1 ? "them" : "it"}` });
    }
  }
  return problems.sort((a, b) => (a.step ?? -1) - (b.step ?? -1));
}

/** A stretch of steps between `pause-recording` and `resume-recording`. */
export interface Pause {
  /** Indexes of the pause-recording and resume-recording steps. */
  start: number;
  end: number;
  /** The screen on camera when recording pauses, and the one when it resumes. */
  from: string;
  to: string;
  /** Whether nothing was shown before the pause, so the video starts on `to`. */
  atStart: boolean;
  /** Set when the video changes screens on resume (never at the start): the last switch while paused, whose transition and caption are used then. */
  switchStep?: number;
}

/** Every paused stretch in a script that passed `checkScript`. */
export function pausesOf(script: Script): Pause[] {
  let screen = Object.keys(screensOf(script))[0]!;
  let shown = false;
  let open: Omit<Pause, "end" | "to"> | undefined;
  const pauses: Pause[] = [];
  script.steps.forEach((step, i) => {
    if (step.action === "switch") screen = step.screen;
    if (step.action === "pause-recording") {
      open = { start: i, from: screen, atStart: !shown };
    } else if (step.action === "resume-recording" && open) {
      const changesScreen = !open.atStart && screen !== open.from;
      pauses.push({ ...open, end: i, to: screen, switchStep: changesScreen ? open.switchStep : undefined });
      open = undefined;
    } else if (open) {
      if (step.action === "switch") open.switchStep = i;
    } else {
      shown = true;
    }
  });
  return pauses;
}

/** Steps that don't appear in the video, so their visual options are not used. */
export function hiddenSteps(script: Script): Set<number> {
  const hidden = new Set<number>();
  for (const pause of pausesOf(script)) {
    for (let i = pause.start; i <= pause.end; i++) if (i !== pause.switchStep) hidden.add(i);
  }
  return hidden;
}

export const DEFAULT_ZOOM = 1.8;
const DEFAULT_HOLD_MS = 300;

export interface ZoomSpec {
  scale: number;
  holdMs: number;
}

export function outputOf(script: Script) {
  return {
    width: script.output?.width ?? 2560,
    height: script.output?.height ?? 1440,
    fps: script.output?.fps ?? 60,
    bitrate: script.output?.bitrate,
  };
}

export function styleOf(script: Script) {
  const style = script.style ?? {};
  return {
    background: style.background,
    padding: style.padding ?? 0.08,
    radius: style.radius ?? 0.018,
    shadow: clamp(style.shadow ?? 0.6, 0, 1),
    motionBlur: clamp(style.motionBlur ?? 0.5, 0, 1),
    cursorSize: style.cursor?.size ?? 1,
    travelMs: style.cursor?.travelMs ?? 800,
    captionSize: style.captions?.fontSize,
  };
}

export function zoomOf(script: Script, step: Step): ZoomSpec | undefined {
  const zoom = "zoom" in step ? step.zoom : undefined;
  if (!zoom) return undefined;
  return { scale: zoom === true ? (script.zoom ?? DEFAULT_ZOOM) : zoom, holdMs: script.zoomHoldMs ?? DEFAULT_HOLD_MS };
}

function resolveUrl(url: string, baseDir: string) {
  return FULL_URL.test(url) ? url : pathToFileURL(resolve(baseDir, url)).href;
}

/**
 * Resolves the relative paths and starting URLs in a script against the folder the script lives in. A `goto` URL stays
 * as written: it's relative to the page it's opened from. Without `output.path`, the video goes to `videosDir`, or next to the script.
 */
export function resolveScript(script: Script, scriptPath: string, videosDir?: string): { script: Script; outPath: string } {
  const dir = dirname(scriptPath);
  const fromDir = (path: string) => (isAbsolute(path) ? path : resolve(dir, path));
  const resolved: Script = {
    ...script,
    url: script.url && resolveUrl(script.url, dir),
    screens: script.screens && Object.fromEntries(Object.entries(script.screens).map(([name, s]) => [name, { ...s, url: resolveUrl(s.url, dir) }])),
    style: script.style && {
      ...script.style,
      background: script.style.background && fromDir(script.style.background),
    },
  };
  const name = `${basename(scriptPath, extname(scriptPath))}.mp4`;
  const outPath = script.output?.path ? fromDir(script.output.path) : join(videosDir ?? dir, name);
  return { script: resolved, outPath };
}

/** `[excited]`-style audio tags in a caption: the voice performs them, the video never shows them. */
const AUDIO_TAG = /\s*\[[^\]\n]*\]\s*/g;

/** The text without its audio tags. */
export const withoutTags = (text: string) => text.replace(AUDIO_TAG, " ").replace(/ ([.,!?…])/g, "$1").trim();

/** The caption as it appears on screen: with a voice, its brackets are audio tags and don't show. */
export const shownCaption = (script: Script, caption: string) => (script.voice ? withoutTags(caption) : caption);

/** Average adult silent reading speed in English (Brysbaert, 2019). */
const READING_WPM = 238;
/** Time for the eyes to find a caption that just appeared. */
export const NOTICE_MS = 400;

/** A saved value not filled in yet (a paused switch's caption may use one saved later) counts as this many words. */
const VALUE_WORDS = 3;

const wordCount = (text: string) => text.replace(VAR, Array(VALUE_WORDS).fill("x").join(" ")).split(/\s+/).filter(Boolean).length;

/** How long a viewer needs to read a caption. The recording waits this long before the captioned step acts. */
export function readingMs(caption: string) {
  return NOTICE_MS + Math.round((wordCount(caption) / READING_WPM) * 60_000);
}

/**
 * Identifies everything in the steps that changes what gets recorded. Zoom and the switch transition
 * only change the render, so they are left out. Of a caption only its length counts, since the
 * recording waits for it to be read. On `hidden` steps it isn't shown, so it is left out too.
 */
export function stepsKey(steps: readonly Step[], hidden: ReadonlySet<number> = new Set()): string {
  return JSON.stringify(
    steps.map((step, i) => {
      const fields = Object.fromEntries(Object.entries(step).filter(([key]) => !(VISUAL_OPTIONS as readonly string[]).includes(key)));
      const caption = hidden.has(i) ? undefined : step.caption;
      const recorded = { ...fields, ...(typeof caption === "string" ? { captionWords: wordCount(caption) } : {}) };
      return Object.fromEntries(Object.entries(recorded).sort(([a], [b]) => a.localeCompare(b)));
    }),
  );
}

/** Identifies everything that changes what gets recorded: the screens, the steps and, with a voice, every caption's words. */
export function recordingKey(script: Script): string {
  const key: unknown[] = [screensOf(script), JSON.parse(stepsKey(script.steps, hiddenSteps(script)))];
  // A step waits until its caption has been said, so the wording and the voice change the timing.
  if (script.voice) {
    const { apiKey: _, ...voice } = script.voice;
    key.push({ voice, captions: script.steps.map((s) => s.caption ?? null) });
  }
  return JSON.stringify(key);
}
