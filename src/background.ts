/** Background script entry point. */

/* tslint:disable:import-spacing */

import * as proxy_background from "@src/lib/browser_proxy_background"
import * as controller from "@src/lib/controller"
import { omniscient_controller } from "@src/lib/omniscient_controller"
import * as perf from "@src/perf"
import { listenForCounters, statsLogger } from "@src/perf"
import * as messaging from "@src/lib/messaging"
import { messageTabChanges } from "@src/background/tab_changes"
import * as excmds_background from "@src/.excmds_background.generated"
import { CmdlineCmds } from "@src/background/commandline_cmds"
import { EditorCmds } from "@src/background/editor"
import * as convert from "@src/lib/convert"
import * as config from "@src/lib/config"
import * as dom from "@src/lib/dom"
import * as download_background from "@src/background/download_background"
import * as itertools from "@src/lib/itertools"
import * as keyseq from "@src/lib/keyseq"
import * as request from "@src/lib/requests"
import * as native from "@src/lib/native"
import state from "@src/state"
import * as webext from "@src/lib/webext"
import { AutoContain } from "@src/lib/autocontainers"
import * as extension_info from "@src/lib/extension_info"
import * as omnibox from "@src/background/omnibox"
import * as R from "ramda"
import * as webrequests from "@src/background/webrequests"
import * as commands from "@src/background/commands"
import * as browser_action from "@src/background/browser_action"
import * as meta from "@src/background/meta"
import * as Logging from "@src/lib/logging"
import * as Proxy from "@src/lib/proxy"
import { tabsProxy } from "@src/lib/tabs"

// Add various useful modules to the window for debugging
;(window as any).tri = Object.assign(Object.create(null), {
    messaging,
    excmds: excmds_background,
    convert,
    config,
    controller,
    dom,
    download_background,
    itertools,
    native,
    keyseq,
    request,
    state,
    webext,
    webrequests,
    l: (value: any) =>
        typeof value?.then === "function"
            ? value.then(console.log).catch(console.error)
            : console.log(value),
    contentLocation: window.location,
    R,
    perf,
    meta,
    tabs: tabsProxy,
})

import { HintingCmds } from "@src/background/hinting"
// Set up our controller to execute background-mode excmds. All code
// running from this entry point, which is to say, everything in the
// background script, will use the excmds that we give to the module
// here.
controller.setExCmds({
    "": excmds_background,
    ex: CmdlineCmds,
    text: EditorCmds,
    hint: HintingCmds,
})

// {{{ tri.contentLocation
let contentLocationCount = 0
function updateContentLocation(windowId = browser.windows.WINDOW_ID_CURRENT) {
    const myId = contentLocationCount + 1
    contentLocationCount = myId
    browser.tabs
        .query({ windowId, active: true })
        .then(t => {
            // Ignore stale queries when focus or active tabs change quickly.
            if (contentLocationCount === myId && t[0]?.url) {
                ;(window as any).tri.contentLocation = new URL(t[0].url)
            }
        })
        .catch(() => undefined)
}
browser.tabs.onActivated.addListener(() => updateContentLocation())
browser.windows.onFocusChanged.addListener(windowId => {
    if (windowId === browser.windows.WINDOW_ID_NONE) return
    updateContentLocation(windowId)
})

function updateProxyListener() {
    // Keep the startup listener until the stored configuration is available.
    const { proxies, subconfigs } = config.USERCONFIG
    const needed =
        !config.INITIALISED ||
        Object.keys(proxies ?? {}).length > 0 ||
        Object.keys(subconfigs ?? {}).some(k => subconfigs[k]?.proxies)
    const requests = browser.proxy.onRequest
    if (needed === requests.hasListener(Proxy.onRequestListener)) return
    if (needed) {
        requests.addListener(Proxy.onRequestListener, { urls: ["<all_urls>"] })
    } else {
        requests.removeListener(Proxy.onRequestListener)
    }
}
updateProxyListener()
config.getAsync("proxies").then(updateProxyListener)
config.addBeforeSaveListener(updateProxyListener)
config.addChangeListener("proxies", updateProxyListener)
config.addChangeListener("subconfigs", updateProxyListener)

