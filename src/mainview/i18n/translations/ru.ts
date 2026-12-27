import type { TranslationRecord } from "./en";
import common from "./ru/common";
import dashboard from "./ru/dashboard";
import kanban from "./ru/kanban";
import settings from "./ru/settings";
import infoPanel from "./ru/infoPanel";
import terminal from "./ru/terminal";
import updates from "./ru/updates";
import columns from "./ru/columns";
import tips from "./ru/tips";
import gaugeDemo from "./ru/gaugeDemo";
import overview from "./ru/overview";
import scripts from "./ru/scripts";
import tunnels from "./ru/tunnels";
import keymap from "./ru/keymap";
import stats from "./ru/stats";
import help from "./ru/help";
import { tooltips } from "./ru/tooltips";
import automations from "./ru/automations";
import diagnostics from "./ru/diagnostics";
import nativePaneLab from "./ru/nativePaneLab";
import panes from "./ru/panes";
import tour from "./ru/tour";
import fileExplorer from "./ru/fileExplorer";
import harness from "./ru/harness";
import imageGen from "./ru/imageGen";
import messageOffer from "./ru/messageOffer";
import modelViewer from "./ru/modelViewer";
import permissionCard from "./ru/permissionCard";
import waitingCards from "./ru/waitingCards";
import subagentKinds from "./ru/subagentKinds";
import userProfile from "./ru/userProfile";

const ru: TranslationRecord & Record<string, string> = {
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
};

export default ru;
