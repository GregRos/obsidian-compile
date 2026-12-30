export type CompileErrorCode =
    | "note-not-found"
    | "note-ambiguous"
    | "heading-not-found"
    | "embed-cycle"
    | "invalid-reference"
    | "invalid-frontmatter"

/** Where in the vault a problem was found. */
export interface SourceLocation {
    readonly path: string
    /** 1-based, counted from the top of the file. */
    readonly line?: number
}

export class CompileError extends Error {
    override readonly name = "CompileError"

    constructor(
        readonly code: CompileErrorCode,
        readonly reason: string,
        readonly location?: SourceLocation
    ) {
        const where = location && [location.path, location.line].filter(Boolean)
        super(where ? `${where.join(":")}: ${reason}` : reason)
    }
}
