import { Plugin } from "@opencode/plugin/tui"
import type { KeymapCommand } from "@opencode/plugin/tui/context"
import { ErrorBoundary, Show, createEffect, type JSX } from "solid-js"
import { Host, type Preferences } from "./adapters/opencode.ts"
import { Footer, Sidebar, SidebarBottom, sidebarMode } from "./dashboard.tsx"
import { chooseReview, Panel, type PanelKind } from "./panels.tsx"

const commands = [
	["ultron", "Agent inspector", "timeline"],
	["ultron-dashboard", "Dashboard", "dashboard"],
	["ultron-model", "Model details", "model"],
	["ultron-limits", "Provider limits", "limits"],
	["ultron-context", "Context window", "context"],
	["ultron-cache", "Prompt cache measurements", "cache"],
	["ultron-workspace", "Workspace and files", "workspace"],
	["ultron-reviews", "Review status and evidence", "reviews"],
	["ultron-status", "Plain status", "status"],
	["ultron-help", "Keyboard help and legend", "help"],
	["ultron-alerts", "Pending inputs and alerts", "alerts"],
] as const satisfies readonly [string, string, PanelKind][]

function Boundary(props: { children: JSX.Element }) {
	return <ErrorBoundary fallback={(_error, reset) =>
		<text onMouseUp={reset} wrapMode="none" truncate>Ultron view unavailable · reopen to retry</text>}>{props.children}</ErrorBoundary>
}

async function preferences(host: Host) {
	const [view, update] = host.preferences
	const settings = await host.ctx.ui.dialog.select<keyof Preferences>({
		title: "Ultron view settings",
		options: [
			{ title: "Motion", value: "motion", description: host.reducedMotion ? `${view.motion} (forced off)` : view.motion },
			{ title: "Sprite", value: "sprite", description: view.sprite },
			{ title: "Density", value: "density", description: `${view.density} · sidebar ${sidebarMode(host) ?? "hidden"}` },
			{ title: "Colors", value: "color", description: view.color },
			{ title: "Theme", value: "theme", description: view.theme },
			{ title: "Glyphs", value: "glyph", description: view.glyph },
			...(["sections", "agentsCollapsed", "footer", "notifications", "notifyThreads", "notifyBuild", "notifyGate", "notifyReview"] as const)
				.map((key) => ({ title: {
					sections: "Extra section details", agentsCollapsed: "Collapse agent tree", footer: "Prompt footer", notifications: "Review notifications",
					notifyThreads: "Notify: threads", notifyBuild: "Notify: builds", notifyGate: "Notify: quality gates", notifyReview: "Notify: approval and merge",
				}[key], value: key, description: view[key] ? "on" : "off" })),
		],
	})
	if (!settings) return
	const values = {
		motion: ["off", "subtle", "full"], sprite: ["auto", "show", "hide"], density: ["auto", "full", "compact"],
		color: ["auto", "mono"], theme: ["auto", "charcoal", "gruvbox"], glyph: ["unicode", "ascii"],
	} as const
	if (settings in values) {
		const key = settings as keyof typeof values
		const options = values[key] as readonly string[]
		const choice = await host.ctx.ui.dialog.select({ title: `Ultron · ${key}`, current: view[key], options: options.map((value) => ({ title: value, value })) })
		if (choice) await update((draft) => Object.assign(draft, { [key]: choice }))
	} else {
		await update((draft) => Object.assign(draft, { [settings]: !draft[settings] }))
	}
}

export default Plugin.define({
	id: "ultron",
	setup(ctx) {
		const host = new Host(ctx)
		const known = new Set<string>(commands.map(([, , kind]) => kind))
		const stops = [
			ctx.ui.slot({ append: "app", render: () => {
				createEffect(() => {
					const id = host.current()
					host.switch(id, id ? host.directory(id) : undefined)
				})
				return null
			} }),
			ctx.ui.slot({ prepend: "sidebar.content", render: (slot) =>
				<Boundary><Sidebar host={host} id={slot.sessionID} /></Boundary> }),
			ctx.ui.slot({ append: "sidebar.footer", render: (slot) =>
				<Boundary><SidebarBottom host={host} id={slot.sessionID} /></Boundary> }),
			ctx.ui.slot({ append: "prompt.footer.status", render: (slot) => <Boundary>
				<Show when={slot.sessionID && slot.mode === "normal"}><Footer host={host} id={slot.sessionID!} /></Show>
			</Boundary> }),
			ctx.ui.slot({ append: "session.panel", render: (input) =>
				<Show when={input.name.startsWith("ultron.") && known.has(input.name.slice(7))}>
					<Boundary><Panel host={host} input={input} kind={input.name.slice(7) as PanelKind} /></Boundary>
				</Show> }),
		]
		const command = (name: string, title: string, run: KeymapCommand["run"]): KeymapCommand => ({
			id: `ultron.${name}`, title: `Ultron: ${title}`, group: "Ultron", palette: true, slash: { name },
			run: async () => {
				try { await run() }
				catch { ctx.ui.toast.show({ message: "Ultron action unavailable", variant: "warning" }) }
			},
		})
		ctx.keymap.layer(() => ({
			mode: "global",
			commands: [
				...commands.map(([name, title, kind]) => command(name, title, () => {
					if (!ctx.ui.panel.open(`ultron.${kind}`)) ctx.ui.toast.show({ message: "Open an OpenCode session to use Ultron" })
				})),
				command("ultron-view", "View settings", () => preferences(host)),
				command("ultron-refresh", "Refresh local state", () => {
					host.refresh()
					ctx.ui.toast.show({ message: "Ultron refresh requested · interval limits apply" })
				}),
				command("ultron-track", "Track review", () => chooseReview(host)),
				command("ultron-return", "Return to originating session", () => {
					const id = host.current()
					if (!id || !host.returnTo(id)) ctx.ui.toast.show({ message: "No Ultron origin recorded" })
				}),
			],
		}))
		return () => {
			for (const stop of stops.reverse()) stop()
			host.dispose()
		}
	},
})
// last modified by AI tools on 2026-12-16
