import { posix } from "node:path"
import { parse } from "yaml"
import { CompileError, type SourceLocation } from "./errors.js"
import { parseBody, type ParsedBody } from "./parse.js"

export type Frontmatter = Readonly<Record<string, unknown>>

const extensionRegex = /(?:(?<=[^/])\.x)?\.md$/i
const templateRegex = /[^/]\.x\.md$/i
const frontmatterRegex = /^---[ \t]*\n(?:([^]*?)\n)?---[ \t]*(?:\n|$)/

/** A Markdown file in a vault. */
export class Note {
    /** Path relative to the vault root, with `/` separators. */
    readonly path: string
    /** The frontmatter block exactly as written, or an empty string. */
    readonly rawFrontmatter: string
    /** Everything after the frontmatter. */
    readonly body: string
    private readonly _yaml: string
    private _parsed?: ParsedBody
    private _frontmatter?: Frontmatter

    constructor(path: string, content: string) {
        this.path = path
        const text = content.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n")
        const match = frontmatterRegex.exec(text)
        this.rawFrontmatter = match?.[0] ?? ""
        this._yaml = match?.[1] ?? ""
        this.body = text.slice(this.rawFrontmatter.length)
    }

    /** The path without its `.md` or `.x.md` extension. */
    get id(): string {
        return this.path.replace(extensionRegex, "")
    }

    /** Whether this is a `name.x.md` file, which compiles to `name.md`. */
    get isTemplate(): boolean {
        return templateRegex.test(this.path)
    }

    /** Where the compiled note goes, relative to the output root. */
    get outputPath(): string {
        return this.isTemplate ? `${this.id}.md` : this.path
    }

    /** The file name without its `.md` or `.x.md` extension. */
    get name(): string {
        return posix.basename(this.id)
    }

    get frontmatter(): Frontmatter {
        return (this._frontmatter ??= this._parseFrontmatter())
    }

    get parsed(): ParsedBody {
        return (this._parsed ??= parseBody(this.body))
    }

    /** Converts an offset in the body to a location in the file. */
    locate(offset: number): SourceLocation {
        const before = this.rawFrontmatter + this.body.slice(0, offset)
        return { path: this.path, line: before.split("\n").length }
    }

    private _parseFrontmatter(): Frontmatter {
        let value: unknown
        try {
            value = parse(this._yaml)
        } catch (error) {
            throw new CompileError(
                "invalid-frontmatter",
                `Invalid frontmatter: ${(error as Error).message}`,
                { path: this.path }
            )
        }
        if (value == null) return {}
        if (typeof value !== "object" || Array.isArray(value)) {
            throw new CompileError(
                "invalid-frontmatter",
                "Frontmatter must be a set of properties",
                { path: this.path }
            )
        }
        return value as Frontmatter
    }
}
