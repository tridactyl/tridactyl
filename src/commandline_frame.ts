/** # Command line functions
 *
 * This file contains functions to interact with the command line.
 *
 * If you want to bind them to keyboard shortcuts, be sure to prefix them with "ex.". For example, if you want to bind control-p to `prev_completion`, use:
 *
 * ```
 * bind --mode=ex <C-p> ex.prev_completion
 * ```
 *
 * Note that you can also bind Tridactyl's [editor functions](/static/docs/modules/_src_lib_editor_.html) in the command line.
 *
 * Contrary to the main tridactyl help page, this one doesn't tell you whether a specific function is bound to something. For now, you'll have to make do with `:bind` and `:viewconfig`.
 *
 * @packageDocumentation
 */
/** ignore this line */

/** Script used in the commandline iframe. Communicates with background. */

import * as SELF from "@src/commandline_frame"
import { CompletionSourceFuse } from "@src/completions"
import { AproposCompletionSource } from "@src/completions/Apropos"
import { AutocmdCompletionSource } from "@src/completions/Autocmd"
import { BindingsCompletionSource } from "@src/completions/Bindings"
import {
    BmarkCompletionSource,
    BookmarkFolderCompletionSource,
} from "@src/completions/Bmark"
import { CompositeCompletionSource } from "@src/completions/Composite"
import { ContainerCompletionSource } from "@src/completions/Container"
import { DialogCompletionSource } from "@src/completions/Dialog"
import { ExcmdCompletionSource } from "@src/completions/Excmd"
import { ExtensionsCompletionSource } from "@src/completions/Extensions"
import { FileSystemCompletionSource } from "@src/completions/FileSystem"
import { FindCompletionSource } from "@src/completions/Find"
import { GotoCompletionSource } from "@src/completions/Goto"
import { GuisetCompletionSource } from "@src/completions/Guiset"
import { GlossaryCompletionSource } from "@src/completions/Glossary"
import { HelpCompletionSource } from "@src/completions/Help"
import { HistoryCompletionSource } from "@src/completions/History"
import { PreferenceCompletionSource } from "@src/completions/Preferences"
import { RssCompletionSource } from "@src/completions/Rss"
import { SessionsCompletionSource } from "@src/completions/Sessions"
import { SettingsCompletionSource } from "@src/completions/Settings"
import { BufferCompletionSource } from "@src/completions/Tab"
import { TabAllCompletionSource } from "@src/completions/TabAll"
import { ThemeCompletionSource } from "@src/completions/Theme"
import { TabHistoryCompletionSource } from "@src/completions/TabHistory"
import { WindowCompletionSource } from "@src/completions/Window"
import { ProxyCompletionSource } from "@src/completions/Proxy"
import { contentState } from "@src/content/state_content"
import { theme } from "@src/content/styling"
import { expandAbbreviation, getCommandlineFns } from "@src/lib/commandline_cmds"
import * as tri_editor from "@src/lib/editor"
import "@src/lib/DANGEROUS-html-tagged-template"
import Logger from "@src/lib/logging"
import * as Messaging from "@src/lib/messaging"
import "@src/lib/number.clamp"
import * as genericParser from "@src/parsers/genericmode"
import * as perf from "@src/perf"
import state, * as State from "@src/state"
import * as R from "ramda"
import {
    MinimalKey,
    minimalKeyFromKeyboardEvent,
    guarded,
} from "@src/lib/keyseq"
import { TabGroupCompletionSource } from "@src/completions/TabGroup"
import { ProfileCompletionSource } from "@src/completions/Profile"

/** @hidden **/
const logger = new Logger("cmdline")

/** @hidden **/
const commandline_state = {
    activeCompletions: undefined as CompletionSourceFuse[],
    clInput: window.document.getElementById(
        "tridactyl-input",
    ) as HTMLInputElement,
    clear,
    cmdline_history_position: 0,
    completionsDiv: window.document.getElementById("completions"),
    fns: undefined as ReturnType<typeof getCommandlineFns>,
    getCompletion,
    getCompletions: () =>
        (commandline_state.activeCompletions || []).flatMap(source =>
            source.visibleCompletions(),
        ),
    getActiveCompletionSource,
    history,
    /** @hidden
     * This is to handle Escape key which, while the cmdline is focused,
     * ends up firing both keydown and input listeners. In the worst case
     * hides the cmdline, shows and refocuses it and replaces its text
     * which could be the prefix to generate a completion.
     * tl;dr TODO: delete this and better resolve race condition
     */
    isVisible: false,
    keyEvents: new Array<MinimalKey>(),
    refresh_completions,
    waitForCompletions,
    resolveCloseWaiters,
    state,
}

