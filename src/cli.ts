#!/usr/bin/env bun
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { version } from "../package.json";
import { completion, isShell, SHELLS } from "./completion.ts";
import { ensureTool } from "./deps.ts";
import { actionDocs, configDocs, overview } from "./docs.ts";
import { configJsonSchema, loadScript, scriptJsonSchema } from "./format.ts";
import { BUILD_ROOT, buildDir, initProject, runBefore } from "./project.ts";
import { record, STEP_TIMEOUT_MS, StepError } from "./record.ts";
import { render } from "./render.ts";
import { RENDER_WORKER_COMMAND, runRenderWorker } from "./render-worker.ts";
import { envOf, screensOf, withEnv } from "./script.ts";
import { writeCheckSheets } from "./sheet.ts";
import { tryScript } from "./try.ts";
import { describeVoice, pruneVoiceCache, speaker } from "./voice.ts";
import type { Recording } from "./types.ts";

const USAGE = `Usage: showem <command> <script> [--out <video.mp4>]

<script> is a .yaml or .json file, or - to read the script from stdin.
--out sets where the video goes (run, record, render, try, inspect), instead of the script's output.path.
The recording is kept in the system's temp folder under the video's path, so render needs the same --out as run.

In a project with .showem/ (see init), scripts use the settings in .showem/config.yaml,
and videos go to .showem/videos/ by default (output.dir changes it). ~/.showem/config.yaml sets them for every project.

Commands:
  check    Check the script for mistakes without running anything
  try      Run the steps in a headless browser at full speed, without recording, skipping \`wait\` steps.
           Stops at the first step that fails and saves a screenshot of each screen
  inspect  Run the steps like try, then list what's on each screen: the visible buttons, links, fields
           and headings, each with a selector that picks it. With \`steps: []\`, lists the start page
  run      Record the script in a headless browser, then render the video
  record   Only record (raw frames and event log)
  render   Only render, from an earlier recording
  init     Create .showem/ in the current folder, with a config.yaml to fill in
  clean    Delete every recording kept for render, to free up space
  docs     Print the script format. \`showem docs <action>\` prints one action's fields, \`showem docs config\` the project config
  schema   Print the script format as JSON Schema, for editors. \`showem schema config\` prints the project config's
  setup    Download the browser and ffmpeg into ~/.showem now, instead of on first use
  completion zsh|bash
           Print the shell script for tab completion

-v, --version prints the version. -h, --help prints this help.`;

const COMMANDS = ["check", "try", "inspect", "run", "record", "render", "docs", "schema", "setup"] as const;
type Command = (typeof COMMANDS)[number];
const isCommand = (value: string | undefined): value is Command => COMMANDS.includes(value as Command);

