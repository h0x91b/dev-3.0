import { artifactBridgeScript } from "./artifactBridge";
import { artifactCommentScript } from "./artifactCommentScript";
import { artifactChannelScript } from "./artifactChannel";
import { artifactLinksScript } from "./artifactLinks";
import { LIVE_CLIENT_GESTURE_MS, LIVE_CLIENT_TIMEOUT_MS, liveArtifactClientScript } from "../../shared/live-artifact-client";

interface ArtifactAssetPayload {
	name: string;
	mime: string;
	dataUrl: string;
}

// The opaque-origin iframe sandbox is the security boundary. Keep CSP permissive so
// artifact runtimes, CDN assets, desktop schemes, fetch, and WebSockets just work.
const CSP = "default-src * data: blob: file: views: 'unsafe-inline' 'unsafe-eval'; connect-src * data: blob: file: views: ws: wss:";

/**
 * Right-click "Save image" for artifact images. The artifact document is sandboxed
 * without `allow-downloads`, so a download can't fire from here — we hand the image
 * data URL to the viewer, which saves it via its own origin.
 */
function saveImageMenuScript(label: string): string {
	return `<script data-dev3-artifact-menu>(function(){var LABEL=${JSON.stringify(label)};var menu=null,current=null;function hide(){if(menu){menu.remove();menu=null;current=null;}}function build(){var m=document.createElement('div');m.setAttribute('data-dev3-artifact-menu','');m.style.cssText='position:fixed;z-index:2147483647;min-width:160px;padding:4px;border-radius:10px;font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:rgb(var(--dev3-surface-elevated,21 26 41));color:rgb(var(--dev3-text-primary,250 252 255));border:1px solid rgb(var(--dev3-border,32 38 55));box-shadow:0 8px 24px rgba(0,0,0,.35)';var item=document.createElement('button');item.type='button';item.textContent=LABEL;item.style.cssText='display:block;width:100%;text-align:left;padding:7px 10px;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;cursor:pointer';item.addEventListener('mouseenter',function(){item.style.background='rgb(var(--dev3-accent,68 150 255))';item.style.color='rgb(var(--dev3-on-accent,255 255 255))';});item.addEventListener('mouseleave',function(){item.style.background='transparent';item.style.color='inherit';});item.addEventListener('click',function(){if(current&&current.src){window.__dev3ArtifactChannel.send({type:'dev3-artifact-save-image',src:current.src,alt:current.getAttribute('alt')||''});}hide();});m.appendChild(item);return m;}document.addEventListener('contextmenu',function(e){var img=e.target&&e.target.closest?e.target.closest('img'):null;if(!img||!img.src){hide();return;}e.preventDefault();hide();current=img;menu=build();document.body.appendChild(menu);var x=Math.max(8,Math.min(e.clientX,window.innerWidth-menu.offsetWidth-8));var y=Math.max(8,Math.min(e.clientY,window.innerHeight-menu.offsetHeight-8));menu.style.left=x+'px';menu.style.top=y+'px';menu.firstChild.focus();},true);document.addEventListener('pointerdown',function(e){if(menu&&!menu.contains(e.target))hide();},true);window.addEventListener('keydown',function(e){if(e.key!=='Escape')return;if(menu)e.preventDefault();hide();},true);window.addEventListener('blur',hide);window.addEventListener('scroll',hide,true);window.addEventListener('resize',hide);})();</script>`;
}

/**
 * ⌘F find inside the artifact. The viewer cannot walk this document — the iframe has
 * an opaque origin — so it sends the query in over the channel and reads
 * {matches,index} back.
 * Highlighting prefers the CSS Custom Highlight API because it paints without
 * touching the DOM (artifact scripts and layout stay intact); where it is missing we
 * fall back to selecting the active range, which every engine renders.
 */
