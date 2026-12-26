/** Import this first in a program that takes its work folder as its first argument: started by hand, it keeps out of the real dev3 home and its log. */
const workDir = process.argv[2];
if (!workDir) throw new Error("Give a work folder");
for (const key of Object.keys(process.env)) if (key.startsWith("DEV3_")) delete process.env[key];
process.env.HOME = workDir;
export {};
