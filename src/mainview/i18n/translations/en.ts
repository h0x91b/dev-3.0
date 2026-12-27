import common from "./en/common";
import dashboard from "./en/dashboard";
import kanban from "./en/kanban";
import settings from "./en/settings";
import infoPanel from "./en/infoPanel";
import terminal from "./en/terminal";
import updates from "./en/updates";
import columns from "./en/columns";
import tips from "./en/tips";
import gaugeDemo from "./en/gaugeDemo";
import overview from "./en/overview";
import scripts from "./en/scripts";
import tunnels from "./en/tunnels";
import keymap from "./en/keymap";
import stats from "./en/stats";
import help from "./en/help";
import { tooltips } from "./en/tooltips";
import automations from "./en/automations";
import diagnostics from "./en/diagnostics";
import nativePaneLab from "./en/nativePaneLab";
import panes from "./en/panes";
import tour from "./en/tour";
import fileExplorer from "./en/fileExplorer";
import harness from "./en/harness";
import imageGen from "./en/imageGen";
import messageOffer from "./en/messageOffer";
import modelViewer from "./en/modelViewer";
import permissionCard from "./en/permissionCard";
import waitingCards from "./en/waitingCards";
import subagentKinds from "./en/subagentKinds";
import userProfile from "./en/userProfile";

const en = {
	...common,
	...dashboard,
	...kanban,
	...settings,
	...infoPanel,
	...terminal,
	...updates,
	...columns,
	...tips,
	...gaugeDemo,
	...overview,
	...scripts,
	...tunnels,
	...keymap,
	...stats,
	...help,
	...tooltips,
	...automations,
	...diagnostics,
	...nativePaneLab,
	...panes,
	...tour,
	...fileExplorer,
	...harness,
	...imageGen,
	...messageOffer,
	...modelViewer,
	...permissionCard,
	...waitingCards,
	...subagentKinds,
	...userProfile,
} as const;

export type TranslationKey = keyof typeof en;
export type TranslationRecord = Record<TranslationKey, string>;

export default en;
