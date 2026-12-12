Short: dev3 tasks run setup and cleanup

A dev3 task now runs the project's setup script while it is prepared and its cleanup script before its folder goes, with no terminal; the preparing view shows the setup's output as it runs, its log stays in the task's folder, and a failed setup leaves a note and a badge instead of stopping the task. Its agent's commands see the project's env and the task's ports, and every turn carries the dev3 protocol and the task's recent notes.