// first theming of commandline iframe
theme(document.querySelector(":root"))

/** @hidden **/
async function resizeArea() {
    if (commandline_state.isVisible) {
        if (document.activeElement !== commandline_state.clInput) focus()
        // Finish showing the results before a queued Enter can hide the frame.
        await Messaging.messageOwnTab("commandline_content", "show")
    }
}
window.addEventListener("tridactyl-refresh-completions", resizeArea)

/** @hidden
 * This is a bit loosely defined at the moment.
 * Should work so long as there's only one completion source per prefix.
 */
function getActiveCompletionSource(): CompletionSourceFuse | undefined {
    if (!commandline_state.activeCompletions) return undefined

    return commandline_state.activeCompletions.filter(
        ({ state, completion }) =>
            state === "normal" && completion !== undefined,
    )[0]
}

/** @hidden **/
function getCompletion(args_only = false): string | undefined {
    const activeSource = getActiveCompletionSource()
    if (!activeSource) return undefined
    return args_only ? activeSource.args : activeSource.completion
}

/** @hidden **/
export function enableCompletions() {
    if (!commandline_state.activeCompletions) {
        commandline_state.activeCompletions = [
            AutocmdCompletionSource,
            FindCompletionSource,
            BindingsCompletionSource,
            BmarkCompletionSource,
            BookmarkFolderCompletionSource,
            TabAllCompletionSource,
            BufferCompletionSource,
            ExcmdCompletionSource,
            ThemeCompletionSource,
            TabHistoryCompletionSource,
            CompositeCompletionSource,
            ContainerCompletionSource,
            DialogCompletionSource,
            FileSystemCompletionSource,
            GotoCompletionSource,
            GuisetCompletionSource,
            GlossaryCompletionSource,
            HelpCompletionSource,
            AproposCompletionSource,
            HistoryCompletionSource,
            PreferenceCompletionSource,
            RssCompletionSource,
            SessionsCompletionSource,
            SettingsCompletionSource,
            TabGroupCompletionSource,
            ProfileCompletionSource,
            WindowCompletionSource,
            ExtensionsCompletionSource,
            ProxyCompletionSource,
        ]
            .map(constructorr => {
                try {
                    return new constructorr(commandline_state.completionsDiv)
                } catch (e) {}
            })
            .filter(c => c)

        const fragment = document.createDocumentFragment()
        commandline_state.activeCompletions.forEach(comp =>
            fragment.appendChild(comp.node),
        )
        commandline_state.completionsDiv.appendChild(fragment)
        logger.debug(commandline_state.activeCompletions)
    }
}
/* document.addEventListener("DOMContentLoaded", enableCompletions) */

/** @hidden **/
const noblur = () => setTimeout(() => commandline_state.clInput.focus(), 0)

/** @hidden **/
const closeWaiters: (() => void)[] = []

/** @hidden **/
function waitForClose() {
    return new Promise<void>(resolve => closeWaiters.push(resolve))
}

/** @hidden **/
function resolveCloseWaiters() {
    closeWaiters.splice(0).forEach(resolve => resolve())
}

/** @hidden **/
export function focus() {
    const session = commandSession
    commandline_state.clInput.focus()
    commandline_state.clInput.removeEventListener("blur", noblur)
    commandline_state.clInput.addEventListener("blur", noblur)
    if (session.buffer) return
    // Keep frame keys behind page keys until the message arrives.
    session.buffer = []
    function replay(pageKeys: [MinimalKey, string][]) {
        if (session !== commandSession) return
        const frameKeys = session.buffer
        session.buffer = undefined
        for (const [key, raw] of pageKeys.concat(frameKeys)) {
            if (session !== commandSession) break
            // Messaging strips the MinimalKey prototype.
            handleKey(new MinimalKey(key.key, key), raw)
        }
    }
    Messaging.messageOwnTab("stop_buffering_page_keys").then(replay, error => {
        logger.error(error)
        replay([])
    })
}

/** @hidden **/
let HISTORY_SEARCH_STRING: string

/** @hidden
 * Command line keybindings
 **/
const keyParser = (keys: MinimalKey[]) =>
    genericParser.parser("exmaps", keys, false)
/** @hidden **/
let history_called = false
/** @hidden **/
let prev_cmd_called_history = false

function newSession() {
    return {
        pending: 0,
        buffer: undefined as [MinimalKey, string][] | undefined,
        queue: Promise.resolve(),
        refresh: Promise.resolve<void[]>([]),
        scheduled: undefined as Promise<void> | undefined,
        lastStart: -Infinity,
    }
}

