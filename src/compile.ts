import { posix } from "node:path"
import { CompileError } from "./errors.js"
import type { Frontmatter, Note } from "./note.js"
import type { Reference, Section, Span } from "./parse.js"
import type { Vault } from "./vault.js"

export interface LinkContext {
    /** The note being linked to. */
    readonly target: Note
    /** The heading being linked to, if any. */
    readonly heading?: string
    /** The note being compiled, which the link will end up in. */
    readonly root: Note
    /** The note the link was written in. Differs from `root` in embeds. */
    readonly source: Note
}

export interface CompileOptions {
    /**
     * Returns the URL for a link to another note. By default, this is the
     * relative path between the two notes. The result is used as-is.
     */
    readonly link?: (context: LinkContext) => string
    /**
     * Returns a tag to wrap an embedded note in when the embed doesn't specify
     * one, or `undefined` to embed it without a tag.
     */
    readonly autoTag?: (note: Note) => string | undefined
}

export interface CompiledNote {
    readonly source: Note
    readonly frontmatter: Frontmatter
    readonly body: string
    /** The original frontmatter followed by the compiled body. */
    readonly text: string
}

interface Edit extends Span {
    readonly text: string
}

interface Embed {
    readonly note: Note
    readonly section?: Section
    readonly tag?: string
}

export function compileNote(
    vault: Vault,
    note: Note,
    options: CompileOptions
): CompiledNote {
    const body = new Compiler(vault, note, options).run()
    return {
        source: note,
        frontmatter: note.frontmatter,
        body,
        text: note.rawFrontmatter + body
    }
}

class Compiler {
    /** Tags of notes embedded anywhere in the output. */
    private readonly _noteTags = new Map<Note, string>()
    /** Tags of sections embedded anywhere in the output. */
    private readonly _sectionTags = new Map<Section, string>()
    /** Notes present in the output, with the parts that were embedded. */
    private readonly _included = new Map<Note, Span[]>()

    constructor(
        private readonly _vault: Vault,
        private readonly _root: Note,
        private readonly _options: CompileOptions
    ) {}

    run(): string {
        // Links depend on what is embedded anywhere, including after them.
        this._collect({ note: this._root }, [])
        return this._render({ note: this._root })
    }

    private _collect(embed: Embed, parents: readonly string[]) {
        const { note, section, tag } = embed
        const span = spanOf(embed)
        const key = section ? `${note.path}#${section.title}` : note.path
        const id = `${note.path}:${span.start}-${span.end}`
        const included = this._included.get(note) ?? []
        this._included.set(note, [...included, span])
        if (tag && section && !this._sectionTags.has(section)) {
            this._sectionTags.set(section, tag)
        }
        if (tag && !section && !this._noteTags.has(note)) {
            this._noteTags.set(note, tag)
        }
        for (const ref of note.parsed.references) {
            if (ref.type !== "embed" || !within(ref, span)) continue
            const child = this._resolveEmbed(note, ref)
            const childSpan = spanOf(child)
            const childId = `${child.note.path}:${childSpan.start}-${childSpan.end}`
            const chain = [...parents, id]
            if (chain.includes(childId)) {
                throw new CompileError(
                    "embed-cycle",
                    `Embedding ${ref.raw} creates a cycle through ${key}`,
                    note.locate(ref.start)
                )
            }
            this._collect(child, chain)
        }
    }

    private _render(embed: Embed): string {
        const { note } = embed
        const span = spanOf(embed)
        const { references, comments, sections } = note.parsed
        const tagged = sections.filter(section => section.tag)
        const edits: Edit[] = [
            ...comments.map(comment => ({ ...comment, text: "" })),
            ...references.map(ref => ({
                start: ref.start,
                end: ref.end,
                text: within(ref, span) ? this._renderReference(note, ref) : ""
            })),
            ...tagged.map(({ start, headingEnd, tag }) => ({
                start,
                end: headingEnd,
                text: `<${tag}>`
            })),
            // Reversed so that inner sections are closed before outer ones.
            ...tagged.toReversed().map(({ end, tag }) => ({
                start: end,
                end,
                text: `\n</${tag}>`
            }))
        ]
        return applyEdits(note.body, span, edits)
    }

    private _renderReference(note: Note, ref: Reference): string {
        if (ref.type === "link") return this._renderLink(note, ref)
        const embed = this._resolveEmbed(note, ref)
        const content = this._render(embed).trim()
        const container = note.parsed.containers.findLast(container =>
            within(ref, container)
        )
        const indent = container?.indent ?? ""
        if (!embed.tag) return indentRest(content, indent)
        const wrapped = [`<${embed.tag}>`, content, `</${embed.tag}>`]
            .filter(Boolean)
            .join("\n")
        return indentRest(wrapped, indent)
    }

