/** The module that carries the contract into the compiled CLI, which has no source files to read. */
export function extensionTypesModule(contract: string): string {
	return `// Generated from contract.ts by scripts/generate-extension-types.ts. Do not edit.\nexport const EXTENSION_TYPES = ${JSON.stringify(contract)};\n`;
}