function findScript(): string {
	return `<script data-dev3-artifact-find>(function(){var CH=window.__dev3ArtifactChannel;var NAME='dev3-artifact-find',ACTIVE='dev3-artifact-find-active';var api=typeof CSS!=='undefined'&&CSS.highlights&&typeof Highlight==='function';var ranges=[],index=-1,styled=false;function style(){if(styled||!api)return;styled=true;var el=document.createElement('style');el.textContent='::highlight('+NAME+'){background-color:rgba(250,204,21,.4);color:inherit}::highlight('+ACTIVE+'){background-color:#f59e0b;color:#111}';(document.head||document.documentElement).appendChild(el);}function paint(){if(!api){var sel=window.getSelection&&window.getSelection();if(sel){sel.removeAllRanges();if(ranges[index])sel.addRange(ranges[index]);}return;}style();CSS.highlights.delete(NAME);CSS.highlights.delete(ACTIVE);if(!ranges.length)return;var rest=new Highlight();ranges.forEach(function(range,i){if(i!==index)rest.add(range);});if(rest.size)CSS.highlights.set(NAME,rest);if(ranges[index])CSS.highlights.set(ACTIVE,new Highlight(ranges[index]));}function reset(){ranges=[];index=-1;if(api&&CSS.highlights){CSS.highlights.delete(NAME);CSS.highlights.delete(ACTIVE);}else{var sel=window.getSelection&&window.getSelection();if(sel)sel.removeAllRanges();}}function collect(query){reset();if(!query)return;var needle=query.toLowerCase();var walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT,{acceptNode:function(node){if(!node.nodeValue||!node.nodeValue.trim())return NodeFilter.FILTER_REJECT;var parent=node.parentElement;if(!parent)return NodeFilter.FILTER_REJECT;if(/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TITLE)$/.test(parent.tagName))return NodeFilter.FILTER_REJECT;if(parent.closest('[data-dev3-artifact-menu]'))return NodeFilter.FILTER_REJECT;return NodeFilter.FILTER_ACCEPT;}});var node;while((node=walker.nextNode())){var text=node.nodeValue.toLowerCase();var from=0;while(ranges.length<2000){var at=text.indexOf(needle,from);if(at<0)break;var range=document.createRange();range.setStart(node,at);range.setEnd(node,at+needle.length);ranges.push(range);from=at+needle.length;}}if(ranges.length)index=0;}function reveal(){var range=ranges[index];if(!range)return;var target=range.startContainer.parentElement;if(target&&target.scrollIntoView)target.scrollIntoView({block:'center',inline:'nearest'});}function reply(token){CH.send({type:'dev3-artifact-find-result',token:token,matches:ranges.length,index:index});}CH.subscribe(function(data){if(!data||typeof data.type!=='string')return;if(data.type==='dev3-artifact-find'){collect(typeof data.query==='string'?data.query:'');paint();reveal();reply(data.token);}else if(data.type==='dev3-artifact-find-step'){if(ranges.length){index=(index+(data.delta<0?-1:1)+ranges.length)%ranges.length;paint();reveal();}reply(data.token);}else if(data.type==='dev3-artifact-find-clear'){reset();}});var mac=/Mac|iP(hone|ad|od)/.test(navigator.platform||navigator.userAgent||'');window.addEventListener('keydown',function(event){var combo=mac?event.metaKey&&!event.ctrlKey:event.ctrlKey&&!event.metaKey;if(!combo||event.shiftKey||event.altKey||event.code!=='KeyF')return;event.preventDefault();CH.send({type:'dev3-artifact-find-open'});},true);})();</script>`;
}

/**
 * Escape pressed inside the frame, for the viewer to close on. A report that used the key itself
 * (preventDefault from any listener, an open popover or dialog) keeps it.
 */
function escapeScript(): string {
	return `<script data-dev3-artifact-escape>window.addEventListener('keydown',function(e){if(e.key!=='Escape'||!e.isTrusted||e.isComposing||e.defaultPrevented)return;try{if(document.querySelector(':popover-open,dialog[open]'))return;}catch(_){}setTimeout(function(){if(!e.defaultPrevented)window.__dev3ArtifactChannel.send({type:'dev3-artifact-escape'});},0);});</script>`;
}

/**
 * Input inside this opaque-origin frame never reaches the viewer's window, so the
 * renderer heartbeat would read someone reading an artifact as idle. Trusted events
 * only, at most one message a second; a still cursor over moving content is not input.
 */
function inputScript(): string {
	return `<script data-dev3-artifact-input>(function(){var CH=window.__dev3ArtifactChannel;var last=0,x=NaN,y=NaN;function on(e){if(!e.isTrusted)return;if(e.type==='pointermove'){if(e.screenX===x&&e.screenY===y)return;x=e.screenX;y=e.screenY;}var now=Date.now();if(now-last<1000)return;last=now;CH.send({type:'dev3-artifact-input'});}['keydown','input','pointerdown','pointermove','wheel'].forEach(function(t){window.addEventListener(t,on,{capture:true,passive:true});});})();</script>`;
}

/**
 * Asset references the HTML scan cannot see. Rewriting happens over the stored
 * text, so an `<img src="shots/x.png">` that report code builds at runtime keeps
 * its relative path — and inside an opaque-origin srcdoc iframe a relative path
 * resolves to nothing. The map backs `dev3Artifact.asset()` for report code that
 * asks; the observer heals the ones that never do, including artifacts published
 * before the helper existed.
 */
