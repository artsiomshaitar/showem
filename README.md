# showem

Screen studio for your agent. Ask it for a demo, and showem turns a short script into a polished video.

https://github.com/user-attachments/assets/abb0d138-7a27-4473-bb26-444e62b96af4

## How it works

- your agent writes a short script: click this, type that, zoom in here
- showem plays it in a headless browser, so your screen and mouse stay yours
- then it adds zooms, a smooth cursor, captions and a browser or phone frame, and saves an MP4
- the first run downloads Chromium and ffmpeg into `~/.showem`

## Install

macOS only for now.

```sh
curl -fsSL https://showem.shaitar.com/install.sh | sh
```

Or install with:

- Homebrew: `brew install artsiomshaitar/tap/showem`
- a binary for [Apple silicon](https://github.com/artsiomshaitar/showem/releases/latest/download/showem-darwin-arm64.tar.gz) or [Intel](https://github.com/artsiomshaitar/showem/releases/latest/download/showem-darwin-x64.tar.gz). macOS blocks binaries downloaded in a browser, so after you unpack it, run `xattr -d com.apple.quarantine showem`

Each release is built by GitHub Actions from the tagged source, with a build provenance attestation. To check that your binary came from that build: `gh attestation verify "$(command -v showem)" --repo artsiomshaitar/showem`.

Homebrew sets up tab completion. Otherwise add `source <(showem completion zsh)` to `~/.zshrc`, or `source <(showem completion bash)` to `~/.bashrc`.

## Give it to your agent

```sh
npx skills add artsiomshaitar/showem
```

Then ask it for a demo: "record a video of the new signup flow".

## Or write the script yourself

```yaml
url: http://localhost:3000
steps:
  - action: click
    target: text=New project
    zoom: true
    caption: Create a project
```

```sh
showem run demo.yaml
```

`showem try demo.yaml` runs the steps without recording, to find a broken one in seconds, and `showem inspect demo.yaml` lists what's on the page with a selector for each element. `showem docs` lists every action, and [`skill/showem/references/script.md`](skill/showem/references/script.md) is the full script format. For autocomplete in your editor, add this line at the top of the script:

```yaml
# yaml-language-server: $schema=https://showem.shaitar.com/schema.json
```

## Project settings

To give every demo in a repo the same background, size or style, run `showem init` there. It creates `.showem/config.yaml`, which scripts in the project use unless they set a field themselves. Commit it along with any images it points to. Videos go to `.showem/videos/`, which git ignores. [`examples/project`](examples/project) is a project set up this way.

The steps really click through your app, so they change its data. To start every attempt from the same state, give the config a `before` script. showem runs it with bash, from the project's folder, before every `try` and recording, and stops if it fails:

```yaml
# .showem/config.yaml
before: ./scripts/reset-demo-data.sh
```

A script can use values from outside as `${{ env.NAME }}`, in its starting `url` and in steps: a password from `.showem/.env`, or a sign-in token that `before` makes on every run by adding a `NAME=value` line to the file in `$SHOWEM_ENV`:

```yaml
# .showem/config.yaml
before: echo "TICKET=$(./scripts/sign-in-ticket.sh demo-user)" >> "$SHOWEM_ENV"
```

```yaml
# the script
url: http://localhost:3000/orders?ticket=${{ env.TICKET }}
```

## FAQ

**Can it record native apps?**\
For now it can only record web apps. Native apps are coming soon.

**Does it support other platforms?**\
For now it only supports macOS. Linux support is coming soon.

**Is it free?**\
Yes, it's absolutely free and always will be. If you don't like something, just fork it - it's MIT.

## Development

```sh
bun install
bun test
bun src/cli.ts run examples/todo.demo.yaml
```

## Contributing

I don't accept pull requests, at least for now. If you have an idea, share it in [Ideas](https://github.com/artsiomshaitar/showem/discussions/categories/ideas). If something is broken, [open an issue](https://github.com/artsiomshaitar/showem/issues).

MIT licensed.
