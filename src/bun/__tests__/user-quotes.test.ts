import { expect, it } from "vitest";
import { splitUserText } from "../../shared/user-quotes";

const shown = (text: string) => splitUserText(text).map((piece) => [piece.kind, piece.text]);

it("draws only closed blocks outside a fence as quotes, and loses nothing", () => {
	const closed = 'look:\n  """ \n  a  *b*\n!!!\n```\n\nc\n"""\nthen\n!!!\nd\n!!!';
	expect(shown(closed)).toEqual([["text", "look:"], ["quote", "  a  *b*\n!!!\n```\n\nc"], ["text", "then"], ["quote", "d"]]);

	for (const plain of ['a\n"""\nb', 'say """x"""\n"""', 'a\n"""\nb\n!!!', '```py\n"""\ndoc\n"""\n```', '```\n"""\ndoc\n"""', '"""\n\n"""']) expect(shown(plain)).toEqual([["text", plain]]);
	expect(shown('```\n"""\n```\n"""\nq\n"""')).toEqual([["text", '```\n"""\n```'], ["quote", "q"]]);
});
