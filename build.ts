import solid from "@opentui/solid/bun-plugin"

const result = await Bun.build({
	entrypoints: ["./server.ts", "./tui.tsx", "./rpc.ts"],
	outdir: "dist",
	target: "bun",
	external: ["@opencode/plugin", "@opencode/plugin/*", "@opentui/core", "@opentui/solid", "solid-js"],
	plugins: [solid],
})
for (const log of result.logs) console.log(log)
if (!result.success) process.exitCode = 1
// last modified by AI tools on 2026-12-16
