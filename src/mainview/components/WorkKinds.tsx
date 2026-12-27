import { WORK_KINDS, type WorkKind } from "../../shared/user-profile";
import { useT } from "../i18n";

/** The kinds of work as buttons that stay pressed: under the first result and on the profile page. */
export default function WorkKinds({ value, onChange, labelledBy }: { value: readonly WorkKind[]; onChange: (work: WorkKind[]) => void; labelledBy: string }) {
	const t = useT();
	return (
		<div className="flex flex-wrap gap-2" role="group" aria-labelledby={labelledBy}>
			{WORK_KINDS.map((kind) => {
				const on = value.includes(kind);
				return (
					<button key={kind} type="button" aria-pressed={on} onClick={() => onChange(WORK_KINDS.filter((each) => (each === kind ? !on : value.includes(each))))} className={`rounded-full border px-3.5 min-h-[44px] md:min-h-[32px] text-sm transition-colors ${on ? "border-accent bg-accent/15 text-fg" : "border-edge text-fg-2 hover:border-edge-active hover:text-fg"}`}>
						{t(`firstStart.example.${kind}.label`)}
					</button>
				);
			})}
		</div>
	);
}