function assetRuntimeScript(assets: ArtifactAssetPayload[]): string {
	const map = JSON.stringify(Object.fromEntries(assets.map((asset) => [asset.name, asset.dataUrl]))).replace(/</g, "\\u003c");
	return `<script data-dev3-artifact-assets>window.__dev3ArtifactAssets=${map};(function(){var map=window.__dev3ArtifactAssets;function key(value){var clean=String(value).trim().split(/[?#]/)[0];if(/^(?:[a-z][a-z0-9+.-]*:|\\/\\/|#|\\/)/i.test(clean))return null;var out=[];clean.split('/').forEach(function(part){if(!part||part==='.')return;if(part==='..'){out.pop();return;}out.push(part);});return out.join('/')||null;}function heal(node){if(!node||node.nodeType!==1)return;var list=node.matches&&node.matches('img,source,video,audio')?[node]:[];if(node.querySelectorAll)list=list.concat([].slice.call(node.querySelectorAll('img,source,video,audio')));list.forEach(function(el){['src','poster'].forEach(function(attr){var raw=el.getAttribute(attr);if(!raw)return;var resolved=map[key(raw)];if(resolved)el.setAttribute(attr,resolved);});});}new MutationObserver(function(records){records.forEach(function(record){if(record.type==='attributes'){heal(record.target);return;}[].forEach.call(record.addedNodes,heal);});}).observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['src','poster']});${MEDIA_BLOB_FALLBACK}${ASSET_LINK_SAVE}})();</script>`;
}

/**
 * Second chance for a clip or a track an engine refuses to read out of a `data:`
 * URL — a long-standing WebKit weakness that leaves the element with
 * `MEDIA_ERR_SRC_NOT_SUPPORTED` and no other symptom. The bytes are already in
 * the document, so the retry costs one `fetch` of a local URL and no round trip:
 * the same base64 becomes a blob the media stack reads like a file, which is also
 * what makes it seekable. Runs at most once per element.
 */
const MEDIA_BLOB_FALLBACK = `function blobify(media){if(!media||media.dataset.dev3MediaBlob)return;media.dataset.dev3MediaBlob='1';var targets=[media].concat([].slice.call(media.querySelectorAll('source'))).filter(function(el){return /^data:(?:video|audio)\\//i.test(el.getAttribute('src')||'');});if(!targets.length)return;Promise.all(targets.map(function(el){return fetch(el.getAttribute('src')).then(function(r){return r.blob();}).then(function(b){el.setAttribute('src',URL.createObjectURL(b));});})).then(function(){media.load();}).catch(function(){});}document.addEventListener('error',function(event){var el=event.target;if(!el||!el.tagName)return;var parent=el.tagName==='SOURCE'?el.parentElement:el;if(parent&&(parent.tagName==='VIDEO'||parent.tagName==='AUDIO'))blobify(parent);},true);`;

/**
 * A link to a bundled file — `<a href="audio/take.mp3" download>` — cannot work in
 * the frame: the relative href resolves against nothing, and the sandbox has no
 * `allow-downloads`. The click goes to the viewer instead, which saves the copied
 * asset from its own origin, the same route "Save image" takes.
 */
const ASSET_LINK_SAVE = `document.addEventListener('click',function(event){if(event.defaultPrevented||event.button)return;var a=event.target&&event.target.closest?event.target.closest('a[href]'):null;if(!a)return;var name=key(a.getAttribute('href'));if(!name||!map[name])return;event.preventDefault();var wanted=a.getAttribute('download');window.__dev3ArtifactChannel.send({type:'dev3-artifact-save-asset',name:name,fileName:wanted||name.split('/').pop()});},true);`;

