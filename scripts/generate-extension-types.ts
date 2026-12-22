/** Writes the text `dev3 extension types` prints from `src/shared/extension-types/contract.ts`. Run it after editing that file. */
import { extensionTypesModule } from "../src/shared/extension-types/render";

const dir = `${import.meta.dir}/../src/shared/extension-types`;
await Bun.write(`${dir}/text.ts`, extensionTypesModule(await Bun.file(`${dir}/contract.ts`).text()));
