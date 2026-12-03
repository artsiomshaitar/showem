import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { version } from "../package.json";

function cli(args: string[], stdin: string, cwd?: string) {
  const proc = Bun.spawnSync(["bun", join(import.meta.dir, "../src/cli.ts"), ...args], { stdin: new TextEncoder().encode(stdin), cwd });
  return { code: proc.exitCode, out: proc.stdout.toString().trim(), err: proc.stderr.toString().trim() };
}

test("check reads a script from stdin and prints OK", () => {
  expect(cli(["check", "-"], "url: http://x\nsteps:\n  - action: wait\n    ms: 100\n")).toMatchObject({ code: 0, out: "OK" });
});

test("check exits with an error and lists every problem", () => {
  expect(cli(["check", "-"], "url: http://x\nsteps:\n  - action: wait\n    ms: 1\n    caption: 2\n  - action: goto\n    url: '${a}'\n")).toMatchObject({
    code: 1,
    out: ['<stdin>:5 step 1 (wait): "caption" must be text, not 2. Put quotes around it: "2"', '<stdin>:6 step 2 (goto): "${a}" is used before it\'s saved. Add a `save` step with `as: a` before this step', "2 errors", "Run `showem docs <action>` for an action's fields and an example."].join("\n"),
  });
});

test("run stops before recording when the script has problems", () => {
  expect(cli(["run", "-"], "steps: []\n").code).toBe(1);
});

test("docs prints the format, one action, or an error with a suggestion", () => {
  expect(cli(["docs"], "").out).toContain("Run `showem docs <action>`");
  expect(cli(["docs", "click"], "").out).toStartWith("click: ");
  expect(cli(["docs", "clik"], "").code).toBe(1);
});

test("check reports a step with a missing field instead of crashing", () => {
  expect(cli(["check", "-"], "url: http://x\nsteps:\n  - action: goto\n").out).toStartWith('<stdin>:3 step 1 (goto): "goto" is missing "url"');
});

test("--out needs a path", () => {
  expect(cli(["check", "-", "--out"], "url: http://x\nsteps: []\n").code).toBe(1);
  expect(cli(["check", "-", "--out", "a.mp4"], "url: http://x\nsteps: []\n")).toMatchObject({ code: 0, out: "OK" });
});

test("-v prints the version and -h prints the help", () => {
  expect(cli(["-v"], "")).toMatchObject({ code: 0, out: version });
  expect(cli(["--version"], "")).toMatchObject({ code: 0, out: version });
  expect(cli(["-h"], "").out).toStartWith("Usage: showem");
  expect(cli(["--help"], "").code).toBe(0);
  expect(cli(["run", "--help"], "").out).toStartWith("Usage: showem");
});

test("run reports a failed step with its line, like try, and no stack trace", () => {
  const { code, err } = cli(["run", "-", "--out", join(tmpdir(), "showem-cli-test", "fail.mp4")], "url: about:blank\ndevice-scale-factor: 1\nsteps:\n  - action: wait-for\n    target: text=Never\n    timeout-ms: 200\n");
  expect(code).toBe(1);
  expect(err.split("\n")).toEqual(["Recording about:blank", "<stdin>:4 step 1 (wait-for): waitFor: Timeout 200ms exceeded.", "Nothing on the page matches `text=Never`. If it shows up later, give this step a longer `timeout-ms`."]);
}, 60_000);

test("render without a recording says to run first", () => {
  const { code, err } = cli(["render", "-", "--out", join(tmpdir(), "showem-cli-test", "never-recorded.mp4")], "url: http://x\nsteps: []\n");
  expect(code).toBe(1);
  expect(err).toStartWith("There's no recording for");
});

test("completion prints a shell script, or the usage for an unknown shell", () => {
  expect(cli(["completion", "zsh"], "").out).toStartWith("#compdef showem");
  expect(cli(["completion", "tcsh"], "").code).toBe(1);
});

