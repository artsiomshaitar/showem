import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { ensureTool } from "../src/deps.ts";
import { diagnose, listElements } from "../src/inspect.ts";
import { record, StepError } from "../src/record.ts";
import { resolveScript } from "../src/script.ts";
import { tryScript } from "../src/try.ts";
import type { Script, Step } from "../src/types.ts";

let dir: string;
let browser: Browser;
let page: Page;

const PAGE = `<h1>Projects</h1>
<a href="#pricing">Pricing</a>
<button data-testid="new-project">New project</button>
<button><span>Save changes</span></button>
<button>Save</button>
<button id="publish" disabled>Publish</button>
<label>Email <input type="email" name="email"></label>
<input placeholder="Search projects">
<button class="del" style="display:none">Delete</button><button class="del">Delete</button>
<div style="position:relative"><button id="under">Under</button><div class="overlay" style="position:absolute;inset:0">x</div></div>
<p>Saved 3 projects</p>`;

const scriptOf = (steps: Step[]): Script =>
  resolveScript({ url: "./page.html", viewport: { width: 640, height: 400 }, deviceScaleFactor: 1, steps }, join(dir, "demo.yaml")).script;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "showem-inspect-"));
  await Bun.write(join(dir, "page.html"), PAGE);
  browser = await chromium.launch({ executablePath: await ensureTool("chromium"), headless: true });
  page = await browser.newPage();
  await page.setContent(PAGE);
}, 60_000);

afterAll(async () => {
  await browser.close();
  await rm(dir, { recursive: true, force: true });
});

test("lists the visible elements, each with a selector whose first match is that element", async () => {
  const list = await listElements(page);
  expect(list.split("\n")).toEqual([
    "about:blank",
    "  heading   text=Projects",
    "  link      text=Pricing",
    '  button    [data-testid="new-project"]  "New project"',
    '  button    role=button[name="Save changes"]',
    '  button    text="Save"',
    '  button    #publish  "Publish"  (disabled)',
    '  textbox   role=textbox[name="Email"]',
    '  textbox   role=textbox[name="Search projects"]',
    '  button    role=button[name="Delete"]',
    '  button    #under  "Under"',
  ]);
  // `text=Save` would match the span in "Save changes" first, and the first `.del` is hidden.
  expect(await page.locator('text="Save"').first().innerText()).toBe("Save");
  expect(await page.locator('role=button[name="Delete"]').first().isVisible()).toBe(true);
});

test("lists the start page of a script with no steps", async () => {
  const { failed, elements } = await tryScript(scriptOf([]), join(dir, "empty"), true);
  expect(failed).toBeUndefined();
  expect(elements?.main).toStartWith(`file://${join(dir, "page.html")}\n  heading   text=Projects\n`);
}, 60_000);

test("says why a selector can't be used: nothing matched, hidden, disabled or covered", async () => {
  const click = (target: string): Step => ({ action: "click", target });
  expect(await diagnose(page, click("text=Save chnages"))).toBe(
    [
      "Nothing on the page matches `text=Save chnages`. If it shows up later, add a `wait-for` before this step.",
      "Closest on the page:",
      '  button    role=button[name="Save changes"]',
      '  button    text="Save"',
    ].join("\n"),
  );
  expect(await diagnose(page, click("text=Saved 4 projects"))).toContain("Closest on the page:\n  text      text=Saved 3 projects\n");
  expect(await diagnose(page, click("#publish"))).toBe("`#publish` matches one element, but it is disabled.");
  expect(await diagnose(page, click("button.del"))).toBe(
    "`button.del` matches 2 elements, and showem uses the first, but it is hidden. 1 of them is visible: `button.del >> visible=true` picks the first that is.",
  );
  expect(await diagnose(page, click("#under"))).toBe('`#under` matches one element, but it is under `div.overlay` ("x"), which covers it.');
  expect(await diagnose(page, click("text=Pricing"))).toBeUndefined();
  expect(await diagnose(page, { action: "drag", target: "text=Pricing", to: "#nowhere" })).toStartWith("Nothing on the page matches `#nowhere`.");
  expect(await diagnose(page, { action: "press", key: "Enter" })).toBeUndefined();
});

test("try says what was wrong with a failed step's element, and lists the page where it stopped", async () => {
  const { failed, elements } = await tryScript(scriptOf([{ action: "wait-for", target: "button.del", timeoutMs: 200 }]), join(dir, "try"), true);
  expect(failed?.diagnosis).toStartWith("`button.del` matches 2 elements");
  expect(elements?.main).toContain("  link      text=Pricing");
}, 60_000);

test("a failed recording step carries the same diagnosis", async () => {
  const error = await record(scriptOf([{ action: "wait-for", target: "#publsh", timeoutMs: 200 }]), join(dir, "rec")).catch((e) => e);
  expect(error).toBeInstanceOf(StepError);
  expect(error.diagnosis).toContain("Closest on the page:\n  button    #publish");
}, 60_000);
