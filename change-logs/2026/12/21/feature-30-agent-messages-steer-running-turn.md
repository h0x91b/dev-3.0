Short: Peer messages steer a running agent

Messages other agents send to a dev3 harness task while it works now steer the run at its next step, like pressing Enter, instead of waiting in Up next for the run to end or being bundled with your Tab queue. They show in the tray as pending steers under their sender until the agent reads them, counted apart from what still waits for after the run; one the run never took (a Stop, a question, a parked approval) goes back to the queue and is still delivered exactly once.
