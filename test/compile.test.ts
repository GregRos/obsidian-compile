import { describe, expect, test } from "vitest"
import { CompileError, Vault, type CompileOptions } from "../src/index.js"

type Files = Record<string, string>

function compile(files: Files, options?: CompileOptions, target = "main") {
    return Vault.fromFiles(files).compile(target, options).body
}

function errorOf(files: Files, target = "main"): CompileError {
    try {
        compile(files, {}, target)
    } catch (error) {
        if (error instanceof CompileError) return error
        throw error
    }
    throw new Error("Expected a CompileError")
}

describe("links", () => {
    test("default to a path relative to the compiled note", () => {
        const files = { "x/main.md": "See [[abc]].", "y/abc.md": "" }
        expect(compile(files)).toBe("See [abc](../y/abc.md).")
    })

    test("in an embed are relative to the compiled note", () => {
        const files = {
            "main.md": "![[mid]]",
            "deep/er/mid.md": "[[leaf]]",
            "deep/leaf.md": ""
        }
        expect(compile(files)).toBe("[leaf](deep/leaf.md)")
    })

    test("use the alias as text", () => {
        const files = { "main.md": "[[abc|the thing]]", "abc.md": "" }
        expect(compile(files)).toBe("[the thing](abc.md)")
    })

    test("support the escaped pipe used in tables", () => {
        const files = { "main.md": "| [[abc\\|x]] |", "abc.md": "" }
        expect(compile(files)).toBe("| [x](abc.md) |")
    })

    test("encode characters that would break the link", () => {
        const files = { "main.md": "[[a b (c)]]", "a b (c).md": "" }
        expect(compile(files)).toBe("[a b (c)](a%20b%20%28c%29.md)")
    })

    test("point to headings", () => {
        const files = { "main.md": "[[abc#My Part]]", "abc.md": "# My part" }
        expect(compile(files)).toBe("[abc#My Part](abc.md#My%20part)")
    })

    test("point to headings in the same note", () => {
        const files = { "main.md": "# Top\n[[#Top]]" }
        expect(compile(files)).toBe("# Top\n[#Top](#Top)")
    })

    test("in a partial embed point to the source if it isn't included", () => {
        const a = "# One\n[[#One]] [[#Two]]\n# Two\n2"
        expect(compile({ "main.md": "![[a#One]]", "a.md": a })).toBe(
            "# One\n[#One](#One) [#Two](a.md#Two)"
        )
        expect(compile({ "main.md": "![[a]]", "a.md": a })).toBe(
            "# One\n[#One](#One) [#Two](#Two)\n# Two\n2"
        )
    })

    test("can be customized", () => {
        const files = {
            "main.md": "![[mid]]",
            "mid.md": "[[abc#H]]",
            "abc.md": "# H"
        }
        const result = compile(files, {
            link: ({ target, heading, root, source }) =>
                `x:${target.path},${heading},${root.path},${source.path}`
        })
        expect(result).toBe("[abc#H](x:abc.md,H,main.md,mid.md)")
    })
})

describe("embeds", () => {
    test("insert content without frontmatter", () => {
        const files = {
            "main.md": "before\n\n![[abc]]\n\nafter",
            "abc.md": "---\na: 1\n---\n\nhello\n\n"
        }
        expect(compile(files)).toBe("before\n\nhello\n\nafter")
    })

    test("are recursive and may repeat", () => {
        const files = {
            "main.md": "![[a]] ![[b]]",
            "a.md": "a(![[b]])",
            "b.md": "b"
        }
        expect(compile(files)).toBe("a(b) b")
    })

    test("don't interpret special replacement patterns", () => {
        const files = { "main.md": "![[a]]", "a.md": "$& $1 $$" }
        expect(compile(files)).toBe("$& $1 $$")
    })

    test("wrap in the note's name with <>", () => {
        const files = { "main.md": "![[x/a b|<>]]", "x/a b.md": "hi" }
        expect(compile(files)).toBe("<a_b>\nhi\n</a_b>")
    })

    test("wrap in a custom tag", () => {
        const files = { "main.md": "![[a|<rules>]]", "a.md": "hi" }
        expect(compile(files)).toBe("<rules>\nhi\n</rules>")
    })

    test("ignore other aliases", () => {
        const files = { "main.md": "![[a|label]]", "a.md": "hi" }
        expect(compile(files)).toBe("hi")
    })

    test("use autoTag unless a tag is given", () => {
        const files = { "main.md": "![[a]]\n![[a|<b>]]", "a.md": "hi" }
        expect(compile(files, { autoTag: note => `auto-${note.name}` })).toBe(
            "<auto-a>\nhi\n</auto-a>\n<b>\nhi\n</b>"
        )
    })

    test("insert a single section", () => {
        const files = {
            "main.md": "![[a#Two]]",
            "a.md": "# One\n1\n# Two\n2\n## Sub\n3\n# Three\n4"
        }
        expect(compile(files)).toBe("# Two\n2\n## Sub\n3")
    })

    test.each([
        ["Sub", "## Sub\n1"],
        ["Two#Sub", "## Sub\n2"],
        ["Two#Deep", "#### Deep\n3"],
        ["Two#Sub#Deep", "#### Deep\n3"]
    ])("find a repeated heading by its parents: %s", (path, expected) => {
        const a = "# One\n## Sub\n1\n# Two\n## Sub\n2\n#### Deep\n3"
        const result = compile({ "main.md": `![[a#${path}]]`, "a.md": a })
        expect(result.startsWith(expected)).toBe(true)
    })

    test("keep letters from any language in tags", () => {
        const files = {
            "main.md": "![[שלום|<>]]\n![[мир 1|<>]]",
            "שלום.md": "a",
            "мир 1.md": "b"
        }
        expect(compile(files)).toBe("<שלום>\na\n</שלום>\n<мир_1>\nb\n</мир_1>")
    })

    test.each([
        ["- ![[a]]\n- x", "- 1\n\n  2\n- x"],
        ["10. ![[a]]", "10. 1\n\n    2"],
        ["-\t![[a]]", "-\t1\n\n \t2"],
        ["- x\n  - y\n\n    ![[a]]", "- x\n  - y\n\n    1\n\n    2"],
        ["> ![[a]]", "> 1\n>\n> 2"],
        ["> [!note]\n> ![[a]]", "> [!note]\n> 1\n>\n> 2"],
        ["> - ![[a]]", "> - 1\n>\n>   2"],
        ["- > ![[a]]", "- > 1\n  >\n  > 2"],
        ["- ![[a|<>]]", "- <a>\n  1\n\n  2\n  </a>"],
        ["- ![[b]]", "- > 1\n  >\n  > 2"],
        ["x ![[a]]", "x 1\n\n2"]
    ])("stay inside lists and quotes: %j", (main, expected) => {
        const files = { "main.md": main, "a.md": "1\n\n2", "b.md": "> ![[a]]" }
        expect(compile(files)).toBe(expected)
    })
})

