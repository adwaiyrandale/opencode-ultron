import { createMemo, createSignal, onCleanup, onMount, For, Show } from "solid-js"
import type { BoxRenderable } from "@opentui/core"
import type { Host } from "./adapters/opencode.ts"
import { eyeColor, renderSprite } from "./sprite.ts"

export type UltronFaceProps = {
	host: Host
	state: "waiting" | "compacting" | "retrying" | "thinking" | "failed" | "finished" | "idle"
	stateAt?: number
	surface?: string
	compact?: boolean
	action?: () => void
}

export function UltronFace(props: UltronFaceProps) {
	let pressed = false
	let entered = false
	let box: BoxRenderable | undefined
	const [glance, setGlance] = createSignal<{ direction: number; until: number }>()
	onMount(() => {
		const release = props.host.mountFace()
		onCleanup(release)
	})

	const frame = createMemo(() => {
		const motion = props.host.motion
		const now = motion === "off" ? 0 : props.host.animation[0]()
		const elapsed = props.stateAt === undefined ? Infinity : Math.max(0, now - props.stateAt)
		const tone = props.state === "waiting" ? "amber" : props.state === "compacting" ? "blue" : "red"
		let glow = props.state === "failed" ? 1 : props.state === "idle" || props.state === "finished" ? 0.42 : 0.82
		let right: number | undefined
		if (motion !== "off") {
			switch (props.state) {
				case "waiting": glow = now % 2600 < 450 ? 0.12 : 0.95; break
				case "compacting": glow = 0.55 + 0.35 * Math.sin(now / 430); break
				case "thinking": {
					const phase = now % 2800
					glow = phase < 180 || (phase >= 320 && phase < 500) ? 0.08 : 0.9
					break
				}
				case "retrying":
					if (elapsed < 160) { glow = 0.09; right = 1 }
					else if (elapsed < 340) { glow = 1; right = 0.22 }
					break
				case "finished": if (elapsed < 500) glow = 1; break
			}
		}
		const look = glance()
		return {
			left: { tone, level: glow } as const,
			right: { tone, level: right ?? glow } as const,
			glance: motion !== "off" && look && now < look.until ? look.direction : 0,
		}
	})
	const lines = createMemo(() => props.compact ? [] : renderSprite(0.42, false, "red", [], props.surface ?? null, frame()))
	return <box ref={(element) => { box = element }} width={props.compact ? 4 : 32} flexShrink={0} alignSelf="center" flexDirection="column"
		onMouseOver={(event) => {
			if (entered || props.compact || props.host.motion === "off" || !box) return
			entered = true
			setGlance({ direction: event.x < box.x + 16 ? -1 : 1, until: props.host.animation[0]() + 450 })
		}}
		onMouseDown={props.action ? (event) => { if (event.button === 0) pressed = true } : undefined}
		onMouseUp={props.action ? (event) => {
			if (event.button === 0 && pressed) { pressed = false; props.action?.() }
		} : undefined}
		onMouseOut={() => { pressed = false; entered = false }}>
		<Show when={props.compact} fallback={<For each={lines()}>{(runs) => <text height={1} width={32} wrapMode="none" bg={props.surface}>
				<For each={runs}>{(run) => <span style={{ fg: run.fg, bg: run.bg ?? props.surface }}>{run.text}</span>}</For>
			</text>}</For>}>
			<text height={1} width={4} wrapMode="none">
				<span style={{ fg: eyeColor("R", frame().left) }}>●</span>{" "}
				<span style={{ fg: eyeColor("R", frame().right) }}>●</span>{" "}
			</text>
		</Show>
	</box>
}
