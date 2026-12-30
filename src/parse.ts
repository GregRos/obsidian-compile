import type { Nodes } from "mdast"
import { fromMarkdown } from "mdast-util-from-markdown"

/** A range of offsets in a note's body. */
export interface Span {
    readonly start: number
    readonly end: number
}

/** A `[[link]]` or `![[embed]]`. */
export interface Reference extends Span {
    readonly type: "link" | "embed"
    /** The reference exactly as written. */
    readonly raw: string
    /** The part before `#` and `|`. Empty when pointing at the same note. */
    readonly target: string
    readonly heading?: string
    readonly alias?: string
}

/** A heading together with everything under it. */
export interface Section extends Span {
    readonly headingEnd: number
    readonly title: string
    /** Set when the heading is written as `# (tag)`. */
    readonly tag?: string
}

/** A list item or blockquote. */
export interface Container extends Span {
    /** What later lines must start with to stay inside, such as `> `. */
    readonly indent: string
}

export interface ParsedBody {
    readonly references: readonly Reference[]
    readonly comments: readonly Span[]
    readonly sections: readonly Section[]
    /** Outer containers come before the ones inside them. */
    readonly containers: readonly Container[]
}

const referenceRegex =
    /(!?)\[\[([^[\]|#\\\n]*)(?:#([^[\]|\\\n]*))?(?:\\?\|([^\]\n]*))?\]\]/y
const tagHeadingRegex = /^\(([A-Za-z_][\w.-]*)\)$/

export function parseBody(body: string): ParsedBody {
    // The parser only locates things; output is always spliced from the source.
    // HTML is disabled because it would hide headings and code that directly
    // follow a line such as `<instructions>`.
    const root = fromMarkdown(body, {
        extensions: [{ disable: { null: ["htmlFlow", "htmlText"] } }]
    })
    const { references, comments } = scan(body, findCode(root))
    const headings = root.children.flatMap(node => {
        if (node.type !== "heading") return []
        const span = spanOf(node)
        if (comments.some(c => contains(c, span.start))) return []
        return [{ ...span, depth: node.depth, title: textOf(node).trim() }]
    })
    const sections = headings.map(({ start, end, depth, title }, i) => {
        const next = headings.slice(i + 1).find(h => h.depth <= depth)
        const content = body.slice(start, next?.start).trimEnd()
        return {
            start,
            end: start + content.length,
            headingEnd: end,
            title,
            tag: tagHeadingRegex.exec(title)?.[1]
        }
    })
    const containers = findContainers(body, root)
    return { references, comments, sections, containers }
}

function contains(span: Span, offset: number) {
    return span.start <= offset && offset < span.end
}

function spanOf(node: Nodes): Span {
    return {
        start: node.position!.start.offset!,
        end: node.position!.end.offset!
    }
}

function textOf(node: Nodes): string {
    if ("value" in node) return node.value
    return "children" in node ? node.children.map(textOf).join("") : ""
}

function findCode(node: Nodes): Span[] {
    if (node.type === "code" || node.type === "inlineCode") {
        return [spanOf(node)]
    }
    return "children" in node ? node.children.flatMap(findCode) : []
}

function findContainers(body: string, node: Nodes): Container[] {
    if (!("children" in node)) return []
    const inner = node.children.flatMap(child => findContainers(body, child))
    const content = node.children[0]
    if (!content || (node.type !== "listItem" && node.type !== "blockquote")) {
        return inner
    }
    // Everything before the content is markers, including outer ones.
    const { start } = spanOf(content)
    const markers = body.slice(body.lastIndexOf("\n", start - 1) + 1, start)
    const indent = markers.replace(/[^\s>]/g, " ")
    return [{ ...spanOf(node), indent }, ...inner]
}

/** Finds references and comments, ignoring code and escaped characters. */
function scan(body: string, code: readonly Span[]) {
    const references: Reference[] = []
    const comments: Span[] = []
    const codeByStart = new Map(code.map(span => [span.start, span]))

    const findCommentEnd = (from: number) => {
        for (let i = from; i < body.length; i++) {
            const skipped = codeByStart.get(i)
            if (skipped) i = skipped.end - 1
            else if (body.startsWith("%%", i)) return i + 2
        }
        return undefined
    }

    let pos = 0
    while (pos < body.length) {
        const skipped = codeByStart.get(pos)
        if (skipped) {
            pos = skipped.end
            continue
        }
        if (body[pos] === "\\") {
            pos += 2
            continue
        }
        if (body.startsWith("%%", pos)) {
            // An unclosed comment is kept as ordinary text.
            const end = findCommentEnd(pos + 2)
            if (end != null) comments.push({ start: pos, end })
            pos = end ?? pos + 2
            continue
        }
        referenceRegex.lastIndex = pos
        const match = referenceRegex.exec(body)
        if (!match) {
            pos++
            continue
        }
        const [raw, bang, target, heading, alias] = match
        references.push({
            type: bang ? "embed" : "link",
            raw,
            target: target!.trim(),
            heading: heading?.trim(),
            alias: alias?.trim(),
            start: pos,
            end: pos + raw.length
        })
        pos += raw.length
    }
    return { references, comments }
}