const args = Bun.argv.slice(2);
const outAt = args.indexOf("--out");
const [, out] = outAt === -1 ? [] : args.splice(outAt, 2);
if (outAt !== -1 && !out) {
  console.error(USAGE);
  process.exit(1);
}
const [command, scriptArg] = args;
if (command === RENDER_WORKER_COMMAND) {
  await runRenderWorker(scriptArg);
  process.exit(0);
}
if (args.includes("--help") || args.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
if (command === "docs") {
  try {
    console.log(scriptArg === "config" ? configDocs() : scriptArg ? actionDocs(scriptArg) : overview());
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
  process.exit(0);
}
if (command === "completion") {
  if (!isShell(scriptArg)) {
    console.error(`Usage: showem completion ${SHELLS.join("|")}`);
    process.exit(1);
  }
  process.stdout.write(completion(scriptArg, [...COMMANDS, "init", "clean", "completion"]));
  process.exit(0);
}
if (command === "--version" || command === "-v") {
  console.log(version);
  process.exit(0);
}
if (command === "setup") {
  await ensureTool("chromium");
  await ensureTool("ffmpeg");
  console.log("Ready.");
  process.exit(0);
}
if (command === "init") {
  try {
    await initProject(process.cwd());
    console.log("Created .showem/config.yaml. Put secrets in .showem/.env, which git ignores.");
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
  process.exit(0);
}
if (command === "clean") {
  await rm(BUILD_ROOT, { recursive: true, force: true });
  console.log(`Deleted ${BUILD_ROOT}`);
  process.exit(0);
}
if (command === "schema") {
  console.log(JSON.stringify(scriptArg === "config" ? configJsonSchema() : scriptJsonSchema(), null, 2));
  process.exit(0);
}
if (!isCommand(command) || !scriptArg) {
  console.error(USAGE);
  process.exit(1);
}

const loaded = await loadScript(scriptArg, command === "check" || command === "run" || command === "record");
const { problems } = loaded;
if (!("script" in loaded)) {
  const docs = problems.some((p) => / step \d+ \(/.test(p)) ? "\nRun `showem docs <action>` for an action's fields and an example." : "";
  (command === "check" ? console.log : console.error)(problems.join("\n") + docs);
  process.exit(1);
}
const { script, stepAt, apiKey } = loaded;
let env = loaded.env;
const used = envOf(script);
/** One line for each variable the script uses that has no value. */
const unset = () => used.filter((name) => !env[name]).map((name) => `${name} isn't set, and the script uses \${{ env.${name} }}. Add it to .showem/.env or the environment, or have "before" write it to $SHOWEM_ENV.`);
/** The text without the variables' values and the voice's key, which can be passwords or tokens. */
const mask = (text: string) => [...used.map((name) => env[name]), apiKey].reduce<string>((masked, value) => (value ? masked.replaceAll(value, "***") : masked), text);
if (command === "check") {
  // With a `before`, a variable may only get its value when that runs.
  const missing = loaded.before ? [] : unset();
  if (missing.length) {
    console.log(missing.join("\n"));
    process.exit(1);
  }
  if (script.voice) console.log(describeVoice(script.voice));
  console.log("OK");
  process.exit(0);
}
const outPath = out ? resolve(out) : loaded.outPath;
const workDir = buildDir(outPath);

if (loaded.before && command !== "render") {
  const { code, output, vars } = await runBefore(loaded.before, env);
  env = { ...env, ...vars };
  if (code) {
    console.error(`"before" in .showem/config.yaml failed with exit code ${code}, so showem stopped before opening the browser.${output ? ` It printed:\n${mask(output)}` : ""}`);
    process.exit(1);
  }
  console.error(`Ran "before" from .showem/config.yaml`);
}
const missing = command === "render" ? [] : unset();
if (missing.length) {
  console.error(missing.join("\n"));
  process.exit(1);
}

try {
  if (command === "try" || command === "inspect") await tryAndReport(command);
  else await recordAndRender();
} catch (error) {
  console.error(error instanceof StepError ? stepFailure(error.step, error.message, error.diagnosis) : mask((error as Error).message));
  process.exit(1);
}

/** A failed step's line: where, what went wrong, `hint` on what to do, and what was wrong with its element. */
function stepFailure(step: number, message: string, diagnosis?: string, hint = "") {
  return `${stepAt(step)}: ${mask(message)}${timeoutHint(message, diagnosis)}${hint}${diagnosis ? `\n${mask(diagnosis)}` : ""}`;
}

/** With a diagnosis, which says what was wrong with the element, only the hint about slow apps. */
function timeoutHint(message: string, diagnosis?: string) {
  if (!/Timeout \d+ms exceeded/.test(message)) return "";
  if (message.startsWith("page.goto")) return " The page didn't finish loading in time.";
  const slow = message.includes(`Timeout ${STEP_TIMEOUT_MS}ms`) ? " If the app is only slow there, wait for it with a `wait-for` that has a longer `timeout-ms`." : "";
  if (diagnosis) return slow;
  return ` Nothing matched in time: check the selector, or add a \`wait-for\` before it.${slow}`;
}

async function tryAndReport(command: "try" | "inspect") {
  const { failed, shots, elements } = await tryScript(withEnv(script, env), workDir, command === "inspect");
  const list = Object.entries(shots).map(([name, path]) => `  ${name}: ${path}`).join("\n");
  if (failed) {
    const wait = failed.afterWait ? ` ${command} skips \`wait\` steps. If the one before this step waits for the app, replace it with a \`wait-for\` on what the app shows when it's ready.` : "";
    console.error(`${stepFailure(failed.step, failed.message, failed.diagnosis, wait)}\nThe screens when it stopped:\n${list}`);
  }
  if (elements) console.log(mask(Object.entries(elements).map(([name, text]) => `${name}: ${text}`).join("\n\n")));
  else if (!failed) console.log(`OK, ran ${script.steps.length} steps. The screens at the end:\n${list}`);
  if (failed) process.exit(1);
}

async function recordAndRender() {
  let rec: Recording;
  if (command === "render") {
    const saved = Bun.file(join(workDir, "recording.json"));
    if (!(await saved.exists())) throw new Error(`There's no recording for ${outPath} yet. Record it with \`showem run\`, with the same script name or --out.`);
    rec = await saved.json();
  } else {
    console.error(`Recording ${Object.values(screensOf(script)).map((s) => s.url).join(", ")}`);
    if (script.voice) {
      console.error(describeVoice(script.voice));
      await pruneVoiceCache();
    }
    // A stand-in for the voice API, to test scripts and the skill without paying. Its clips are cached apart from real ones.
    // Only when running from source: scripts/build.ts replaces it with undefined in release binaries.
    const fakeApi = process.env.SHOWEM_VOICE_API;
    const speak = script.voice && (fakeApi ? speaker(script.voice, apiKey, join(BUILD_ROOT, "fake-voice"), fakeApi) : speaker(script.voice, apiKey));
    rec = await record(script, workDir, speak, env);
    console.error(`Recorded ${(rec.duration / 1000).toFixed(1)}s, ${Object.values(rec.screens).reduce((n, s) => n + s.frames.length, 0)} frames`);
    for (const stall of rec.stalls ?? []) {
      console.error(`${stepAt(stall.step)}: the browser stopped drawing for ${stall.ms} ms at ${(stall.t / 1000).toFixed(1)}s, so the video jumps there. If the page isn't busy there on every run, record again.`);
    }
  }

  if (command !== "record") {
    let shown = -1;
    await render(script, rec, workDir, outPath, (done, total) => {
      const pct = Math.floor((done / total) * 10) * 10;
      if (pct > shown) console.error(`Rendering ${pct}%`);
      shown = pct;
    });
    const sheets = await writeCheckSheets(script, rec, workDir, stepAt);
    if (sheets.length) console.error(`Check the video with these images, one frame per step as the video shows it: ${sheets.join(" ")}`);
    console.log(outPath);
  }
}
