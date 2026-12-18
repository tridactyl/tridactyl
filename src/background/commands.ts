import { useractions } from "@src/background/user_actions"
import * as config from "@src/lib/config"
import * as keyseq from "@src/lib/keyseq"
import * as controller from "@src/lib/controller"

function canonicalBindings(bindings: Record<string, string>) {
    const entries = Object.entries(bindings)
    return new Map(
        entries.map(([key, value]) => [keyseq.canonicaliseMapstr(key), value]),
    )
}

function makelistener(commands: Array<browser.commands.Command>) {
    return (command_name: string) => {
        const command = commands.filter(c => c.name == command_name)[0]
        const key = keyseq.mozMapToMinimalKey(command.shortcut).toMapstr()
        const bindings = config.get("browsermaps")
        const binding = bindings[key] ?? canonicalBindings(bindings).get(key)
        if (!binding) return
        const [excmd, ...exargs] = binding.split(" ")
        if (excmd in useractions) return useractions[excmd](...exargs)
        return controller.acceptExCmd([excmd, ...exargs].join(" "))
    }
}

let listener

export async function updateListener() {
    listener !== undefined &&
        browser.commands.onCommand.removeListener(listener)
    listener = makelistener(await browser.commands.getAll())
    browser.commands.onCommand.addListener(listener)
    return listener
}

export async function pullConfigAndSyncBindings() {
    const previous = await config.getAsync("browsermaps")
    const previousBindings = canonicalBindings(previous)
    await config.pull()
    const bindings = canonicalBindings(config.get("browsermaps"))
    const missing = new Set(bindings.keys())
    const available: string[] = []

    try {
        for (const { name, shortcut } of await browser.commands.getAll()) {
            const key = keyseq.mozMapToMinimalKey(shortcut).toMapstr()
            missing.delete(key)
            if (shortcut && (!previousBindings.has(key) || bindings.has(key)))
                continue
            if (shortcut) await browser.commands.update({ name, shortcut: "" })
            available.push(name)
        }
        for (const key of missing) {
            const name = available.shift()
            if (!name) throw new Error("No browser shortcut slots are free.")
            const [minimalKey] = keyseq.mapstrToKeyseq(key)
            const shortcut = keyseq.minimalKeyToMozMap(minimalKey)
            await browser.commands.update({ name, shortcut })
        }
    } finally {
        await updateListener()
    }
}