/**
 * Let users disable Tridactyl by clicking the browserAction button
 */
browser.browserAction.onClicked.addListener(() => {
    const toIgnore = config.get("superignore") == "true" ? "false" : "true"
    const iconDetails = toIgnore == "true" ?
        { path : {
            "64": "static/logo/Tridactyl_red_64px.png",
            "100": "static/logo/Tridactyl_red_100px.png",
            "150": "static/logo/Tridactyl_red_150px.png",
        }} :
        { path: {
            "64": "static/logo/Tridactyl_64px.png",
            "100": "static/logo/Tridactyl_100px.png",
            "150": "static/logo/Tridactyl_150px.png",
        }}
    if (toIgnore == "true") {
        excmds_background.fillcmdline_notrail("Tridactyl disabled, refresh pages to take effect")
    } else {
        // TODO: work out how to send a notification even while Tridactyl is disabled
    }
    browser.browserAction.setIcon(iconDetails)
    config.set("superignore", toIgnore)
})

/**
 * Declare Tab Event Listeners
 */
const tabChangeListener = (command: string) => () => messageTabChanges(command)
browser.tabs.onRemoved.addListener(tabChangeListener("tab_close"))
// Fired when a tab is attached to a window, for example because it was moved between windows.
browser.tabs.onAttached.addListener(tabChangeListener("tab_attached"))
// Fired when a tab is created. Note that the tab's URL may not be set at the time this event fired.
browser.tabs.onCreated.addListener(tabChangeListener("tab_created"))
// Fired when a tab is detached from a window, for example because it is being moved between windows.
browser.tabs.onDetached.addListener(tabChangeListener("tab_detached"))
// Fired when a tab is moved within a window.
browser.tabs.onMoved.addListener(tabChangeListener("tab_moved"))
browser.tabs.onUpdated.addListener(
    tabChangeListener("tab_updated"),
    {
        properties: [
            "audible",
            "discarded",
            "favIconUrl",
            "hidden",
            "mutedInfo",
            "pinned",
            "title",
            "url",
        ],
    },
)
browser.tabs.onActivated.addListener(tabChangeListener("tab_activated"))

// Update on navigation too (but remember that sometimes people open tabs in the background :) )
browser.webNavigation.onDOMContentLoaded.addListener(() => {
    updateContentLocation()
})
const messageHistoryState = (details: { frameId: number; tabId: number }) => {
    if (details.frameId !== 0) return
    messaging.messageTab(details.tabId, "history_state").catch(() => undefined)
}
browser.webNavigation.onHistoryStateUpdated.addListener(messageHistoryState)
browser.webNavigation.onReferenceFragmentUpdated.addListener(messageHistoryState)
updateContentLocation()

// Prevent Tridactyl from being updated while it is running in the hope of fixing #290
browser.runtime.onUpdateAvailable.addListener(_ => undefined)

const autocmd_logger = new Logging.Logger("autocmds")
browser.runtime.onStartup.addListener(() => {
    config.getAsync("autocmds", "TriStart").then(aucmds => {
        const hosts = Object.keys(aucmds)
        // If there's only one rule and it's "all", no need to check the hostname
        if (hosts.length === 1 && hosts[0] === ".*") {
            autocmd_logger.debug(
                `TriStart matched ${hosts[0]}: ${aucmds[hosts[0]]}`,
            )
            controller.acceptExCmd(aucmds[hosts[0]])
        } else {
            native.run("hostname").then(hostname => {
                for (const host of hosts) {
                    if (new RegExp(host).exec(hostname.content)) {
                        autocmd_logger.debug(
                            `TriStart matched ${host}: ${aucmds[host]}`,
                        )
                        controller.acceptExCmd(aucmds[host])
                    }
                }
            })
        }
    })
})

