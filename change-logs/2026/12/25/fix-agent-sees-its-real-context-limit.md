Short: dev3 Agent sees its real limit

dev3 Agent now reads its context's size against the point where the chat compacts, as your panel does, and in tokens without percentages: "272k of 600k tokens" instead of "272k of 1.0M tokens (27%)". Both now count to the real compaction point on every model, and the Context and Session tabs name it.
