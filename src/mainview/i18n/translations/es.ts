import type { TranslationRecord } from "./en";
import common from "./es/common";
import dashboard from "./es/dashboard";
import kanban from "./es/kanban";
import settings from "./es/settings";
import infoPanel from "./es/infoPanel";
import terminal from "./es/terminal";
import updates from "./es/updates";
import columns from "./es/columns";
import tips from "./es/tips";
import gaugeDemo from "./es/gaugeDemo";
import overview from "./es/overview";
import scripts from "./es/scripts";
import tunnels from "./es/tunnels";
import keymap from "./es/keymap";
import stats from "./es/stats";
import help from "./es/help";
import { tooltips } from "./es/tooltips";
import automations from "./es/automations";
import diagnostics from "./es/diagnostics";
import nativePaneLab from "./es/nativePaneLab";
import panes from "./es/panes";
import tour from "./es/tour";
import fileExplorer from "./es/fileExplorer";
import harness from "./es/harness";
import imageGen from "./es/imageGen";
import messageOffer from "./es/messageOffer";
import modelViewer from "./es/modelViewer";
import permissionCard from "./es/permissionCard";
import waitingCards from "./es/waitingCards";
import subagentKinds from "./es/subagentKinds";
import userProfile from "./es/userProfile";

const es: TranslationRecord & Record<string, string> = {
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

export default es;
