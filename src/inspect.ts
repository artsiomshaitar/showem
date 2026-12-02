import type { Page } from "playwright-core";
import type { Step } from "./types.ts";

/** How many elements `inspect` lists per screen, so a big page stays readable. */
const LIST_LIMIT = 60;
/** How many elements a step that found nothing suggests instead. */
const SUGGESTIONS = 5;
const LABEL_CHARS = 40;
/** How alike a wrong selector and an element have to be for the element to be suggested (0 to 1). */
const MIN_LIKENESS = 0.4;

/** An element `findElements` saw, at the same index in `window.__showemFound`. */
interface Found {
  kind: string;
  tag: string;
  label: string;
  /** Selectors that may pick it, best first. Only one that picks it as its first match is printed. */
  selectors: string[];
  /** What a selector that matched nothing is compared with: its name, id, test id, name and placeholder. */
  keys: string[];
  disabled: boolean;
  checked: boolean;
}

type FoundWindow = { __showemFound: Element[] };

/** The URL and the visible elements a step can use, one per line: kind, a selector that picks it first, label and state. */
export async function listElements(page: Page): Promise<string> {
  const found = await page.evaluate(findElements, false);
  const lines: string[] = [];
  for (const [i, el] of found.slice(0, LIST_LIMIT).entries()) lines.push(...(await line(page, el, i)));
  if (!lines.length) lines.push("  Nothing visible to click, type in or use as a landmark.");
  if (found.length > LIST_LIMIT) lines.push(`  ...and ${found.length - LIST_LIMIT} more, left out.`);
  return [page.url(), ...lines].join("\n");
}

/**
 * Why a failed step couldn't use its element, as the page is now: nothing matched (with look-alikes to use instead),
 * or the first match is hidden, disabled or under another element. Nothing when its elements look usable.
 */
export async function diagnose(page: Page, step: Step): Promise<string | undefined> {
  if (!("target" in step)) return;
  const targets = step.action === "drag" && "to" in step ? [step.target, step.to] : [step.target];
  for (const target of targets) {
    const why = await whyNot(page, target, step.action === "wait-for").catch(() => undefined);
    if (why) return why;
  }
}

async function whyNot(page: Page, target: string, waiting: boolean) {
  const count = await page.locator(target).count();
  const later = waiting ? "give this step a longer `timeout-ms`" : "add a `wait-for` before this step";
  if (!count) return `Nothing on the page matches \`${target}\`. If it shows up later, ${later}.${await closest(page, target)}`;
  const state = await page.locator(target).first().evaluate(stateOf);
  if (!state) return;
  const matches = count === 1 ? `\`${target}\` matches one element, but it` : `\`${target}\` matches ${count} elements, and showem uses the first, but it`;
  if (state !== "is hidden" || count === 1) return `${matches} ${state}.`;
  const visible = await page.locator(`${target} >> visible=true`).count();
  if (!visible) return `${matches} is hidden, and so are the others.`;
  return `${matches} is hidden. ${visible} of them ${visible === 1 ? "is" : "are"} visible: \`${target} >> visible=true\` picks the first that is.`;
}

/** The elements most like what `target` asks for, or a few of what's there when nothing is alike. */
async function closest(page: Page, target: string) {
  const want = wanted(target);
  const found = await page.evaluate(findElements, /text=|has-text|:text/.test(target));
  const scored = found.map((el, i) => ({ el, i, score: Math.max(0, ...el.keys.map((key) => likeness(want, key.toLowerCase()))) }));
  const near = scored.filter((s) => s.score >= MIN_LIKENESS).sort((a, b) => b.score - a.score);
  const shown = (near.length ? near : scored.filter((s) => s.el.kind !== "text")).slice(0, SUGGESTIONS);
  if (!shown.length) return "";
  const lines: string[] = [];
  for (const { el, i } of shown) lines.push(...(await line(page, el, i)));
  if (!lines.length) return "";
  return `\n${near.length ? "Closest on the page:" : "On the page:"}\n${lines.join("\n")}`;
}