function assetKey(url: string): string | null {
	const clean = url.trim().split(/[?#]/, 1)[0];
	if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#|\/)/i.test(clean)) return null;
	let decoded: string;
	try {
		decoded = decodeURIComponent(clean);
	} catch {
		decoded = clean;
	}
	const segments: string[] = [];
	for (const segment of decoded.split("/")) {
		if (!segment || segment === ".") continue;
		if (segment === "..") {
			if (segments.length === 0) return null;
			segments.pop();
			continue;
		}
		segments.push(segment);
	}
	return segments.join("/") || null;
}

function rewriteAssetAttribute(
	source: string,
	pattern: RegExp,
	rewrite: (value: string) => string,
): string {
	return source.replace(pattern, (match, prefix: string, quote: string | undefined, quoted: string | undefined, bare: string | undefined) => {
		const value = quote ? quoted : bare;
		if (value === undefined) return match;
		const rewritten = rewrite(value);
		if (rewritten === value) return match;
		const outputQuote = quote || "\"";
		return `${prefix}${outputQuote}${rewritten}${outputQuote}`;
	});
}

/** Stamp the viewer's theme on <html> so first paint matches, including reports saved under the old dark :root default. */
function applyDocumentTheme(html: string, theme: "light" | "dark"): string {
	if (/<html\b[^>]*\bdata-theme\s*=/i.test(html)) {
		return html.replace(/(<html\b[^>]*\bdata-theme\s*=\s*)(["']?)[^\s"'>]*\2/i, `$1$2${theme}$2`);
	}
	return html.replace(/<html\b/i, `<html data-theme="${theme}"`);
}

/**
 * Prepare stored artifact HTML for the viewer. Relative local asset references are
 * replaced with copied data URLs so CSS, classic scripts, raster images and bundled
 * video and audio work inside the opaque-origin sandboxed iframe, which has no origin
 * to resolve them against. `<video src>`, `<audio src>`, `<source src>` and
 * `<video poster>` all ride the same `src`/`poster` scan — media needs no markup of
 * its own. Links to a bundled file are left alone and saved by the viewer on click.
 */
export function composeArtifactDocument(
	source: string,
	assets: ArtifactAssetPayload[],
	saveImageLabel?: string,
	canSendToAgent = false,
	theme: "light" | "dark" = "light",
	live?: { pageRev: number },
): string {
	const byName = new Map(assets.map((asset) => [asset.name, asset.dataUrl]));
	const resolve = (url: string): string => {
		const key = assetKey(url.trim());
		return (key && byName.get(key)) || url;
	};

	let html = rewriteAssetAttribute(
		source,
		/((?:^|[\s<])(?:src|poster)\s*=\s*)(?:(["'])(.*?)\2|([^\s"'=<>`]+))/gi,
		resolve,
	);
	html = rewriteAssetAttribute(
		html,
		/(<link\b[^>]*?\shref\s*=\s*)(?:(["'])(.*?)\2|([^\s"'=<>`]+))/gi,
		resolve,
	);
	html = rewriteAssetAttribute(
		html,
		/((?:^|[\s<])srcset\s*=\s*)(?:(["'])(.*?)\2|([^\s"'=<>`]+))/gi,
		(value) => value.split(",").map((candidate) => {
				const parts = candidate.trim().split(/\s+/);
				return [resolve(parts[0]), ...parts.slice(1)].join(" ");
			}).join(", "),
	);
	// A `url(` that starts its own token, so the tail of `createObjectURL(` never matches.
	// Casing is kept and a value that is not a copied asset stays byte-exact; a bare
	// `url(` written inside a script still matches, which only bites on an asset name.
	html = html.replace(
		/(?<![\w$-])(url)\(\s*(["']?)(.*?)\2\s*\)/gi,
		(match, token: string, quote: string, value: string) => {
			const resolved = resolve(value);
			return resolved === value ? match : `${token}(${quote}${resolved}${quote})`;
		},
	);

	// The channel goes first: every other injected script reaches for it by name.
	// `<base target="_blank">` sends every link to the browser (the frame carries
	// `allow-popups` for it); it carries no href, so a report's own `<base href>`
	// still sets the document base URL. `artifactLinksScript` takes the in-page
	// anchors back off that default.
	const injected = `<meta http-equiv="Content-Security-Policy" content="${CSP}"><base target="_blank">${artifactChannelScript()}${assetRuntimeScript(assets)}${findScript()}${inputScript()}${escapeScript()}${artifactLinksScript()}${artifactBridgeScript(canSendToAgent)}${live ? liveArtifactClientScript({ transport: "frame", pageRev: live.pageRev, gestureMs: LIVE_CLIENT_GESTURE_MS, timeoutMs: LIVE_CLIENT_TIMEOUT_MS }) : ""}${artifactCommentScript()}${saveImageLabel ? saveImageMenuScript(saveImageLabel) : ""}`;
	if (/<head(?:\s|>)/i.test(html)) return applyDocumentTheme(html.replace(/<head([^>]*)>/i, `<head$1>${injected}`), theme);
	if (/<html(?:\s|>)/i.test(html)) return applyDocumentTheme(html.replace(/<html([^>]*)>/i, `<html$1><head>${injected}</head>`), theme);
	const body = html.replace(/<!doctype[^>]*>/i, "");
	return applyDocumentTheme(`<!doctype html><html><head>${injected}</head><body>${body}</body></html>`, theme);
}
