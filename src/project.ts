import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { parseEnv } from "node:util";
import { basename, dirname, join } from "node:path";
import { SHOWEM_HOME } from "./deps.ts";

const PROJECT_DIR = ".showem";
export const CONFIG_FILE = "config.yaml";
export const GLOBAL_CONFIG = join(SHOWEM_HOME, CONFIG_FILE);
/** Frames, recordings and render parts. The system clears its temp folder on its own. */
export const BUILD_ROOT = join(tmpdir(), "showem");

const CONFIG_TEMPLATE = `# Settings for every showem script in this project. A script's own fields win over these.
# Paths are relative to this folder. \`showem docs\` describes each field.
# Secrets go in .showem/.env (git ignores it), and the config names them: \${{ env.NAME }}.

# style:
#   background: backgrounds/brand.jpg
#   padding: 0.08
# output:
#   width: 2560
#   height: 1440
# voice:
#   provider: elevenlabs
#   voice: JBFqnCBsd6RMkjVDRZzb
#   api-key: \${{ env.ELEVENLABS_API_KEY }}

# A bash script that puts the app's data back before every try and recording.
# It runs in the folder that holds .showem/, with the variables from the .env files.
# A NAME=value line it adds to the file $SHOWEM_ENV reaches scripts as \${{ env.NAME }}.
# before: ./scripts/reset-demo-data.sh
`;

/** The nearest `.showem` folder from `dir` up, other than the one in the home folder. */
export function findProject(dir: string): string | undefined {
  for (let d = dir; ; d = dirname(d)) {
    const candidate = join(d, PROJECT_DIR);
    if (candidate !== SHOWEM_HOME && existsSync(candidate)) return candidate;
    if (dirname(d) === d) return undefined;
  }
}

/**
 * Runs the project's `before` script with bash, and returns its exit code, what it printed, and the variables it passed on:
 * the `NAME=value` lines it wrote to the file `$SHOWEM_ENV` names.
 */
export async function runBefore({ command, cwd }: { command: string; cwd: string }, env: Record<string, string | undefined>) {
  const dir = await mkdtemp(join(tmpdir(), "showem-env-"));
  const file = join(dir, "env");
  try {
    await Bun.write(file, "");
    const proc = Bun.spawn(["bash", "-c", command], { cwd, env: { ...env, SHOWEM_ENV: file }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { code, output: (stdout + stderr).trim(), vars: parseEnv(await Bun.file(file).text()) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Where the recording and render parts for a video go, named after the video's full path. */
export const buildDir = (outPath: string) => join(BUILD_ROOT, `${basename(outPath)}-${Bun.hash(outPath).toString(36)}`);

/** Creates `.showem/` in `dir` with a config to fill in, and keeps its videos and env files out of git, except an `.env.example`. */
export async function initProject(dir: string) {
  const root = join(dir, PROJECT_DIR);
  if (root === SHOWEM_HOME) throw new Error(`${SHOWEM_HOME} holds showem's browser and ffmpeg. Run init in a project folder.`);
  const config = join(root, CONFIG_FILE);
  if (existsSync(config)) throw new Error(`${join(PROJECT_DIR, CONFIG_FILE)} already exists`);
  await Bun.write(config, CONFIG_TEMPLATE);
  const gitignore = join(root, ".gitignore");
  if (!existsSync(gitignore)) await Bun.write(gitignore, "videos/\n.env*\n!.env.example\n");
  return root;
}
