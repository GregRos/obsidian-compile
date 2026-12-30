import { readFile } from "node:fs/promises"
import { posix } from "node:path"
import { glob } from "tinyglobby"
import {
    compileNote,
    type CompiledNote,
    type CompileOptions
} from "./compile.js"
import { CompileError, type SourceLocation } from "./errors.js"
import { Note } from "./note.js"

export interface VaultLoadOptions {
    /** Globs to leave out, relative to the vault root. */
    readonly ignore?: readonly string[]
}

/** A set of notes that can refer to each other. */
export class Vault {
    readonly notes: readonly Note[]

    constructor(notes: Iterable<Note>) {
        const all = [...notes]
        // A note beside its own template is previous output, not a source.
        const generated = new Set(
            all.filter(note => note.isTemplate).map(note => note.outputPath)
        )
        this.notes = all
            .filter(note => !generated.has(note.path))
            .sort((a, b) => (a.path < b.path ? -1 : 1))
    }

    /** Reads every `.md` file under a folder, skipping dot-folders. */
    static async load(
        root: string,
        options: VaultLoadOptions = {}
    ): Promise<Vault> {
        const paths = await glob("**/*.md", {
            cwd: root,
            ignore: ["**/node_modules/**", ...(options.ignore ?? [])],
            expandDirectories: false
        })
        const notes = paths.map(async path => {
            const content = await readFile(`${root}/${path}`, "utf-8")
            return new Note(path, content)
        })
        return new Vault(await Promise.all(notes))
    }

    /** Creates a vault from a mapping of paths to contents. */
    static fromFiles(files: Readonly<Record<string, string>>): Vault {
        return new Vault(
            Object.entries(files).map(([path, text]) => new Note(path, text))
        )
    }

    /**
     * Finds the note a reference points to.
     *
     * A full path from the vault root always wins. Otherwise the target may be
     * any unique trailing part of a path, such as a file name. Targets starting
     * with `./` or `../` are relative to `from` and must match exactly.
     */
    find(target: string, from?: Note, location?: SourceLocation): Note {
        const base = /^\.\.?\//.test(target) ? from : undefined
        const id = normalize(target, base)
        const matches = this._match(id, !base, x => x)
        const found = matches.length
            ? matches
            : this._match(id.toLowerCase(), !base, x => x.toLowerCase())
        if (found.length === 1) return found[0]!
        if (found.length === 0) {
            throw new CompileError(
                "note-not-found",
                `No note matches "${target}"`,
                location
            )
        }
        const paths = found.map(note => note.path).join(", ")
        throw new CompileError(
            "note-ambiguous",
            `"${target}" matches several notes: ${paths}`,
            location
        )
    }

    /** Compiles one note, given its path or any unique trailing part of it. */
    compile(target: string, options: CompileOptions = {}): CompiledNote {
        return compileNote(this, this.find(target), options)
    }

    private _match(
        id: string,
        allowPartial: boolean,
        fold: (id: string) => string
    ): Note[] {
        const exact = this.notes.filter(note => fold(note.id) === id)
        if (exact.length || !allowPartial) return exact
        return this.notes.filter(note => fold(note.id).endsWith(`/${id}`))
    }
}

function normalize(target: string, base?: Note) {
    const id = target.replace(/\.md$/i, "").replace(/(?<=[^/])\.x$/i, "")
    if (base) return posix.join(posix.dirname(base.path), id)
    return id.replace(/^\/+/, "")
}