describe("references to tags", () => {
    test("resolve to the tag, even before the embed", () => {
        const files = { "main.md": "[[a]]\n![[a|<>]]\n[[a|x]]", "a.md": "hi" }
        expect(compile(files)).toBe("<a>\n<a>\nhi\n</a>\n<a>")
    })

    test("work for sections wrapped in a tag", () => {
        const files = {
            "main.md": "[[a#S]] [[a]]\n![[a#S|<x>]]",
            "a.md": "# S\nhi"
        }
        expect(compile(files)).toBe("<x> [a](a.md)\n<x>\n# S\nhi\n</x>")
    })

    test("work between sibling embeds", () => {
        const files = {
            "main.md": "![[intro]]\n![[flow|<>]]",
            "intro.md": "Run [[flow]]",
            "flow.md": "go"
        }
        expect(compile(files)).toBe("Run <flow>\n<flow>\ngo\n</flow>")
    })
})

describe("tag headings", () => {
    test("wrap everything under them", () => {
        const body = [
            "# (abc)",
            "hello world",
            "## other section",
            "foo",
            "### (inner_section)",
            "bar"
        ].join("\n")
        expect(compile({ "main.md": body })).toBe(
            [
                "<abc>",
                "hello world",
                "## other section",
                "foo",
                "<inner_section>",
                "bar",
                "</inner_section>",
                "</abc>"
            ].join("\n")
        )
    })

    test("end at the next heading of the same level", () => {
        const files = { "main.md": "# (a)\n1\n\n# (b)\n\n# C\n" }
        expect(compile(files)).toBe("<a>\n1\n</a>\n\n<b>\n</b>\n\n# C\n")
    })

    test("close in order when nested and empty", () => {
        expect(compile({ "main.md": "# (a)\n## (b)" })).toBe(
            "<a>\n<b>\n</b>\n</a>"
        )
    })

    test("leave headings that can't be tags", () => {
        const body = "# ((Some Title))"
        expect(compile({ "main.md": body })).toBe(body)
    })

    test("work right after a line with a tag", () => {
        expect(compile({ "main.md": "<x>\n# (a)\n1" })).toBe(
            "<x>\n<a>\n1\n</a>"
        )
    })

    test("are linked by tag when present in the output", () => {
        const files = {
            "main.md": "[[#(a)]] [[inc#(b)]] [[out#(c)]]\n\n![[inc]]\n# (a)\n1",
            "inc.md": "# (b)\n2",
            "out.md": "# (c)"
        }
        expect(compile(files)).toBe(
            "<a> <b> [out#(c)](out.md#%28c%29)\n\n<b>\n2\n</b>\n<a>\n1\n</a>"
        )
    })
})

describe("text that isn't compiled", () => {
    test.each([
        ["fenced code", "```\n![[nope]] %%x%%\n```"],
        ["fenced code after a tag", "<x>\n```\n[[nope]]\n```\n</x>"],
        ["inline code", "`[[nope]]`"],
        ["escaped references", "\\[[nope]]"],
        ["unclosed comments", "100%% sure"],
        ["formatting", "* a\n+ b\n\n\n__c__  \n\\<tag>\n***\n"]
    ])("%s", (_, body) => {
        expect(compile({ "main.md": body })).toBe(body)
    })
})

