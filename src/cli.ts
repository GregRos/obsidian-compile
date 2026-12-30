#!/usr/bin/env node
import { mkdir, readFile, stat, writeFile } from "node:fs/promises"
import { dirname, isAbsolute, join, relative, resolve } from "node:path"
import { parseArgs } from "node:util"
import type { CompiledNote } from "./compile.js"
import { CompileError } from "./errors.js"
import { Vault } from "./vault.js"
import { watchVault } from "./watch.js"

const usage = `Usage: obsidian-compile <command> <vault> [notes...] [options]

Compiles Obsidian links and embeds into plain Markdown.

Commands:
  build                  Compile once
  watch                  Compile now and whenever a note changes

By default, compiles each template (name.x.md) to name.md beside it, replacing
that file if it exists. With --out or --check, compiles every note instead.
Pass specific notes to compile only those.

Options:
  -o, --out <dir>        Write compiled notes here, keeping their paths
      --stdout           Print one compiled note (build only)
      --check            Report problems without writing anything
      --ignore <glob>    Leave out matching notes (repeatable)
      --tag-suffix <s>   Wrap embeds of notes whose name ends with <s> in a tag
  -h, --help             Show this message`

class UsageError extends Error {}

function parseCommand() {
    try {
        return parseArgs({
            allowPositionals: true,
            options: {
                out: { type: "string", short: "o" },
                check: { type: "boolean" },
                stdout: { type: "boolean" },
                ignore: { type: "string", multiple: true },
                "tag-suffix": { type: "string" },
                help: { type: "boolean", short: "h" }
            }
        })
    } catch (error) {
        throw new UsageError((error as Error).message)
    }
}

/** `_plan.sec` with the suffix `.sec` becomes `plan`. */
function tagFromSuffix(name: string, suffix: string | undefined) {
    if (!suffix || !name.endsWith(suffix)) return undefined
    return name.slice(0, -suffix.length).replace(/^_/, "") || undefined
}

function isInside(child: string, parent: string) {
    const path = relative(resolve(parent), resolve(child))
    return !path.startsWith("..") && !isAbsolute(path)
}

/**
 * Finds templates whose output differs only by case from another note. Where
 * file names ignore case, writing the output would replace that note.
 */
function findCaseConflicts(vault: Vault, compiled: readonly CompiledNote[]) {
    const plain = new Map(
        vault.notes
            .filter(note => !note.isTemplate)
            .map(note => [note.path.toLowerCase(), note.path])
    )
    return compiled.flatMap(({ source }) => {
        if (!source.isTemplate) return []
        const other = plain.get(source.outputPath.toLowerCase())
        if (!other) return []
        return [`${source.path}: Output differs only by case from ${other}`]
    })
}

async function writeIfChanged(path: string, text: string) {
    const existing = await readFile(path, "utf-8").catch(() => undefined)
    if (existing === text) return false
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, text)
    return true
}

type Options = ReturnType<typeof parseCommand>["values"]

async function run(): Promise<number> {
    const { values, positionals } = parseCommand()
    if (values.help) {
        console.log(usage)
        return 0
    }
    const [command, root, ...targets] = positionals
    if (command !== "build" && command !== "watch") {
        throw new UsageError(
            command ? `Unknown command: ${command}` : "Missing a command"
        )
    }
    if (!root) throw new UsageError("Missing the vault folder")
    const modes = [values.out != null, values.check, values.stdout]
    if (modes.filter(Boolean).length > 1) {
        throw new UsageError("Pass only one of --out, --check and --stdout")
    }
    if (values.stdout && targets.length !== 1) {
        throw new UsageError("--stdout needs exactly one note")
    }
    if (values.stdout && command === "watch") {
        throw new UsageError("--stdout only works with build")
    }
    if (values.out != null && !values.out.trim()) {
        throw new UsageError("--out can't be empty")
    }
    if (values.out && isInside(values.out, root)) {
        throw new UsageError("--out can't be inside the vault")
    }
    const info = await stat(root).catch(() => undefined)
    if (!info?.isDirectory()) throw new UsageError(`Not a folder: ${root}`)

    if (command === "build") return build(root, targets, values)
    await watchVault(root, () => build(root, targets, values))
    return 0
}

async function build(
    root: string,
    targets: readonly string[],
    values: Options
): Promise<number> {
    const beside = values.out == null && !values.check && !values.stdout
    const vault = await Vault.load(root, { ignore: values.ignore })
    const sources = vault.notes.filter(note => !beside || note.isTemplate)
    if (!targets.length && !sources.length) {
        const kind = beside ? "templates (*.x.md)" : "notes"
        console.error(`No ${kind} found in ${root}`)
        return 1
    }
    const paths = targets.length ? targets : sources.map(note => note.path)
    const compiled: CompiledNote[] = []
    const errors = new Set<string>()
    for (const path of paths) {
        try {
            const autoTag = (note: { name: string }) =>
                tagFromSuffix(note.name, values["tag-suffix"])
            compiled.push(vault.compile(path, { autoTag }))
        } catch (error) {
            if (!(error instanceof CompileError)) throw error
            // The same problem shows up in every note that embeds its source.
            errors.add(error.message)
        }
    }
    if (!values.stdout) {
        for (const message of findCaseConflicts(vault, compiled)) {
            errors.add(message)
        }
    }
    if (errors.size) {
        for (const message of errors) console.error(message)
        console.error(`\n${errors.size} problem(s) found, nothing written`)
        return 1
    }
    const plain = compiled.find(({ source }) => !source.isTemplate)
    if (beside && plain) {
        throw new UsageError(
            `${plain.source.path} isn't a template (*.x.md), ` +
                "so it needs --out or --stdout"
        )
    }
    if (values.check) {
        console.error(`${compiled.length} note(s) OK`)
        return 0
    }
    if (values.stdout) {
        process.stdout.write(compiled[0]!.text)
        return 0
    }
    const out = values.out ?? root
    let changed = 0
    for (const { source, text } of compiled) {
        if (await writeIfChanged(join(out, source.outputPath), text)) changed++
    }
    console.error(
        `Compiled ${compiled.length} note(s) to ${out}, ${changed} changed`
    )
    return 0
}

try {
    process.exitCode = await run()
} catch (error) {
    if (!(error instanceof UsageError)) throw error
    console.error(`${error.message}\n\n${usage}`)
    process.exitCode = 2
}