// Nag people about updates.
// Hope that they're on a tab we can access.
config.getAsync("update", "nag").then(nag => {
    if (nag === true) excmds_background.updatecheck("auto_polite")
})

// }}}

// {{{ AUTOCOMMANDS

// We could use ev.previousTabId here, but that field is empty when a
// tab is closed, and we do want to run "TabLeft" commands when that
// happens. Instead, we assume that the user can only be in one tab at
// a time and the last tab we entered has to be the one we're leaving.
let curTab = null
browser.tabs.onActivated.addListener(ev => {
    const ignore = _ => _
    if (curTab !== null) {
        // messaging.messageTab failing can happen when leaving
        // privileged tabs (e.g. about:addons) or when the tab is
        // being closed.
        messaging
            .messageTab(curTab, "excmd_content", "loadaucmds", ["TabLeft"])
            .catch(ignore)
    }
    curTab = ev.tabId
    messaging
        .messageTab(curTab, "excmd_content", "loadaucmds", ["TabEnter"])
        .catch(ignore)
})

// Valid events listed here: https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/webRequest#Events
for (const requestEvent of webrequests.requestEvents) {
    config.getAsync("autocmds", requestEvent).then(aucmds => {
        if (!aucmds) return
        const patterns = Object.keys(aucmds)
        patterns.forEach(pattern =>
            webrequests.registerWebRequestAutocmd(
                requestEvent,
                pattern,
                aucmds[pattern],
            ),
        )
    })
}


// }}}

// {{{ AUTOCONTAINERS

extension_info.init()

const aucon = new AutoContain()

// Handle cancelled requests as a result of autocontain.
browser.webRequest.onCompleted.addListener(aucon.completedRequestListener, {
    urls: ["<all_urls>"],
    types: ["main_frame"],
})

browser.webRequest.onErrorOccurred.addListener(aucon.completedRequestListener, {
    urls: ["<all_urls>"],
    types: ["main_frame"],
})

// Contain autocmd.
browser.webRequest.onBeforeRequest.addListener(
    aucon.autoContain,
    { urls: ["<all_urls>"], types: ["main_frame"] },
    ["blocking"],
)

browser.tabs.onCreated.addListener(aucon.tabCreatedListener)
browser.tabs.onRemoved.addListener(aucon.tabRemovedListener)

// }}}

// {{{ PERFORMANCE LOGGING

const messages = {
    browser_action_background: {
        getState: browser_action.getState,
        toggle: browser_action.toggle,
    },
    config_background: {
        clear: config.clear,
        pull: config.pull,
        push: config.push,
        ready: () => config.getAsync().then(() => undefined),
        set: config.set,
        unset: config.unset,
    },
    excmd_background: excmds_background,
    controller_background: controller,
    performance_background: statsLogger,
    download_background: {
        downloadUrl: download_background.downloadUrl,
        downloadUrlAs: download_background.downloadUrlAs,
    },
    browser_proxy_background: { shim: proxy_background.shim },
    omniscient_background: omniscient_controller,
}
export type Messages = typeof messages

messaging.setupListener(messages)
// Listen for statistics from the background script and store
// them. Set this one up to log directly to the statsLogger instead of
// going through messaging.
const perfObserver = listenForCounters(statsLogger)
window.tri = Object.assign(window.tri || Object.create(null), {
    // Attach the perf observer to the window object, since there
    // appears to be a bug causing performance observers to be GC'd
    // even if they're still the target of a callback.
    perfObserver,
    // Also attach the statsLogger so we can access our stats from the
    // console.
    statsLogger,
})

// }}}

// {{{ OMNIBOX

omnibox.init()

// }}}

commands.updateListener()
browser_action.init()

// {{{ Obey Mozilla's orders https://github.com/tridactyl/tridactyl/issues/1800

native.unfixamo()

/// }}}
