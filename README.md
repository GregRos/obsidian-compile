# obsidian-compile

Compiles Obsidian wikilinks and embeds into plain Markdown. Everything else in your notes, including formatting and frontmatter, is left as written. Line endings are normalized to LF.

## Command line

```
obsidian-compile build <vault>                  # compile templates in place
obsidian-compile build <vault> --out <dir>      # compile every note to a folder
obsidian-compile build <vault> --check          # only report problems
obsidian-compile build <vault> <note> --stdout  # print one note
obsidian-compile watch <vault>                  # compile again on every change
```

`watch` takes the same options as `build`, except `--stdout`. It keeps running when there are problems, and stops with Ctrl+C. In a terminal, each message replaces the last one. Use `--verbose` to keep them all.

By default, only templates are compiled. A template is a note named `name.x.md`, and its result is written to `name.md` beside it. **An existing `name.md` is overwritten**, so don't edit it by hand. Other notes are never changed, but templates can embed and link to them. If a result's name differs only by case from another note, that's reported as a problem.

Refer to a template as `[[name]]` or `[[name.x]]`. Both use the template rather than its last result, and links point to `name.md`. With `--out`, templates also lose the `.x`.

If any note has a problem, all problems are reported and nothing is written. Files already in the output folder are never deleted.

Use `--ignore <glob>` to leave notes out, and `--tag-suffix .sec` to wrap embeds of notes like `_plan.sec.md` in a tag (`<plan>`) automatically.

## Library

```ts
import { Vault } from "obsidian-compile"

const vault = await Vault.load("my.vault")
const { text, body, frontmatter } = vault.compile("agents/impl.agent", {
    link: ({ target, heading }) => `https://example.com/${target.id}`,
    autoTag: note => (note.name.endsWith(".sec") ? note.name : undefined)
})
```

Both options are optional. Links are relative paths by default. Problems are thrown as `CompileError`, with a `code` and a `location`.

## Syntax

| Source | Result |
| --- | --- |
| `[[note]]` | `[note](path/to/note.md)` |
| `[[note\|text]]` | `[text](path/to/note.md)` |
| `[[note#heading]]` | `[note#heading](path/to/note.md#heading)` |
| `[[note#parent#heading]]` | The same, for a heading under `parent` |
| `[[#heading]]` | `[#heading](#heading)` |
| `![[note]]` | The content of the note |
| `![[note#heading]]` | That heading and everything under it |
| `![[note\|<>]]` | The content, wrapped in `<note>` |
| `![[note\|<name>]]` | The content, wrapped in `<name>` |
| `# (name)` | Everything under the heading, wrapped in `<name>` |
| `%%comment%%` | Removed |

A link to something that is wrapped in a tag in the same output becomes that tag, so `[[note]]` turns into `<note>` if `![[note|<>]]` appears anywhere in the compiled note.

Code and escaped references (`\[[note]]`) are left alone.

### How notes are found

A full path from the vault root always wins. Otherwise, any unique trailing part of a path works, such as `note` or `folder/note`. `./` and `../` are relative to the current note and must match exactly. A reference that matches several notes is an error.

### Not supported

- Block references (`[[note#^block]]`)
- Embedding images and other files that aren't notes

## Development

```
yarn install
yarn build       # the CLI tests run the built files
yarn test
```