async function projectWithBefore(before: string) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "showem-before-")));
  await Bun.write(join(dir, ".showem/config.yaml"), `before: |\n${before.replace(/^/gm, "  ")}\n`);
  await Bun.write(join(dir, ".showem/.env"), "DEMO_SEED=showem-env\n");
  await Bun.write(join(dir, ".env"), "DEMO_DB=project-env\n");
  await mkdir(join(dir, "app/src"), { recursive: true });
  return dir;
}
const ONE_STEP = "url: about:blank\ndevice-scale-factor: 1\nsteps:\n  - action: wait\n    ms: 1\n";
const MARK = 'echo "$(pwd) $DEMO_SEED $DEMO_DB" >> ran.txt\necho reset done';

test("before runs for try from the project's folder, with the .env variables, wherever showem starts", async () => {
  const dir = await projectWithBefore(MARK);
  try {
    for (const cwd of [dir, join(dir, "app/src")]) {
      const { code, out, err } = cli(["try", "-"], ONE_STEP, cwd);
      expect(code).toBe(0);
      expect(out).toStartWith("OK, ran 1 steps");
      expect(out).not.toContain("reset done");
      expect(err).toContain('Ran "before" from .showem/config.yaml');
    }
    expect(await readFile(join(dir, "ran.txt"), "utf8")).toBe(`${dir} showem-env project-env\n`.repeat(2));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);

test("before doesn't run for check or render", async () => {
  const dir = await projectWithBefore(MARK);
  try {
    expect(cli(["check", "-"], ONE_STEP, dir)).toMatchObject({ code: 0, out: "OK" });
    expect(cli(["render", "-", "--out", join(dir, "never-recorded.mp4")], ONE_STEP, dir).err).toStartWith("There's no recording for");
    expect(existsSync(join(dir, "ran.txt"))).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a failing before stops the run with its output", async () => {
  const dir = await projectWithBefore('echo seeding\necho "no database at $DEMO_DB" >&2\nexit 3');
  try {
    expect(cli(["run", "-"], ONE_STEP, dir)).toMatchObject({
      code: 1,
      out: "",
      err: '"before" in .showem/config.yaml failed with exit code 3, so showem stopped before opening the browser. It printed:\nseeding\nno database at project-env',
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a failing before's output doesn't show the values the script uses", async () => {
  const dir = await projectWithBefore('echo "TOKEN=tok_12345" >> "$SHOWEM_ENV"\necho "sign-in failed for tok_12345"\nexit 1');
  try {
    const { code, err } = cli(["run", "-"], pageScript("${{ env.TOKEN }}"), dir);
    expect(code).toBe(1);
    expect(err).toEndWith("It printed:\nsign-in failed for ***");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

async function projectWithPage(before: string) {
  const dir = await projectWithBefore(before);
  await Bun.write(join(dir, "page.html"), "<p>Welcome back</p>");
  return dir;
}
const pageScript = (target: string) => `url: \${{ env.PAGE }}\nsteps:\n  - action: wait-for\n    target: text=${target}\n    timeout-ms: 300\n`;

test("before hands values to the script through $SHOWEM_ENV, and they're masked in what showem prints", async () => {
  const dir = await projectWithPage('echo "PAGE=file://$(pwd)/page.html" >> "$SHOWEM_ENV"\necho "TOKEN=tok_12345" >> "$SHOWEM_ENV"');
  try {
    expect(cli(["check", "-"], pageScript("Welcome"), dir)).toMatchObject({ code: 0, out: "OK" });
    expect(cli(["try", "-"], pageScript("Welcome"), dir).out).toStartWith("OK, ran 1 steps");
    const { code, err } = cli(["try", "-"], pageScript("${{ env.TOKEN }}"), dir);
    expect(code).toBe(1);
    expect(err).toContain("Nothing on the page matches `text=***`");
    expect(err).not.toContain("tok_12345");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);

test("a variable without a value stops the run before the browser opens", async () => {
  const unset = "PAGE isn't set, and the script uses ${{ env.PAGE }}. Add it to .showem/.env or the environment, or have \"before\" write it to $SHOWEM_ENV.";
  expect(cli(["check", "-"], pageScript("Welcome"))).toMatchObject({ code: 1, out: unset });
  const dir = await projectWithPage("true");
  try {
    expect(cli(["try", "-"], pageScript("Welcome"), dir)).toMatchObject({ code: 1, err: `Ran "before" from .showem/config.yaml\n${unset}` });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
