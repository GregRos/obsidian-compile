import { watch } from "chokidar"
import { once } from "node:events"
import { existsSync, type Stats } from "node:fs"
import { relative, sep } from "node:path"

const debounceMs = 200

/** Skips what `Vault.load` skips. */
function isIgnored(path: string, stats?: Stats) {
    const folders = path.split(sep)
    if (folders.some(x => x === "node_modules" || /^\.[^.]/.test(x))) {
        return true
    }
    return !!stats?.isFile() && !path.endsWith(".md")
}

/** Whether this is the output of a template beside it. */
function isGenerated(path: string) {
    return existsSync(path.replace(/\.md$/, ".x.md"))
}

function report(error: unknown) {
    console.error(error instanceof Error ? error.message : error)
}

/**
 * Runs `build` now, and again whenever a note in the vault changes. Builds never
 * overlap. If the first one throws, watching stops. Later errors are printed.
 */
export async function watchVault(root: string, build: () => Promise<unknown>) {
    const watcher = watch(root, {
        ignoreInitial: true,
        ignored: (path, stats) => isIgnored(relative(root, path), stats)
    })
    let timer: NodeJS.Timeout | undefined
    // Watching starts before the first build, so no change is missed.
    let queue = once(watcher, "ready").then(build)
    watcher.on("error", report)
    watcher.on("all", (event, path) => {
        if (event === "addDir" || event === "unlinkDir") return
        // Writing the output must not cause another build.
        if (event !== "unlink" && isGenerated(path)) return
        clearTimeout(timer)
        timer = setTimeout(() => {
            queue = queue.then(build).catch(report)
        }, debounceMs)
    })
    try {
        await queue
    } catch (error) {
        clearTimeout(timer)
        await watcher.close()
        throw error
    }
    console.error(`Watching ${root} for changes`)
}