let commandSession = newSession()
const nativeInsertFallbacks = new Map<object, () => boolean>()

function enqueue(action: () => unknown) {
    const session = commandSession
    session.pending++
    session.queue = session.queue
        .then(async () => {
            if (session !== commandSession) return
            history_called = false
            await action()
            if (session === commandSession) prev_cmd_called_history = history_called
        })
        .catch((error): void => void logger.error(error))
        .finally(() => session.pending--)
}

function handleKey(key: MinimalKey, raw: string, event?: Event) {
    commandline_state.keyEvents.push(key)
    const response = keyParser(commandline_state.keyEvents)
    commandline_state.keyEvents = response.keys
    const [funcname, ...args] = response.value?.startsWith("ex.")
        ? response.value.slice(3).split(/\s+/)
        : []
    const command =
        commandline_state.fns[funcname as keyof typeof commandline_state.fns]
    const fallback = nativeInsertFallbacks.get(command)
    const plain = !key.keyup && !(key.altKey || key.ctrlKey || key.metaKey)
    const native = event && commandSession.pending === 0
    const insertNatively =
        native && plain && raw.length === 1 && !args.length && fallback?.()
    if (!response.isMatch || insertNatively) {
        if (!key.keyup) prev_cmd_called_history = false
        if (native || !plain || (raw.length !== 1 && raw !== "Backspace")) return
        // Replay edits that Firefox could not apply in the focused input.
        event?.preventDefault()
        enqueue(() => {
            const input = commandline_state.clInput
            if (raw === "Backspace") tri_editor.delete_backward_char(input)
            else
                input.setRangeText(raw, input.selectionStart, input.selectionEnd, "end")
            clInputValueChanged()
        })
        return
    }
    event?.preventDefault()
    event?.stopImmediatePropagation()
    if (!response.value) return
    // Escape can cancel a selection waiting on a slow source.
    if (command === commandline_state.fns.hide_and_clear) {
        void commandline_state.fns.hide_and_clear()
    } else if (funcname) {
        const arg = args.length
            ? args.join(" ")
            : fallback && raw.length === 1
              ? raw
              : undefined
        enqueue(() => command(arg))
    } else {
        enqueue(() =>
            Messaging.messageOwnTab("controller_content", "acceptExCmd", [
                response.value,
                "commandline",
            ]),
        )
    }
}

for (const type of ["keydown", "keyup"]) {
    commandline_state.clInput.addEventListener(type, guarded(event => {
        const key = minimalKeyFromKeyboardEvent(event)
        if (commandSession.buffer) {
            event.preventDefault()
            event.stopImmediatePropagation()
            commandSession.buffer.push([key, event.key])
        } else {
            handleKey(key, event.key, event)
        }
    }), true)
}

const COMPLETION_THROTTLE_MS = 50

export function refresh_completions(exstr: string, fromInput = false) {
    const session = commandSession
    const result = session.refresh.then(async () => {
        if (session !== commandSession) return []
        if (fromInput && exstr !== commandline_state.clInput.value) return []
        const results = await refreshCompletions(exstr)
        if (session === commandSession) contentState.cmdline_filter = exstr
        return results
    })
    session.refresh = result.catch(error => {
        logger.error(error)
        return []
    })
    return result
}

async function waitForCompletions() {
    const session = commandSession
    let round: typeof session.refresh
    do {
        if (session.scheduled !== undefined) await session.scheduled
        round = session.refresh
        await round
    } while (session.scheduled !== undefined || round !== session.refresh)
    return session === commandSession
}

function refreshCompletions(exstr: string) {
    const session = commandSession
    if (!commandline_state.activeCompletions) enableCompletions()
    // We can't use the regular logging mechanism because the user is using the command line.
    return Promise.all(
        commandline_state.activeCompletions.map(comp =>
            comp
                .filter(exstr)
                .then(() => {
                    if (session === commandSession && comp.shouldRefresh()) {
                        return resizeArea()
                    }
                })
                .catch(err => {
                    comp.deselect()
                    comp.state = "hidden"
                    console.error(err)
                }),
        ),
    )
}

commandline_state.clInput.addEventListener("input", clInputValueChanged)

