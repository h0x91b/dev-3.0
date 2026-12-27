import { useId, type CSSProperties, type ReactNode } from "react";
import { useT } from "../i18n";
import { formatBytes } from "../utils/formatBytes";
import type { MapKind, ModelFacts, UpAxis } from "./model-doc";
import { VIEW_NAMES, type ViewName } from "./ViewCube";
import { BACKDROPS, DEFAULT_OPTIONS, LIGHT_PRESETS, type ViewOptions } from "./view-options";

const ICON = "'JetBrainsMono Nerd Font Mono'";
const HEADING = "text-micro font-semibold uppercase tracking-wider text-fg-3";
const CHOICE = "min-h-8 flex-1 rounded-md px-2 text-xs font-medium outline-none transition-[background-color,color,transform] duration-150 active:scale-[0.96] focus-visible:ring-2 focus-visible:ring-accent [@media(pointer:coarse)]:min-h-11";

interface ModelPanelProps {
	tab: "scene" | "facts";
	onTab: (tab: "scene" | "facts") => void;
	onClose: () => void;
	options: ViewOptions;
	onChange: (next: Partial<ViewOptions>) => void;
	up: UpAxis;
	onUp: (up: UpAxis) => void;
	facts: ModelFacts;
	fileBytes: number;
	onView: (name: ViewName) => void;
	viewKey: (name: ViewName) => string | undefined;
}

/** Beside the stage, so a change shows at once: the light and the scene, or the facts about the file. */
export default function ModelPanel({ tab, onTab, onClose, ...rest }: ModelPanelProps) {
	const t = useT();
	return (
		<aside data-testid="model-panel" aria-label={t("modelViewer.panel")} className="flex w-72 max-w-[45%] flex-shrink-0 flex-col border-l border-edge bg-raised max-sm:h-[45%] max-sm:w-full max-sm:max-w-none max-sm:border-l-0 max-sm:border-t">
			<div className="flex items-center gap-1 border-b border-edge p-1.5">
				<div role="tablist" className="flex min-w-0 flex-1 gap-1">
					{(["scene", "facts"] as const).map((each) => (
						<button key={each} type="button" role="tab" aria-selected={tab === each} onClick={() => onTab(each)} className={`${CHOICE} ${tab === each ? "bg-accent/15 text-accent" : "text-fg-2 hover:bg-raised-hover hover:text-fg"}`}>{t(`modelViewer.panel.${each}`)}</button>
					))}
				</div>
				<button type="button" aria-label={t("modelViewer.closePanel")} data-testid="model-panel-close" onClick={onClose} className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg text-fg-3 outline-none hover:bg-raised-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-accent">
					<span aria-hidden="true" className="text-base leading-none" style={{ fontFamily: ICON }}>{"\uf00d"}</span>
				</button>
			</div>
			<div role="tabpanel" className="min-h-0 flex-1 space-y-5 overflow-y-auto p-3">
				{tab === "scene" ? <SceneTab {...rest} /> : <FactsTab facts={rest.facts} fileBytes={rest.fileBytes} />}
			</div>
		</aside>
	);
}

function Choices<T extends string>({ label, values, value, name, onPick, testId }: { label: string; values: readonly T[]; value: T; name: (value: T) => string; onPick: (value: T) => void; testId: string }) {
	return (
		<div role="radiogroup" aria-label={label} data-testid={testId} className="grid grid-cols-2 gap-1 rounded-lg border border-edge bg-base p-0.5">
			{values.map((each) => (
				<button key={each} type="button" role="radio" aria-checked={value === each} data-value={each} onClick={() => onPick(each)} className={`${CHOICE} ${value === each ? "bg-accent-fill text-white" : "text-fg-2 hover:bg-elevated-hover hover:text-fg"}`}>{name(each)}</button>
			))}
		</div>
	);
}

function Slider({ label, value, min, max, step, start, text, onChange, testId }: { label: string; value: number; min: number; max: number; step: number; start: number; text: string; onChange: (value: number) => void; testId: string }) {
	const t = useT();
	const id = useId();
	return (
		<div className="space-y-1">
			<div className="flex items-center justify-between gap-2 text-xs">
				<label htmlFor={id} className="text-fg-2">{label}</label>
				<span className="flex items-center gap-1">
					{value !== start && (
						<button type="button" aria-label={t("modelViewer.resetValue", { name: label })} onClick={() => onChange(start)} className="flex h-6 w-6 items-center justify-center rounded text-fg-3 outline-none hover:bg-raised-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-accent">
							<span aria-hidden="true" className="text-xs leading-none" style={{ fontFamily: ICON }}>{"\uf0e2"}</span>
						</button>
					)}
					<span className="font-mono text-micro tabular-nums text-fg-3">{text}</span>
				</span>
			</div>
			<input id={id} type="range" min={min} max={max} step={step} value={value} aria-valuetext={text} data-testid={testId} onChange={(e) => onChange(Number(e.target.value))} className="model-range h-6 w-full cursor-pointer rounded outline-none focus-visible:ring-2 focus-visible:ring-accent [@media(pointer:coarse)]:h-11" style={{ "--at": (value - min) / (max - min) } as CSSProperties} />
		</div>
	);
}

