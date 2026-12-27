import type { TranslationRecord } from "./en";
import common from "./pt-BR/common";
import dashboard from "./pt-BR/dashboard";
import kanban from "./pt-BR/kanban";
import settings from "./pt-BR/settings";
import infoPanel from "./pt-BR/infoPanel";
import terminal from "./pt-BR/terminal";
import updates from "./pt-BR/updates";
import columns from "./pt-BR/columns";
import tips from "./pt-BR/tips";
import gaugeDemo from "./pt-BR/gaugeDemo";
import overview from "./pt-BR/overview";
import scripts from "./pt-BR/scripts";
import tunnels from "./pt-BR/tunnels";
import keymap from "./pt-BR/keymap";
import stats from "./pt-BR/stats";
import help from "./pt-BR/help";
import { tooltips } from "./pt-BR/tooltips";
import automations from "./pt-BR/automations";
import diagnostics from "./pt-BR/diagnostics";
import nativePaneLab from "./pt-BR/nativePaneLab";
import panes from "./pt-BR/panes";
import tour from "./pt-BR/tour";
import fileExplorer from "./pt-BR/fileExplorer";
import harness from "./pt-BR/harness";
import imageGen from "./pt-BR/imageGen";
import messageOffer from "./pt-BR/messageOffer";
import modelViewer from "./pt-BR/modelViewer";
import permissionCard from "./pt-BR/permissionCard";
import waitingCards from "./pt-BR/waitingCards";
import subagentKinds from "./pt-BR/subagentKinds";
import userProfile from "./pt-BR/userProfile";

const ptBR: TranslationRecord & Record<string, string> = {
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

export default ptBR;
