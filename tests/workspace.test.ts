import { expect, test } from "bun:test"
import { Host } from "../adapters/opencode.ts"

function workspaceHost() {
	const sessions: Record<string, { location: { directory: string } }> = {
		main: { location: { directory: "/work/repo" } },
		child: { location: { directory: "/work/other" } },
	}
	const saved = { bySession: {} as Record<string, string>, origins: {} as Record<string, string> }
	const switches: Array<[string, string | undefined]> = []
	const host = Object.create(Host.prototype) as Host
	Object.assign(host, {
		session: "main",
		ctx: { location: { directory: "/work/fallback" }, data: { session: { get: (id: string) => sessions[id] } } },
		choices: [saved, async (update: (draft: typeof saved) => void) => update(saved)],
		switch: (id: string, directory: string | undefined) => switches.push([id, directory]),
	})
	return { host, sessions, saved, switches }
}

test("workspace automatically follows the requested session and falls back while loading", () => {
	const { host } = workspaceHost()
	expect(host.directory("main")).toBe("/work/repo")
	expect(host.directory("child")).toBe("/work/other")
	expect(host.directory("loading")).toBe("/work/fallback")
})

test("manual repository choice applies immediately but no longer overrides a moved session", async () => {
	const { host, sessions, switches } = workspaceHost()
	await host.choose("main", "/work/worktree")
	expect(host.directory("main")).toBe("/work/worktree")
	expect(switches).toEqual([["main", "/work/worktree"]])
	sessions.main!.location.directory = "/work/moved"
	expect(host.directory("main")).toBe("/work/moved")
	expect(host.directory("child")).toBe("/work/other")
})

test("legacy choices outside the session workspace do not pin automatic detection", () => {
	const { host, saved } = workspaceHost()
	saved.bySession.main = "/work/old-repo"
	expect(host.directory("main")).toBe("/work/repo")
	saved.bySession.main = "/work/repo/nested"
	expect(host.directory("main")).toBe("/work/repo/nested")
	saved.bySession.main = "/work/repository"
	expect(host.directory("main")).toBe("/work/repo")
})

test("choosing a background session repository does not change the active workspace", async () => {
	const { host, switches } = workspaceHost()
	await host.choose("child", "/work/other/nested")
	expect(host.directory("child")).toBe("/work/other/nested")
	expect(switches).toEqual([])
})
