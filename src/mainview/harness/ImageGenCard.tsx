import { useContext, useRef } from "react";
import { type HarnessImageGenResult, IMAGE_GEN_PROVIDER, MAX_IMAGE_GEN_SOURCES } from "../../shared/image-gen";
import { visibleApprovalText } from "../../shared/visible-text";
import { type TranslationKey, useLocale, useT } from "../i18n";
import { AbortToolButton, ToolAbortRunContext } from "./AbortToolButton";
import { openAttachmentPreview, type PreviewItem } from "./AttachmentPreview";
import { HARNESS_MEASURE } from "./column";
import { generatedImageUrl } from "./composer-images";
import { StoredAccountName } from "./HarnessAccountName";
import { ACCOUNT_SLOT, withAccount } from "./HarnessRoutes";
import type { ToolCardProps } from "./HarnessBlocks";
import { imageFacts, PictureComments, useNearScreen } from "./MessageImages";
import { READ_FAILED, useAttachmentRead } from "./read-cache";
import { TOUCH_TARGET } from "./touch-target";

type Failed = Extract<HarnessImageGenResult, { state: "failed" }>;

const FRAME = "mt-3 flex h-64 max-w-full items-center justify-center rounded-xl border border-edge bg-raised px-4 text-center text-sm text-fg-3";
const text = (value: unknown): string => (typeof value === "string" ? visibleApprovalText(value) : "");

/** The picture, from dev3's media library; opens in the task's media viewer. */
function Picture({ image, prompt, projectId, taskId }: { image: Extract<HarnessImageGenResult, { state: "done" }>["image"]; prompt: string; projectId: string; taskId: string }) {
	const t = useT();
	const [ref, near] = useNearScreen<HTMLDivElement>();
	const item: PreviewItem = { key: `generated/${image.id}`, kind: "image", label: prompt || t("imageGen.heading"), facts: imageFacts(image), inChat: { projectId, taskId, image: { of: "generated", imageId: image.id } }, read: () => generatedImageUrl(image.id) };
	const [url, retry] = useAttachmentRead(item.read, item.key, near);
	if (typeof url !== "string") {
		return (
			<div ref={ref} className={FRAME} data-testid="image-gen-missing" data-read={url === null ? "gone" : url === READ_FAILED ? "failed" : "loading"}>
				{url === null ? t("imageGen.gone") : url === READ_FAILED ? <span className="flex flex-wrap items-center justify-center gap-2">{t("imageGen.unreadable")}<button type="button" onClick={retry} className={TOUCH_TARGET}>{t("imageGen.retry")}</button></span> : t("imageGen.loading")}
			</div>
		);
	}
	return (
		<div ref={ref} className="mt-3">
			<button
				type="button"
				aria-haspopup="dialog"
				aria-label={t("imageGen.open", { prompt: item.label })}
				onClick={(event) => openAttachmentPreview([item], 0, event.currentTarget)}
				className="ghost relative block max-w-full !p-0 rounded-xl"
				data-testid="image-gen-open"
			>
				<img src={url} alt="" width={image.width} height={image.height} className="img-edge block h-auto max-h-96 w-auto max-w-full rounded-xl object-contain" />
				<PictureComments item={item} />
			</button>
		</div>
	);
}

