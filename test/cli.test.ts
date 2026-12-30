import { execFile } from "node:child_process"
import {
    mkdir,
    mkdtemp,
    readdir,
    readFile,
    rm,
    writeFile
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, beforeEach, expect, test } from "vitest"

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

test("writes compiled notes, skipping dot-folders", async () => {
    await write({
        "a.md": "![[_b.sec]]",
        "x/_b.sec.md": "hi",
        ".trash/a.md": "[[nope]]"
    })
    const out = join(dir, "out")
    const result = await run(vault, "--out", out, "--tag-suffix", ".sec")
    expect(result.code).toBe(0)
    expect((await readdir(out)).sort()).toEqual(["a.md", "x"])
    expect(await readFile(join(out, "a.md"), "utf-8")).toBe("<b>\nhi\n</b>")
})

test("prints a single note", async () => {
    await write({ "a.md": "![[b]]", "b.md": "hi" })
    expect(await run(vault, "a", "--stdout")).toMatchObject({
        code: 0,
        stdout: "hi"
    })
})

test("compiles templates beside themselves by default", async () => {
    await write({ "x/a.x.md": "![[b]]", "x/a.md": "old", "b.md": "[[a]]" })
    for (const _ of ["first", "again"]) {
        expect((await run(vault)).code).toBe(0)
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
    expect((await run(vault, "--out", out)).code).toBe(0)
    expect(await readdir(out)).toEqual(["a.md"])
    expect(await readFile(join(out, "a.md"), "utf-8")).toBe("hi")
})

test("never overwrites a note that isn't a template", async () => {
    await write({ "a.md": "![[b]]", "b.x.md": "hi" })
    expect((await run(vault, "a")).code).toBe(2)
    expect(await readFile(join(vault, "a.md"), "utf-8")).toBe("![[b]]")
})

test("refuses output that differs only by case from a note", async () => {
    await write({ "Foo.x.md": "new", "foo.md": "mine" })
    for (const args of [[], ["--check"], ["--out", join(dir, "out")]]) {
        const result = await run(vault, ...args)
        expect(result.code).toBe(1)
        expect(result.stderr).toContain("differs only by case from foo.md")
    }
    expect(await readFile(join(vault, "foo.md"), "utf-8")).toBe("mine")
    expect(await readdir(dir)).toEqual(["vault"])
})

test("says when there are no templates", async () => {
    await write({ "a.md": "hi" })
    const result = await run(vault)
    expect(result.code).toBe(1)
    expect(result.stderr).toContain("No templates")
})

test("rejects conflicting modes", async () => {
    await write({ "a.md": "hi" })
    expect((await run(vault, "a", "--check", "--stdout")).code).toBe(2)
})

test("reports each problem once and writes nothing", async () => {
    await write({ "a.md": "![[b]]", "b.md": "[[nope]]", "c.md": "fine" })
    const result = await run(vault, "--out", join(dir, "out"))
    expect(result.code).toBe(1)
    expect(result.stderr.match(/b\.md:1: No note matches/g)).toHaveLength(1)
    expect(await readdir(dir)).toEqual(["vault"])
})

test("refuses to write into the vault", async () => {
    await write({ "a.md": "hi" })
    expect((await run(vault, "--out", vault)).code).toBe(2)
    expect((await run(vault, "--out", join(vault, "out"))).code).toBe(2)
})

test("refuses an empty output folder", async () => {
    await write({ "a.md": "hi" })
    const result = await run(vault, "--out", "")
    expect(result.code).toBe(2)
    expect(result.stderr).toContain("--out can't be empty")
})
