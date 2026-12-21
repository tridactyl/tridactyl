// Synchronous version of runtime.getPlatformInfo()
// Not as exhaustive as the real thing
// Will return undefined if it can't work it out
export function getPlatformOs(): browser.runtime.PlatformOs {
    const platform = navigator.platform
    const mapping = {
        win: "Win",
        openbsd: "BSD",
        mac: "Mac",
        linux: "Linux",
    }
    return Object.keys(mapping).find(os => platform.includes(mapping[os])) as browser.runtime.PlatformOs
}
