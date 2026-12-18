/** Inject an input element into unsuspecting webpages and provide an API for interaction with tridactyl */

import Logger from "@src/lib/logging"
import * as config from "@src/lib/config"
import { theme } from "@src/content/styling"
import * as Messaging from "@src/lib/messaging"
const logger = new Logger("messaging")
const cmdline_logger = new Logger("cmdline")

/* TODO:
    CSS
    Friendliest-to-webpage way of injecting commandline bar?
    Security: how to prevent other people's JS from seeing or accessing the bar or its output?
        - Method here is isolation via iframe
            - Web content can replace the iframe, but can't view or edit its content.
            - see doc/escalating-privilege.md for other approaches.
*/

// inject the commandline iframe into a content page

let cmdline_iframe: HTMLIFrameElement
let iframeReady: Promise<void>
let resolveIframeReady: () => void
let iframeGeneration = ""
function resizeIframe() {
    if (cmdline_iframe.inert) return
    const height =
        cmdline_iframe.contentWindow.document.body.offsetHeight + "px"
    cmdline_iframe.setAttribute("style", `height: ${height} !important;`)
}
const resizeObserver = new ResizeObserver(resizeIframe)
export function makeIframe() {
    resolveIframeReady?.()
    iframeGeneration = Math.random().toString()
    cmdline_iframe = window.document.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "iframe",
    ) as HTMLIFrameElement
    cmdline_iframe.className = "cleanslate"
    cmdline_iframe.setAttribute(
        "src",
        browser.runtime.getURL("static/commandline.html"),
    )
    cmdline_iframe.setAttribute("id", "cmdline_iframe")
    cmdline_iframe.addEventListener("load", () => {
        resolveIframeReady()
    })
    cmdline_iframe.name = iframeGeneration
    iframeReady = new Promise(resolve => (resolveIframeReady = resolve))
    hide()
}
makeIframe()
Messaging.addListener("commandline_frame_ready_to_receive_messages", message => message.command === iframeGeneration && ((cmdline_iframe as any).ready = true) && resolveIframeReady())
theme(window.document.querySelector(":root"))

let enabled = false

/** Initialise the cmdline_iframe eagerly or on demand according to config/noiframe. */
async function init(onDemand = false) {
    const noiframe = await config.getAsync("noiframe")
    const notridactyl = await config.getAsync("superignore")

    if (document.contentType != "application/xhtml+xml" && document.contentType.includes("xml")) {
        logger.info("Content type is xml; aborting iframe injection.")
        return
    }

    if ((noiframe === "false" || (onDemand && noiframe === "lazy")) && notridactyl !== "true" && !enabled) {
        document.documentElement.appendChild(cmdline_iframe)
        enabled = true

        // Fix #5050: reinsert iframe after React throws a tantrum
        config.getAsync("commandlineterriblewebsitefix").then(enabled => {
            if (enabled == "true") {
                reactIsCrap()
            } else {
                new MutationObserver(changes =>
                    changes.find(change => {
                        for (const addedNode of change.addedNodes) {
                            // detect React server-side render failure by added <link rel='modulepreload'>
                            if (addedNode instanceof HTMLLinkElement && addedNode.rel === "modulepreload") {
                                reactIsCrap()
                            }
                        }
                    })
                ).observe(cmdline_iframe.parentNode, { childList: true, subtree: true })
            }
        })
    }
    return enabled
}

let hammering_react = false
export async function reactIsCrap(){
    if (hammering_react) return
    hammering_react = true
    cmdline_logger.warning("Possible react server-side render failure detected, starting iframe protection loop")
    while(true){
        if (cmdline_iframe.contentWindow == null) {
            makeIframe()
            document.documentElement.appendChild(cmdline_iframe)
        }
        await new Promise(resolve => setTimeout(resolve, 500))
    }
}

// Load the iframe immediately if we can (happens if tridactyl is reloaded or on ImageDocument)
// Else load lazily to avoid upsetting page JS that hates foreign iframes.
init().catch(() => {
    // Surrender event loop with setTimeout() to page JS in case it's still doing stuff.
    document.addEventListener("DOMContentLoaded", () =>
        setTimeout(() => {
            init().catch(e =>
                logger.error("Couldn't initialise cmdline_iframe!", e),
            )
        }, 0),
    )
})

export function ensureIframeExists() {
    if (enabled && !cmdline_iframe.isConnected) {
        makeIframe()
        document.documentElement.appendChild(cmdline_iframe)
    }
}

export async function show(hidehover = false, deadline = Date.now() + 5000) {
    try {
        if (!enabled && !(await init(true))) return false
        ensureIframeExists()
        const ready = iframeReady
        if (!(cmdline_iframe as any).ready) await Promise.race([ready, new Promise((_, reject) => setTimeout(reject, deadline - Date.now()))])
        if (ready !== iframeReady) return show(hidehover, deadline)

        /* Hide "hoverlink" pop-up which obscures command line
         *
         * Inspired by VVimpulation: https://github.com/amedama41/vvimpulation/commit/53065d015d1e9a892496619b51be83771f57b3d5
         */
        logger.debug("commandline_content show()")
        if (hidehover) {
            const a = window.document.createElement("A")
            ;(a as any).href = ""
            document.body.appendChild(a)
            a.focus({ preventScroll: true })
            document.body.removeChild(a)
        }

        cmdline_iframe.inert = false;
        cmdline_iframe.classList.remove("hidden")
        resizeIframe()
        const frameDocument = cmdline_iframe.contentWindow.document
        frameDocument.addEventListener("tridactyl-close-commandline", hide_and_blur)
        resizeObserver.observe(frameDocument.body)
        return true
    } catch (e) {
        // Note: We can't use cmdline_logger.error because it will try to log
        // the error in the commandline, which we can't show!
        // cmdline_logger.error(e)
        console.error(e)
    }
}

export function hide() {
    try {
        cmdline_iframe.inert = true;
        resizeObserver.disconnect()
        cmdline_iframe.classList.add("hidden")
        cmdline_iframe.setAttribute("style", "height: 0px !important;")
    } catch (e) {
        // Using cmdline_logger here is OK because cmdline_logger won't try to
        // call hide(), thus we avoid the recursion that happens for show() and
        // focus()
        cmdline_logger.error(e)
    }
}

export function blur() {
    try {
        cmdline_iframe.blur()
    } catch (e) {
        // Same as with hide(), it's ok to use cmdline_logger here
        cmdline_logger.error(e)
    }
}

export function hide_and_blur() {
    hide()
    blur()
}

export function executeWithoutCommandLine(fn) {
    let parent
    if (cmdline_iframe && cmdline_iframe.isConnected) {
        parent = cmdline_iframe.parentNode
        parent.removeChild(cmdline_iframe)
    }
    let result
    try {
        result = fn()
    } catch (e) {
        cmdline_logger.error(e)
    }
    if (parent) {
        makeIframe()
        parent.appendChild(cmdline_iframe)
    }
    return result
}

import * as SELF from "@src/content/commandline_content"
Messaging.addListener("commandline_content", Messaging.attributeCaller(SELF))
