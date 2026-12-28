/** The command line one launch would run, its placeholders highlighted. */
export default function CommandPreview({
	command,
	envLine,
}: {
	command: string;
	envLine: string | null;
}) {
	const parts = command.split(/(\{\{\w+\}\})/g);

	return (
		<div data-wheel-x className="bg-base border border-edge rounded-lg p-3 font-mono text-xs leading-relaxed overflow-x-auto">
			{envLine ? (
				<div className="text-fg-3 mb-1">
					<span className="text-fg-muted">env: </span>
					{envLine.split(/(AWS_(?:PROFILE|CONFIG_FILE|SHARED_CREDENTIALS_FILE)=.*?)(?=\s+[A-Z][A-Z0-9_]*=|$)/).map((part, index) => (
						<span key={index} className={index % 2 ? "streamer-private" : undefined}>{part}</span>
					))}
				</div>
			) : null}
			<div className="text-fg-2">
				<span className="text-fg-muted">$ </span>
				{parts.map((part, index) =>
					/^\{\{\w+\}\}$/.test(part) ? (
						<span key={index} className="text-accent font-semibold">
							{part}
						</span>
					) : (
						<span key={index}>{part}</span>
					),
				)}
			</div>
		</div>
	);
}