describe("comments", () => {
    test("are removed along with anything in them", () => {
        const body = "a %%[[nope]]%%b\n%%\n# (x)\n```\n%%\n```\n%%\nc"
        expect(compile({ "main.md": body })).toBe("a b\n\nc")
    })
})

describe("frontmatter", () => {
    test("is parsed and kept as written", () => {
        const text = "---\napplyTo: ${TS_FILES}\nlist: [ 1,2 ]\n---\nhi\n"
        const result = Vault.fromFiles({ "a.md": text }).compile("a")
        expect(result.frontmatter).toEqual({
            applyTo: "${TS_FILES}",
            list: [1, 2]
        })
        expect(result.text).toBe(text)
        expect(result.body).toBe("hi\n")
    })

    test("handles Windows line endings and a byte order mark", () => {
        const text = "\uFEFF---\r\na: 1\r\n---\r\nhi"
        const result = Vault.fromFiles({ "a.md": text }).compile("a")
        expect(result.frontmatter).toEqual({ a: 1 })
        expect(result.body).toBe("hi")
    })

    test("may be empty", () => {
        const result = Vault.fromFiles({ "a.md": "---\n---\nhi" }).compile("a")
        expect(result.frontmatter).toEqual({})
        expect(result.body).toBe("hi")
    })

    test.each(["---\na: [\n---\n", "---\n- a\n---\n"])("rejects %j", text => {
        expect(errorOf({ "main.md": text })).toMatchObject({
            code: "invalid-frontmatter",
            location: { path: "main.md" }
        })
    })
})

describe("finding notes", () => {
    const vault = Vault.fromFiles({
        "rules.md": "",
        "a/rules.md": "",
        "a/x/main.md": "",
        "b/main.md": "",
        "b/Other.md": "",
        "b/not-other.md": ""
    })

    test.each([
        ["rules", "rules.md"],
        ["a/rules", "a/rules.md"],
        ["x/main", "a/x/main.md"],
        ["/b/main.md", "b/main.md"],
        ["other", "b/Other.md"]
    ])("%s", (target, path) => {
        expect(vault.find(target).path).toBe(path)
    })

    test("relative to another note", () => {
        const from = vault.find("a/x/main")
        expect(vault.find("../rules", from).path).toBe("a/rules.md")
        expect(() => vault.find("./other", from)).toThrow("No note matches")
        const top = vault.find("rules")
        expect(() => vault.find("./main", top)).toThrow("No note matches")
    })
})

describe("templates", () => {
    const files = {
        "main.x.md": "[[part]] [[part.x]]\n![[part.x|<>]]",
        "part.x.md": "new",
        "part.md": "old"
    }

    test("are used instead of their previous output", () => {
        expect(compile(files)).toBe("<part> <part>\n<part>\nnew\n</part>")
    })

    test("are linked by their compiled path", () => {
        const main = "[[part]] [[part.x]] [[part.x.md]]"
        expect(compile({ ...files, "main.x.md": main })).toBe(
            "[part](part.md) [part](part.md) [part.md](part.md)"
        )
    })
})

describe("errors", () => {
    test("missing note, with its location", () => {
        const error = errorOf({ "main.md": "---\na: 1\n---\n\n[[nope]]" })
        expect(error.code).toBe("note-not-found")
        expect(error.message).toBe('main.md:5: No note matches "nope"')
    })

    test("in an embed point to the embedded note", () => {
        const error = errorOf({ "main.md": "![[a]]", "a.md": "\n![[nope]]" })
        expect(error.location).toEqual({ path: "a.md", line: 2 })
    })

    test("ambiguous note", () => {
        const error = errorOf({
            "main.md": "[[x]]",
            "a/x.md": "",
            "b/x.md": ""
        })
        expect(error.code).toBe("note-ambiguous")
        expect(error.message).toContain("a/x.md, b/x.md")
    })

    test.each<[string, Files]>([
        ["self", { "main.md": "![[main]]" }],
        ["mutual", { "main.md": "![[a]]", "a.md": "![[main]]" }],
        ["own section", { "main.md": "# A\n![[#A]]" }],
        ["own section from above", { "main.md": "![[#A]]\n# A\n![[#A]]" }]
    ])("embed cycle: %s", (_, files) => {
        expect(errorOf(files).code).toBe("embed-cycle")
    })

    test("embedding another section of the same note is fine", () => {
        const files = { "main.md": "# A\n![[#B]]\n# B\nb" }
        expect(compile(files)).toBe("# A\n# B\nb\n# B\nb")
    })

    test.each([
        ["[[a#nope]]", "heading-not-found"],
        ["[[a#nope#A]]", "heading-not-found"],
        ["[[a#^block]]", "invalid-reference"],
        ["[[]]", "invalid-reference"]
    ])("%s", (body, code) => {
        expect(errorOf({ "main.md": body, "a.md": "# A" }).code).toBe(code)
    })
})