    private _renderLink(source: Note, ref: Reference): string {
        const target = this._resolveNote(source, ref)
        const section = this._resolveSection(source, target, ref)
        const name = ref.target.replace(/\.x(\.md)?$/i, "$1")
        const label = [name, ref.heading].filter(x => x != null).join("#")
        const text = ref.alias || label

        const isIncluded = section && this._isIncluded(target, section)
        if (section?.tag && isIncluded) return `<${section.tag}>`
        const sectionTag = section && this._sectionTags.get(section)
        if (sectionTag) return `<${sectionTag}>`
        const noteTag = this._noteTags.get(target)
        if (!section && noteTag) return `<${noteTag}>`

        if (!ref.target && isIncluded) {
            return `[${text}](#${encodeUrl(section.title)})`
        }
        const heading = section?.title
        const context = { target, heading, root: this._root, source }
        const url = (this._options.link ?? relativeLink)(context)
        return `[${text}](${url})`
    }

    private _isIncluded(note: Note, section: Section) {
        const spans = this._included.get(note) ?? []
        return spans.some(span => within(section, span))
    }

    private _resolveEmbed(source: Note, ref: Reference): Embed {
        const note = this._resolveNote(source, ref)
        const section = this._resolveSection(source, note, ref)
        const explicit = /^<(.*)>$/.exec(ref.alias ?? "")
        if (explicit) {
            const tag = explicit[1]!.trim() || section?.tag || note.name
            return { note, section, tag: toTagName(tag) }
        }
        const tag = section ? undefined : this._options.autoTag?.(note)
        return { note, section, tag: tag && toTagName(tag) }
    }

    private _resolveNote(source: Note, ref: Reference): Note {
        if (ref.target) {
            const location = source.locate(ref.start)
            return this._vault.find(ref.target, source, location)
        }
        if (ref.heading) return source
        throw new CompileError(
            "invalid-reference",
            `${ref.raw} doesn't name a note or a heading`,
            source.locate(ref.start)
        )
    }

    private _resolveSection(
        source: Note,
        note: Note,
        ref: Reference
    ): Section | undefined {
        if (!ref.heading) return undefined
        if (ref.heading.startsWith("^")) {
            throw new CompileError(
                "invalid-reference",
                `${ref.raw} is a block reference, which isn't supported`,
                source.locate(ref.start)
            )
        }
        const section = findSection(note.parsed.sections, ref.heading)
        if (section) return section
        throw new CompileError(
            "heading-not-found",
            `${ref.raw} points to a heading that isn't in ${note.path}`,
            source.locate(ref.start)
        )
    }
}

function spanOf({ note, section }: Embed): Span {
    return section ?? { start: 0, end: note.body.length }
}

function within(inner: Span, outer: Span) {
    return outer.start <= inner.start && inner.end <= outer.end
}

/** Finds the first section matching a path such as `parent#child`. */
function findSection(sections: readonly Section[], path: string) {
    const parents = path.split("#").map(foldTitle).filter(Boolean)
    const title = parents.pop()
    return sections.find(section => {
        if (foldTitle(section.title) !== title) return false
        // Levels may be skipped, so parents only have to appear in order.
        const missing = [...parents]
        for (const other of sections.toReversed()) {
            if (other === section || !within(section, other)) continue
            if (foldTitle(other.title) === missing.at(-1)) missing.pop()
        }
        return missing.length === 0
    })
}

/** Indents every line but the first, which follows existing text. */
function indentRest(text: string, indent: string) {
    return text
        .split("\n")
        .map((line, i) => {
            if (i === 0) return line
            return line ? indent + line : indent.trimEnd()
        })
        .join("\n")
}

function applyEdits(text: string, span: Span, edits: readonly Edit[]) {
    let result = ""
    let pos = span.start
    // Sorting is stable, so insertions at the same place stay in order.
    for (const edit of edits.toSorted((a, b) => a.start - b.start)) {
        if (!within(edit, span)) continue
        result += text.slice(pos, edit.start) + edit.text
        pos = edit.end
    }
    return result + text.slice(pos, span.end)
}

function foldTitle(title: string) {
    return title.trim().replace(/\s+/g, " ").toLowerCase()
}

function toTagName(name: string) {
    return name.replace(/[^\p{L}\p{M}\p{N}_.-]+/gu, "_")
}

function encodeUrl(url: string) {
    return encodeURI(url)
        .replaceAll("(", "%28")
        .replaceAll(")", "%29")
        .replaceAll("#", "%23")
        .replaceAll("?", "%3F")
}

function relativeLink({ target, heading, root }: LinkContext) {
    const path = posix.relative(
        posix.dirname(root.outputPath),
        target.outputPath
    )
    const url = encodeUrl(path)
    return heading ? `${url}#${encodeUrl(heading)}` : url
}
