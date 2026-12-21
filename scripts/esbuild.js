const esbuild = require('esbuild')

// Load article extraction only when readerurl needs it.
esbuild.build({
    entryPoints: ["defuddle"],
    bundle: true,
    format: "esm",
    sourcemap: true,
    target: "firefox68",
    outfile: "buildtemp/defuddle.js",
}).catch(() => process.exit(1))

for (let f of ["content", "background", "help", "newtab", "reader", "commandline_frame", "qrCodeGenerator", "browser_action_popup"]) {
        esbuild.build({
        entryPoints: [`src/${f}.ts`],
        bundle: true,
        sourcemap: true,
        target: "firefox68",
        outfile: `buildtemp/${f}.js`,
    }).catch(() => process.exit(1))
}
