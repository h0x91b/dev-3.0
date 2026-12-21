Short: Context meter updates right after edits

The dev3 harness composer's "context left" meter, and the Session panel's Context row, now move as soon as the agent's context edits or topic folds take effect, while the turn is still running, instead of waiting for the next model reply. Until that reply measures the context again the figure is marked as an estimate with a "~".