/** The words a selector looks for: its quoted strings, the text after `text=`, or its ids, classes and tags. */
function wanted(target: string) {
  const quoted = [...target.matchAll(/"([^"]*)"|'([^']*)'/g)].map((m) => m[1] ?? m[2]);
  if (quoted.length) return quoted.join(" ").toLowerCase();
  const text = target.match(/^text=(.*)$/);
  return (text ? text[1]! : target.replace(/[#.[\]=:>()_-]+/g, " ")).trim().toLowerCase();
}

/** 0 to 1: how much `a` and `b` share, as one inside the other or else as pairs of letters in common. */
function likeness(a: string, b: string) {
  if (!a || !b) return 0;
  if (a.includes(b) || b.includes(a)) return 0.4 + (0.6 * Math.min(a.length, b.length)) / Math.max(a.length, b.length);
  const pairs = (s: string) => Array.from({ length: s.length - 1 }, (_, i) => s.slice(i, i + 2));
  const left = pairs(a);
  const right = pairs(b);
  const total = left.length + right.length;
  if (!left.length || !right.length) return 0;
  let shared = 0;
  for (const pair of left) {
    const at = right.indexOf(pair);
    if (at === -1) continue;
    shared++;
    right.splice(at, 1);
  }
  return (2 * shared) / total;
}

/** The first of the element's selectors whose first match is that element, or its place among the elements with its tag. None when it's no longer on the page. */
async function selectorOf(page: Page, el: Found, i: number) {
  for (const selector of el.selectors) {
    const first = await page
      .locator(selector)
      .evaluateAll((els, i) => els[0] === (window as unknown as FoundWindow).__showemFound[i], i)
      .catch(() => false);
    if (first) return selector;
  }
  const nth = await page
    .locator(el.tag)
    .evaluateAll((els: Element[], i) => els.indexOf((window as unknown as FoundWindow).__showemFound[i]!), i)
    .catch(() => -1);
  return nth === -1 ? undefined : `${el.tag} >> nth=${nth}`;
}

/** The element's line, or none when the page changed and it's gone. */
async function line(page: Page, el: Found, i: number) {
  const selector = await selectorOf(page, el, i);
  if (!selector) return [];
  const label = el.label.length > LABEL_CHARS ? `${el.label.slice(0, LABEL_CHARS - 1)}…` : el.label;
  const state = [el.disabled && "disabled", el.checked && "checked"].filter(Boolean).join(", ");
  return [`  ${el.kind.padEnd(9)} ${selector}${label && !selector.includes(label) ? `  "${label}"` : ""}${state ? `  (${state})` : ""}`];
}

/** Runs in the page: what's wrong with using the element, or null when nothing is. */
function stateOf(el: Element) {
  const box = el.getBoundingClientRect();
  if (!box.width || !box.height || !el.checkVisibility({ visibilityProperty: true })) return "is hidden";
  if (el.matches(":disabled") || el.closest('[aria-disabled="true"]')) return "is disabled";
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return null;
  const top = document.elementFromPoint(x, y);
  if (!top || el.contains(top) || top.contains(el)) return null;
  const name = top.tagName.toLowerCase() + (top.id ? `#${top.id}` : top.classList[0] ? `.${top.classList[0]}` : "");
  const text = (top.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 30);
  return `is under \`${name}\`${text ? ` ("${text}")` : ""}, which covers it`;
}

/**
 * Runs in the page: the visible elements a step can use (and headings, as landmarks), in page order, kept in
 * `window.__showemFound` so their selectors can be checked against them. `withText` adds other elements that hold text.
 */
function findElements(withText: boolean): Found[] {
  const ROLES = ["button", "link", "checkbox", "radio", "switch", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "combobox", "textbox", "searchbox", "slider", "spinbutton", "listbox", "treeitem", "heading"];
  const TAGS = "a[href], button, input:not([type=hidden]), select, textarea, summary, [contenteditable=''], [contenteditable=true], h1, h2, h3, h4, h5, h6";
  const FIELDS = "input, select, textarea";
  const SHORT = 40;
  const TEST_IDS = ["data-testid", "data-test-id", "data-test", "data-cy", "data-qa"];
  const INPUT_ROLES: Record<string, string> = { checkbox: "checkbox", radio: "radio", button: "button", submit: "button", reset: "button", image: "button", range: "slider", number: "spinbutton", search: "searchbox" };
  const clean = (s?: string | null) => (s ?? "").replace(/\s+/g, " ").trim();
  const quote = (s: string) => JSON.stringify(s);
  const textOf = (el: Element) => clean(el instanceof HTMLElement ? el.innerText : el.textContent);
  const roleOf = (el: Element) => {
    const role = el.getAttribute("role")?.split(" ")[0];
    if (role) return role;
    const tag = el.tagName.toLowerCase();
    if (/^h[1-6]$/.test(tag)) return "heading";
    if (tag === "a") return el.hasAttribute("href") ? "link" : "";
    if (tag === "button") return "button";
    if (tag === "textarea") return "textbox";
    if (el instanceof HTMLSelectElement) return el.multiple || el.size > 1 ? "listbox" : "combobox";
    if (el instanceof HTMLInputElement) return INPUT_ROLES[el.type] ?? "textbox";
    return "";
  };
  const nameOf = (el: Element) => {
    const labelledBy = el.getAttribute("aria-labelledby")?.split(" ").map((id) => document.getElementById(id)?.textContent);
    const labels = "labels" in el && el.labels instanceof NodeList ? [...el.labels].map((l) => (l as HTMLElement).innerText) : [];
    const own = el.matches(FIELDS) ? (el instanceof HTMLInputElement && INPUT_ROLES[el.type] === "button" ? el.value : "") : textOf(el);
    return (
      clean(el.getAttribute("aria-label")) ||
      clean(labelledBy?.join(" ")) ||
      clean(labels.join(" ")) ||
      clean(own) ||
      clean(el.getAttribute("placeholder")) ||
      clean(el.getAttribute("title")) ||
      clean(el.querySelector("img[alt]")?.getAttribute("alt"))
    );
  };
  const visible = (el: Element) => {
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && el.checkVisibility({ visibilityProperty: true });
  };
  const pointer = (el: Element) => getComputedStyle(el).cursor === "pointer" && (!el.parentElement || getComputedStyle(el.parentElement).cursor !== "pointer");
  const usable = (el: Element) => el.matches(TAGS) || ROLES.includes(el.getAttribute("role") ?? "") || pointer(el);
  const hasText = (el: Element) => [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim());

  const all = [...document.querySelectorAll("body *")].filter(visible);
  const used = new Set(all.filter(usable));
  const inUsed = (el: Element) => {
    for (let p = el.parentElement; p; p = p.parentElement) if (used.has(p)) return true;
    return false;
  };
  const picked = all.filter((el) => used.has(el) || (withText && hasText(el) && !inUsed(el)));
  (window as unknown as FoundWindow).__showemFound = picked;

  return picked.map((el) => {
    const tag = el.tagName.toLowerCase();
    const role = roleOf(el);
    const name = nameOf(el);
    const text = el.matches(FIELDS) ? "" : textOf(el);
    const selectors: string[] = [];
    const testIds = TEST_IDS.flatMap((attr) => el.getAttribute(attr) ?? []);
    for (const attr of TEST_IDS) {
      const value = el.getAttribute(attr);
      if (value) selectors.push(`[${attr}=${quote(value)}]`);
    }
    if (/^[A-Za-z][\w-]*$/.test(el.id) && !/\d{3,}/.test(el.id)) selectors.push(`#${el.id}`);
    if (text) {
      const short = text.length <= SHORT ? text : text.slice(0, SHORT).replace(/\s+\S*$/, "");
      if (!/^\/|>>|["']/.test(short)) selectors.push(`text=${short}`);
      if (text.length <= SHORT) selectors.push(`text=${quote(text)}`);
    }
    if (role && name && name.length <= SHORT) selectors.push(`role=${role}[name=${quote(name)}]`, `role=${role}[name=${quote(name)}s]`);
    for (const attr of ["name", "placeholder", "aria-label", "title"]) {
      const value = el.getAttribute(attr);
      if (value) selectors.push(`${tag}[${attr}=${quote(value)}]`);
    }
    return {
      kind: role || (used.has(el) ? "clickable" : "text"),
      tag,
      label: name || text,
      selectors,
      keys: [name, el.id, ...testIds, el.getAttribute("name") ?? "", el.getAttribute("placeholder") ?? ""].filter(Boolean),
      disabled: el.matches(":disabled") || el.closest('[aria-disabled="true"]') !== null,
      checked: (el instanceof HTMLInputElement && el.checked) || el.getAttribute("aria-checked") === "true",
    };
  });
}