function Toggle({ label, on, onChange, testId }: { label: string; on: boolean; onChange: (on: boolean) => void; testId: string }) {
	return (
		<button type="button" role="switch" aria-checked={on} data-testid={testId} onClick={() => onChange(!on)} className="flex min-h-8 w-full items-center justify-between gap-2 rounded-md text-xs text-fg-2 outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-accent [@media(pointer:coarse)]:min-h-11">
			<span>{label}</span>
			<span aria-hidden="true" className={`relative h-[18px] w-8 flex-shrink-0 rounded-full transition-colors duration-150 ${on ? "bg-accent" : "bg-base ring-1 ring-inset ring-edge-active"}`}>
				<span className={`absolute left-0.5 top-0.5 h-3.5 w-3.5 rounded-full bg-white shadow-sm transition-transform duration-150 ${on ? "translate-x-3.5" : ""}`} />
			</span>
		</button>
	);
}

function Section({ title, children }: { title: string; children: ReactNode }) {
	return <section className="space-y-2.5"><h3 className={HEADING}>{title}</h3>{children}</section>;
}

function SceneTab({ options, onChange, up, onUp, onView, viewKey }: Omit<ModelPanelProps, "tab" | "onTab" | "onClose" | "facts" | "fileBytes">) {
	const t = useT();
	return (
		<>
			<Section title={t("modelViewer.light")}>
				<Choices label={t("modelViewer.light")} values={LIGHT_PRESETS} value={options.light} name={(each) => t(`modelViewer.light.${each}`)} onPick={(light) => onChange({ light })} testId="model-light" />
				<Slider label={t("modelViewer.lightTurn")} value={options.lightTurn} min={-180} max={180} step={5} start={DEFAULT_OPTIONS.lightTurn} text={`${options.lightTurn}°`} onChange={(lightTurn) => onChange({ lightTurn })} testId="model-light-turn" />
				<Slider label={t("modelViewer.lightStrength")} value={options.lightStrength} min={0} max={3} step={0.05} start={DEFAULT_OPTIONS.lightStrength} text={`${Math.round(options.lightStrength * 100)}%`} onChange={(lightStrength) => onChange({ lightStrength })} testId="model-light-strength" />
				<Slider label={t("modelViewer.exposure")} value={options.exposure} min={-3} max={3} step={0.1} start={DEFAULT_OPTIONS.exposure} text={`${options.exposure > 0 ? "+" : ""}${options.exposure.toFixed(1)} EV`} onChange={(exposure) => onChange({ exposure })} testId="model-exposure" />
			</Section>
			<Section title={t("modelViewer.background")}>
				<Choices label={t("modelViewer.background")} values={BACKDROPS} value={options.backdrop} name={(each) => t(`modelViewer.background.${each}`)} onPick={(backdrop) => onChange({ backdrop })} testId="model-background" />
				<Toggle label={t("modelViewer.grid")} on={options.grid} onChange={(grid) => onChange({ grid })} testId="model-grid" />
				<Toggle label={t("modelViewer.shadow")} on={options.shadow} onChange={(shadow) => onChange({ shadow })} testId="model-shadow" />
			</Section>
			<Section title={t("modelViewer.up")}>
				<Choices label={t("modelViewer.up")} values={["y", "z"] as const} value={up} name={(each) => t("modelViewer.upAxis", { axis: each.toUpperCase() })} onPick={onUp} testId="model-up" />
				<p className="text-micro leading-relaxed text-fg-3">{t("modelViewer.upHint")}</p>
			</Section>
			<Section title={t("modelViewer.views")}>
				<div className="grid grid-cols-2 gap-1">
					{VIEW_NAMES.map((name) => (
						<button key={name} type="button" data-testid={`model-view-${name}`} onClick={() => onView(name)} className={`${CHOICE} flex items-center justify-between border border-edge text-fg-2 hover:bg-elevated-hover hover:text-fg`}>
							{t(`modelViewer.view.${name}`)}
							{viewKey(name) && <kbd className="font-mono text-micro text-fg-muted">{viewKey(name)}</kbd>}
						</button>
					))}
				</div>
				<p className="text-micro leading-relaxed text-fg-3">{t("modelViewer.mouseHint")}</p>
			</Section>
		</>
	);
}

