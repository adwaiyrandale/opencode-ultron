import { expect, test } from "bun:test"
import { Host } from "../adapters/opencode.ts"

test("child navigation returns to the originating session and preserves panel selection", () => {
	const routes: Array<{ type: string; sessionID: string }> = []
	const opened: string[] = []
	const host = Object.create(Host.prototype) as Host
	Object.assign(host as object, {
		returning: new Map(),
		selection: new Map(),
		ctx: {
			ui: {
				router: { navigate: (route: { type: string; sessionID: string }) => routes.push(route) },
				panel: { open: (panel: string) => { opened.push(panel); return true } },
			},
		},
	})

	host.selectPanel("parent", "ultron.timeline", "blocked-child")
	host.goTo("parent", "blocked-child", "ultron.timeline")
	expect(routes.at(-1)).toEqual({ type: "session", sessionID: "blocked-child" })
	expect(host.hasOrigin("blocked-child")).toBe(true)
	expect(host.returnTo("blocked-child")).toBe(true)
	expect(routes.at(-1)).toEqual({ type: "session", sessionID: "parent" })
	expect(opened).toEqual(["ultron.timeline"])
	expect(host.selectPanel("parent", "ultron.timeline")).toBe("blocked-child")
	expect(host.hasOrigin("blocked-child")).toBe(false)
})