function clInputValueChanged() {
    contentState.current_cmdline = commandline_state.clInput.value
    contentState.cmdline_filter = ""
    const session = commandSession
    function updateCompletions() {
        session.scheduled = undefined
        if (session !== commandSession) return
        session.lastStart = performance.now()
        void refresh_completions(commandline_state.clInput.value, true)
    }
    // Run immediately when idle, otherwise retain one trailing refresh.
    if (session.scheduled !== undefined) return
    const delay = COMPLETION_THROTTLE_MS - (performance.now() - session.lastStart)
    if (delay <= 0) updateCompletions()
    else
        session.scheduled = new Promise<void>(resolve => setTimeout(resolve, delay))
            .then(updateCompletions)
}

/** @hidden **/
let cmdline_history_current = ""

/** @hidden
 * Clears the command line.
 * If you intend to close the command line after this, set evlistener to true in order to enable losing focus.
 *  Otherwise, no need to pass an argument.
 */
export function clear(evlistener = false) {
    if (evlistener) commandSession = newSession()
    if (evlistener) prev_cmd_called_history = false
    if (evlistener)
        commandline_state.clInput.removeEventListener("blur", noblur)
    commandline_state.clInput.value = ""
    commandline_state.cmdline_history_position = 0
    cmdline_history_current = ""
}
commandline_state.clear = clear

/** @hidden **/
async function history(n: number) {
    history_called = true

    if (!prev_cmd_called_history) {
        HISTORY_SEARCH_STRING = commandline_state.clInput.value
    }

    // Check for matches in history, removing duplicates
    const matches = R.reverse(
        R.uniq(R.reverse(await State.getAsync("cmdHistory"))),
    ).filter(key => key.startsWith(HISTORY_SEARCH_STRING))
    if (commandline_state.cmdline_history_position === 0) {
        cmdline_history_current = commandline_state.clInput.value
    }
    let clamped_ind =
        matches.length + n - commandline_state.cmdline_history_position
    clamped_ind = clamped_ind.clamp(0, matches.length)

    const pot_history = matches[clamped_ind]
    commandline_state.clInput.value =
        pot_history === undefined ? cmdline_history_current : pot_history
    clInputValueChanged()

    // if there was no clampage, update history position
    // there's a more sensible way of doing this but that would require more programmer time
    if (
        clamped_ind ===
        matches.length + n - commandline_state.cmdline_history_position
    )
        commandline_state.cmdline_history_position =
            commandline_state.cmdline_history_position - n
}
commandline_state.history = history

/** @hidden **/
export function fillcmdline(
    newcommand?: string,
    trailspace = true,
    ffocus = true,
    wait = false,
) {
    logger.debug(
        "commandline_frame fillcmdline(newcommand = " +
            newcommand +
            " trailspace = " +
            trailspace +
            " ffocus = " +
            ffocus +
            ")",
    )
    if (trailspace) commandline_state.clInput.value = newcommand + " "
    else commandline_state.clInput.value = newcommand
    commandline_state.isVisible = true
    const closed = wait ? waitForClose() : undefined
    let result = Promise.resolve([])
    // Focus is lost for some reason.
    if (ffocus) {
        focus()
        result = refresh_completions(commandline_state.clInput.value)
    }
    return wait ? result.then(() => closed) : result
}

/** @hidden **/
export function getContent() {
    return commandline_state.clInput.value
}

/** @hidden **/
export function editor_function(fn_name: keyof typeof tri_editor, ...args: string[]) {
    let result = Promise.resolve([])
    if (tri_editor[fn_name]) {
        tri_editor[fn_name](commandline_state.clInput, ...args)
        result = refresh_completions(commandline_state.clInput.value)
    } else {
        // The user is using the command line so we can't log message there
        // logger.error(`No editor function named ${fn_name}!`)
        console.error(`No editor function named ${fn_name}!`)
    }
    return result
}

Messaging.addListener("commandline_frame", Messaging.attributeCaller(SELF))
logger.debug("Added commandline_frame message listener")

/** @namespace */
export const commandlineFns = getCommandlineFns(commandline_state)
commandline_state.fns = commandlineFns
nativeInsertFallbacks.set(
    commandline_state.fns.insert_character_or_completion,
    () => {
        if (getCompletion()) return false
        expandAbbreviation(commandline_state.clInput)
        return true
    },
)
Messaging.addListener(
    "commandline_cmd",
    Messaging.attributeCaller(commandline_state.fns),
)

// Listen for statistics from the commandline iframe and send them to
// the background for collection. Attach the observer to the window
// object since there's apparently a bug that causes performance
// observers to be GC'd even if they're still the target of a
// callback.
window["tri"] = Object.assign(window.tri || {}, {
    perfObserver: perf.listenForCounters(),
})

Messaging.messageOwnTab("commandline_frame_ready_to_receive_messages", window.name)