/** The library's own slot names. */
const MAP_KINDS: Record<string, MapKind | undefined> = { map: "baseColor", roughnessMap: "roughness", metalnessMap: "metallic", normalMap: "normal", aoMap: "ao", emissiveMap: "emissive" };

/** At most three figures, so a part of 0.02 m and a town of 5 km both read. */
const figure = (value: number) => value.toLocaleString(undefined, { maximumSignificantDigits: 3 });

/** Metres turned into the unit a person would say it in. */
function sizeText(size: readonly number[], metersPerUnit: number | null, plain: (text: string) => string): string {
	const join = (values: number[]) => values.map(figure).join(" × ");
	if (metersPerUnit === null) return plain(join([...size]));
	const meters = size.map((each) => each * metersPerUnit);
	const largest = Math.max(...meters);
	const [unit, scale] = largest < 0.01 ? ["mm", 1000] : largest < 1 ? ["cm", 100] : largest < 1000 ? ["m", 1] : ["km", 0.001];
	return `${join(meters.map((each) => each * Number(scale)))} ${unit}`;
}

function FactsTab({ facts, fileBytes }: { facts: ModelFacts; fileBytes: number }) {
	const t = useT();
	/** The maps a viewer can show alone go by their name here too; the rest keep the format's own. */
	const mapName = (map: string) => { const known = MAP_KINDS[map]; return known ? t(`modelViewer.map.${known}`) : map; };
	const rows: [string, string][] = [
		[t("modelViewer.facts.triangles"), facts.triangles.toLocaleString()],
		[t("modelViewer.facts.vertices"), facts.vertices.toLocaleString()],
		...(facts.points ? [[t("modelViewer.facts.points"), facts.points.toLocaleString()] as [string, string]] : []),
		[t("modelViewer.facts.meshes"), facts.meshes.toLocaleString()],
		[t("modelViewer.facts.size"), sizeText(facts.size, facts.metersPerUnit, (text) => t("modelViewer.facts.units", { size: text }))],
		[t("modelViewer.facts.file"), formatBytes(fileBytes)],
		...(facts.animations ? [[t("modelViewer.facts.animations"), t("modelViewer.facts.restPose", { count: String(facts.animations) })] as [string, string]] : []),
	];
	return (
		<>
			<dl data-testid="model-facts" className="divide-y divide-edge text-xs">
				{rows.map(([name, value]) => (
					<div key={name} className="flex items-baseline justify-between gap-3 py-1.5">
						<dt className="flex-shrink-0 text-fg-3">{name}</dt>
						<dd className="min-w-0 text-right font-mono tabular-nums text-fg">{value}</dd>
					</div>
				))}
			</dl>
			<Section title={t("modelViewer.facts.materials", { count: String(facts.materials.length) })}>
				<ul data-testid="model-materials" className="space-y-1.5 text-xs">
					{facts.materials.map((material, i) => (
						<li key={i} className="min-w-0">
							<span className="block break-words text-fg-2">{material.name || t("modelViewer.facts.unnamedMaterial", { n: String(i + 1) })}</span>
							{material.maps.length > 0 && <span className="block break-words text-micro text-fg-muted">{material.maps.map(({ map, texture }) => t("modelViewer.facts.mapTexture", { map: mapName(map), n: String(texture + 1) })).join(", ")}</span>}
						</li>
					))}
				</ul>
			</Section>
			{facts.textures.length > 0 && (
				<Section title={t("modelViewer.facts.textures", { count: String(facts.textures.length) })}>
					<ol data-testid="model-textures" className="space-y-1.5 text-xs">
						{facts.textures.map((texture, i) => (
							<li key={i} className="flex gap-2">
								<span className="w-5 flex-shrink-0 text-right font-mono tabular-nums text-fg-muted">{i + 1}</span>
								<span className="min-w-0">
									<span className="block break-words text-fg-2">{texture.name || t("modelViewer.facts.unnamedTexture")}</span>
									<span className="block font-mono text-micro tabular-nums text-fg-muted">{[`${texture.width} × ${texture.height}`, texture.format, texture.bytes === undefined ? "" : formatBytes(texture.bytes)].filter(Boolean).join(" · ")}</span>
								</span>
							</li>
						))}
					</ol>
				</Section>
			)}
		</>
	);
}
