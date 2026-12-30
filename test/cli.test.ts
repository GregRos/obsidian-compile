import { execFile, spawn } from "node:child_process"
import {
    mkdir,
    mkdtemp,
    readdir,
    readFile,
    rm,
    writeFile
} from "node:fs/promises"
import { once } from "node:events"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

// Node runs the built file, so `yarn build` has to come first.
const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url))
let dir: string
let vault: string

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "obsidian-compile-"))
    vault = join(dir, "vault")
})
afterEach(() => rm(dir, { recursive: true }))

async function write(files: Record<string, string>) {
    for (const [path, text] of Object.entries(files)) {
        await mkdir(dirname(join(vault, path)), { recursive: true })
        await writeFile(join(vault, path), text)
    }
}

function run(...args: string[]) {
    return new Promise<{ code: number; stdout: string; stderr: string }>(
        done => {
            execFile(
                process.execPath,
                [cli, ...args],
                (error, stdout, stderr) =>
                    done({ code: Number(error?.code ?? 0), stdout, stderr })
            )
        }
    )
}

// Watching takes a while on slow machines.
vi.setConfig({ testTimeout: 30_000 })

/** Runs `watch` while `use` runs, passing it a function that gets the output. */
async function watching(
    args: string[],
    use: (log: () => string) => unknown,
    nodeArgs: string[] = []
) {
    const child = spawn(process.execPath, [
        ...nodeArgs,
        cli,
        "watch",
        vault,
        ...args
    ])
    const exited = once(child, "exit")
    let output = ""
    child.stderr.on("data", data => (output += data))
    try {
        await vi.waitFor(
            () => expect(output).toMatch(/Compiled|problem/),
            10_000
        )
        await use(() => output)
    } finally {
        child.kill()
        await exited
    }
}

function eventually(path: string, text: string) {
    return vi.waitFor(async () => {
        expect(await readFile(path, "utf-8")).toBe(text)
    }, 10_000)
}

test("writes compiled notes, skipping dot-folders", async () => {
    await write({
        "a.md": "![[_b.sec]]",
        "x/_b.sec.md": "hi",
        ".trash/a.md": "[[nope]]"
    })
    const out = join(dir, "out")
    const result = await run(
        "build",
        vault,
        "--out",
        out,
        "--tag-suffix",
        ".sec"
    )
    expect(result.code).toBe(0)
    expect((await readdir(out)).sort()).toEqual(["a.md", "x"])
    expect(await readFile(join(out, "a.md"), "utf-8")).toBe("<b>\nhi\n</b>")
})

test("prints a single note", async () => {
    await write({ "a.md": "![[b]]", "b.md": "hi" })
    expect(await run("build", vault, "a", "--stdout")).toMatchObject({
        code: 0,
        stdout: "hi"
    })
})

test("compiles templates beside themselves by default", async () => {
    await write({ "x/a.x.md": "![[b]]", "x/a.md": "old", "b.md": "[[a]]" })
    for (const _ of ["first", "again"]) {
        expect((await run("build", vault)).code).toBe(0)
        expect((await readdir(join(vault, "x"))).sort()).toEqual([
            "a.md",
            "a.x.md"
        ])
        const read = (path: string) => readFile(join(vault, path), "utf-8")
        expect(await read("x/a.md")).toBe("[a](a.md)")
        expect(await read("x/a.x.md")).toBe("![[b]]")
        expect(await read("b.md")).toBe("[[a]]")
    }
})

test("drops .x from file names with --out", async () => {
    await write({ "a.x.md": "hi", "a.md": "old" })
    const out = join(dir, "out")
    expect((await run("build", vault, "--out", out)).code).toBe(0)
    expect(await readdir(out)).toEqual(["a.md"])
    expect(await readFile(join(out, "a.md"), "utf-8")).toBe("hi")
})

test("never overwrites a note that isn't a template", async () => {
    await write({ "a.md": "![[b]]", "b.x.md": "hi" })
    expect((await run("build", vault, "a")).code).toBe(2)
    expect(await readFile(join(vault, "a.md"), "utf-8")).toBe("![[b]]")
})