/** One `image_gen` call: what was asked, what left the computer and for whom, then the picture or why there is none. */
export function ImageGenCard({ id, args, result, state, projectId, taskId, abortTarget }: ToolCardProps) {
	const t = useT();
	const [locale] = useLocale();
	const runId = useContext(ToolAbortRunContext);
	const card = useRef<HTMLElement>(null);
	const target = abortTarget ?? (runId ? { runId, toolCallId: id } : null);
	const prompt = text(args.prompt);
	const sources = Array.isArray(args.images) ? args.images.slice(0, MAX_IMAGE_GEN_SOURCES).map(text) : [];
	const outcome = result?.imageGen;
	const failure = outcome?.state === "failed" ? outcome : null;
	const sent = outcome?.state === "done" || failure?.sent === true;
	return (
		<section ref={card} tabIndex={-1} className={`dev3-ui card outline-none ${HARNESS_MEASURE}`} aria-busy={state === "running"} data-testid="image-gen-card" data-state={failure ? failure.reason : outcome ? "done" : state}>
			<div className="flex min-h-7 items-center justify-between gap-2">
				<h4 className="m-0 text-xs font-semibold text-fg-3">{t(sources.length ? "imageGen.editHeading" : "imageGen.heading")}</h4>
				{state === "running" && target && <AbortToolButton projectId={projectId} taskId={taskId} target={target} summary={prompt} returnFocusTo={card} />}
			</div>
			<p className="m-0 mt-1 line-clamp-3 text-sm text-fg [overflow-wrap:anywhere]" title={prompt} data-testid="image-gen-prompt">{prompt}</p>
			{state === "running" && (
				<div className={FRAME} role="status">
					<span className="flex items-center gap-2"><span aria-hidden="true" className="size-4 shrink-0 rounded-full border-2 border-accent border-t-transparent motion-safe:animate-spin" />{t("imageGen.running")}</span>
				</div>
			)}
			{outcome?.state === "done" && <Picture image={outcome.image} prompt={prompt} projectId={projectId} taskId={taskId} />}
			{failure && <Failure failure={failure} locale={locale} />}
			{sent && (
				<p className="mb-0 mt-2.5 text-xs text-fg-3 [overflow-wrap:anywhere]" data-testid="image-gen-sent">
					{sources.length ? t("imageGen.sent", { files: t.plural("imageGen.files", sources.length) }) : t("imageGen.sentText")}
					{outcome?.account && <> · {withAccount(t("imageGen.on", { account: ACCOUNT_SLOT }), <StoredAccountName accountId={outcome.accountId} stored={visibleApprovalText(outcome.account)} provider={IMAGE_GEN_PROVIDER} />)}</>}
				</p>
			)}
			{outcome?.state === "done" && !outcome.replayed && (
				<p className={`mb-0 mt-1 text-xs ${outcome.workspace ? "text-warning-strong" : "text-fg-3"}`} data-testid="image-gen-billing">{t(outcome.workspace ? "imageGen.usesWorkspace" : "imageGen.usesPlan")}</p>
			)}
			{sources.length > 0 && (
				<ul className="m-0 mt-1 list-none p-0 font-mono text-xs text-fg-3" data-testid="image-gen-sources">
					{sources.map((source, index) => <li key={index} className="truncate" title={source}>{source}</li>)}
				</ul>
			)}
			{outcome?.state === "done" && (
				<p className="mb-0 mt-1 text-xs text-fg-3">
					{outcome.replayed ? t("imageGen.replayed") : t("imageGen.library")}
					{imageFacts(outcome.image) && <span className="tabular-nums"> · {imageFacts(outcome.image)}</span>}
				</p>
			)}
		</section>
	);
}

function Failure({ failure, locale }: { failure: Failed; locale: string }) {
	const t = useT();
	const { reason, resetsAt, sent } = failure;
	const time = resetsAt ? new Date(resetsAt * 1000).toLocaleString(locale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : null;
	const why = reason === "limit" && time ? t("imageGen.failed.limitUntil", { time }) : t(`imageGen.failed.${reason}` as TranslationKey);
	// What the user has to know next: whether this one may still cost them.
	const cost = reason === "duplicate" ? null : !sent ? t("imageGen.notSent") : reason === "unknown" || reason === "cancelled" || reason === "failed" ? t("imageGen.mayCount") : null;
	return (
		<div role="alert" className="mt-2 text-sm" data-testid="image-gen-failure">
			<p className={`m-0 ${reason === "cancelled" ? "text-fg-2" : reason === "limit" || reason === "duplicate" ? "text-warning-strong" : "text-danger-strong"}`}>{why}</p>
			{cost && <p className="mb-0 mt-1 text-xs text-fg-3">{cost}</p>}
		</div>
	);
}
