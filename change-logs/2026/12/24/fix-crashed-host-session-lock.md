Short: Recover crashed native terminals at once

A native terminal whose host process was killed while saving its state can be cleaned up and restarted immediately. Before, the lock it left behind was honoured for 30 seconds even though its owner was dead, so every cleanup or restart in that window failed after 5 seconds.