test("refuses output that differs only by case from a note", async () => {
    await write({ "Foo.x.md": "new", "foo.md": "mine" })
    for (const args of [[], ["--check"], ["--out", join(dir, "out")]]) {
        const result = await run("build", vault, ...args)
        expect(result.code).toBe(1)
        expect(result.stderr).toContain("differs only by case from foo.md")
    }
    expect(await readFile(join(vault, "foo.md"), "utf-8")).toBe("mine")
    expect(await readdir(dir)).toEqual(["vault"])
})

test("says when there are no templates", async () => {
    await write({ "a.md": "hi" })
    const result = await run("build", vault)
    expect(result.code).toBe(1)
    expect(result.stderr).toContain("No templates")
})

test("rejects conflicting modes", async () => {
    await write({ "a.md": "hi" })
    expect((await run("build", vault, "a", "--check", "--stdout")).code).toBe(2)
})

test("reports each problem once and writes nothing", async () => {
    await write({ "a.md": "![[b]]", "b.md": "[[nope]]", "c.md": "fine" })
    const result = await run("build", vault, "--out", join(dir, "out"))
    expect(result.code).toBe(1)
    expect(result.stderr.match(/b\.md:1: No note matches/g)).toHaveLength(1)
    expect(await readdir(dir)).toEqual(["vault"])
})

test("refuses to write into the vault", async () => {
    await write({ "a.md": "hi" })
    expect((await run("build", vault, "--out", vault)).code).toBe(2)
    expect((await run("build", vault, "--out", join(vault, "out"))).code).toBe(
        2
    )
})

test("refuses an empty output folder", async () => {
    await write({ "a.md": "hi" })
    const result = await run("build", vault, "--out", "")
    expect(result.code).toBe(2)
    expect(result.stderr).toContain("--out can't be empty")
})

test.each([[[]], [["nope", "."]], [["build"]], [["watch"]]])(
    "rejects a missing or unknown command or vault: %j",
    async args => {
        expect((await run(...args)).code).toBe(2)
    }
)

test("doesn't touch output that hasn't changed", async () => {
    await write({ "a.x.md": "hi" })
    expect((await run("build", vault)).stderr).toContain("Compiled 1 note to")
    expect((await run("build", vault)).stderr).toContain(" | 0 changes")
})

test("watch rebuilds when a source changes, but not on its own output", async () => {
    await write({ "a.x.md": "![[b]]", "sub/b.md": "one" })
    await watching([], async log => {
        const out = join(vault, "a.md")
        await eventually(out, "one")
        await write({ "sub/b.md": "two" })
        await eventually(out, "two")
        await write({ "new/c.x.md": "[[b]]" })
        await eventually(join(vault, "new/c.md"), "[b](../sub/b.md)")
        // Long enough for another build to show up.
        await new Promise(done => setTimeout(done, 700))
        expect(log().match(/Compiled/g)).toHaveLength(3)
    })
})

test("watch keeps going after problems", async () => {
    await write({ "a.md": "![[b]]" })
    const out = join(dir, "out")
    await watching(["--out", out], async log => {
        expect(log()).toContain('No note matches "b"')
        await write({ "b.md": "hi" })
        await eventually(join(out, "a.md"), "hi")
        await rm(join(vault, "b.md"))
        await vi.waitFor(
            () => expect(log().match(/No note matches/g)).toHaveLength(2),
            10_000
        )
    })
})

test.each([1000, 20])(
    "watch replaces the last message in a terminal %i columns wide",
    async columns => {
        const setup = `process.stderr.isTTY=true;process.stderr.columns=${columns}`
        const terminal = ["--import", `data:text/javascript,${setup}`]
        const first = `Compiled 1 note to ${vault} | 1 change`
        const rows = Math.ceil(first.length / columns)
        for (const [args, separator] of [
            [[], `\n\x1b[${rows}A\x1b[0J`],
            [["--verbose"], "\n"]
        ] as const) {
            await rm(vault, { recursive: true, force: true })
            await write({ "a.x.md": "one" })
            await watching(
                [...args],
                async log => {
                    await write({ "a.x.md": "two" })
                    await vi.waitFor(
                        () =>
                            expect(log()).toContain(first + separator + first),
                        10_000
                    )
                },
                terminal
            )
        }
    }
)

test("watch rejects bad usage instead of waiting", async () => {
    await write({ "a.md": "hi" })
    expect((await run("watch", vault, "a", "--stdout")).code).toBe(2)
    expect((await run("watch", vault, "a")).code).toBe(2)
})
