import * as config from "@src/lib/config"
import * as tts from "@src/lib/text_to_speech"
import xss from "xss"
import { isuuidv4 } from "@src/lib/math"
import readingTime from "reading-time/lib/reading-time"
import { staticThemes } from "@src/.metadata.generated"

const readerCsp =
    "default-src 'none'; script-src 'none'; object-src 'none'; frame-src 'none'; " +
    "form-action 'none'; connect-src 'none'; style-src 'self' 'unsafe-inline'; " +
    "img-src http: https: data:; media-src http: https:"
const readerContent =
    document.querySelector<HTMLIFrameElement>("#reader-content")
const allowedProtocols = new Set(["http:", "https:", "ftp:", "mailto:", "tel:"])

const articleText = () =>
    readerContent.contentDocument.querySelector("main")?.innerText
const controls = document.getElementById("reader-speech")
const listen = controls.querySelector<HTMLButtonElement>("#reader-listen")
const stop = controls.querySelector<HTMLButtonElement>("#reader-stop")
const status = controls.querySelector("span")
const synth = window.speechSynthesis
let current: SpeechSynthesisUtterance
let chunks: string[] = []

function updateControls() {
    listen.disabled = !current && !synth?.getVoices().length
    status.textContent = listen.disabled ? "No speech voices available" : ""
    stop.hidden = !chunks.length
    const action = !current || synth.paused ? "Resume" : "Pause"
    listen.textContent = chunks.length ? action : "Listen"
}

function readChunk() {
    if (!synth.getVoices().length) chunks = []
    current = chunks.length ? tts.readText(chunks[0]) : undefined
    updateControls()
    if (!current) return
    current.onpause = current.onresume = updateControls
    current.onend = current.onerror = (event: Event) => {
        if (current !== event.target) return
        if (event.type === "end") chunks.shift()
        else chunks = []
        readChunk()
        if (event.type === "error") status.textContent = "Speech failed"
    }
}

const stopSpeech = () => chunks.length && tts.doAction("stop")
window.addEventListener("tridactyl-tts", event => {
    if (!chunks.length) return
    const action = (event as CustomEvent<tts.Action>).detail
    // Firefox's Speech Dispatcher lacks pause. Resume repeats the short chunk.
    const uri = (current?.voice ?? synth.getVoices()[0])?.voiceURI
    if (action !== "stop" && !uri?.startsWith("urn:moz-tts:speechd:")) return
    event.preventDefault()
    if (action === "stop") chunks = []
    else if (!current) return action === "pause" ? undefined : readChunk()
    else if (action === "play") return
    current = undefined
    synth.cancel()
    updateControls()
})
window.addEventListener("pagehide", stopSpeech)
synth?.addEventListener("voiceschanged", updateControls)
stop.onclick = () => {
    stopSpeech()
    listen.focus()
}
listen.onclick = () => {
    if (chunks.length) return tts.doAction("playpause")
    if (synth.paused) tts.doAction("play")
    chunks = tts.speechChunks(articleText())
    readChunk()
}

async function updatePage() {
    stopSpeech()
    controls.hidden = true
    const hash = window.location.hash.substr(1)
    const isuuid = isuuidv4(hash)
    let encoded = hash
    if (isuuid) {
        const { readerCache = {} } =
            await browser.storage.local.get("readerCache")
        encoded = readerCache[hash]
    }
    const article =
        encoded == undefined
            ? {
                  title: "Reader page expired",
                  content:
                      "<p>Return to the original page with <code>:back</code> or by closing this tab, then run <code>:reader</code> again.</p>",
              }
            : JSON.parse(decodeURIComponent(atob(encoded)))
    article.content = xss(article.content, { stripIgnoreTag: true })
    const content = document.createElement("template")
    content.innerHTML = article.content
    content.content
        .querySelectorAll<HTMLAnchorElement | HTMLAreaElement>("a, area")
        .forEach(link => {
            const href = link.getAttribute("href")
            if (href?.startsWith("#")) link.target = "_self"
            else if (!allowedProtocols.has(link.protocol))
                link.removeAttribute("href")
            else if (link.target.toLowerCase() === "_blank")
                link.relList.add("noopener")
            else link.target = "_top"
        })
    if (article.image) {
        let coverUrl: URL | undefined
        try {
            coverUrl = new URL(article.image, article.link ?? document.baseURI)
        } catch {
            coverUrl = undefined
        }
        const cover = document.createElement("img")
        if (
            coverUrl !== undefined &&
            ["http:", "https:", "data:"].includes(coverUrl.protocol) &&
            !Array.from(content.content.querySelectorAll("img")).some(
                image => image.src === coverUrl.href,
            )
        ) {
            cover.src = coverUrl.href
            content.content.prepend(cover)
        }
    }
    article.content = content.innerHTML
    let headerHtml = ""
    if (article.title !== undefined) {
        const header = document.createElement("header")
        const title = document.createElement("h1")
        if (
            article.link !== undefined &&
            (await config.getAsync("readerurlintitle")) == "true" &&
            !(article.title ?? "").includes(article.link)
        ) {
            document.title =
                [article.site, article.title].filter(Boolean).join(": ") +
                " :: " +
                article.link
        } else {
            document.title = [article.site, article.title]
                .filter(Boolean)
                .join(": ")
        }
        title.textContent = article.title
        header.appendChild(title)
        if (article.author !== undefined) {
            const author = document.createElement("p")
            author.textContent = article.author
            header.appendChild(author)
        }
        const { text, words } = readingTime(content.content.textContent ?? "")
        const readingtime = document.createElement("p")
        readingtime.textContent = `${words} words, ${text}`
        header.appendChild(readingtime)
        headerHtml = header.outerHTML
    }
    const theme = await config.getAsync("theme")
    const themeCss =
        theme === "default"
            ? ""
            : staticThemes.includes(theme)
              ? `@import url("${browser.runtime.getURL("static/themes/" + theme + "/" + theme + ".css")}");`
              : (await config.getAsync("customthemes", theme)) || ""
    readerContent.onload = () => {
        controls.hidden = article.source || !encoded || !articleText()?.trim()
        updateControls()
    }
    readerContent.srcdoc = `<!doctype html><html lang="en" class="TridactylOwnNamespace"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${readerCsp}"><link rel="stylesheet" href="${browser.runtime.getURL("static/css/" + (article.source ? "viewsource.css" : "reader.css"))}"><link rel="stylesheet" href="${browser.runtime.getURL("static/css/content.css")}"><style>${themeCss}</style></head><body id="tridactyl-reader" dir="auto">${headerHtml}<main>${article.content}</main></body></html>`
    if (article.link !== undefined) {
        const link =
            (document.getElementById("tricanonlink") as HTMLLinkElement) ??
            document.createElement("link")
        link.rel = "canonical"
        link.id = "tricanonlink"
        link.href = article.link
        document.head.appendChild(link)
    } else {
        document.getElementById("tricanonlink")?.remove()
    }
    if (article.favicon !== undefined) {
        const icon = document.createElement("link")
        icon.rel = "icon"
        icon.href = article.favicon
        document.head.appendChild(icon)
    }
}

window.addEventListener("load", updatePage)
window.addEventListener("hashchange", updatePage)
config.addChangeListener("theme", updatePage)
