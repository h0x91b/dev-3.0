/** Cards whose red questions badge went up while a busy board held up their move into User questions. */
const raisedEarly = new Set<string>();

/** False when the card's badge is up already. */
export function noteEarlyQuestionsBadge(taskId: string): boolean {
	if (raisedEarly.has(taskId)) return false;
	raisedEarly.add(taskId);
	return true;
}

/** Whether the badge of this question is up already. Asking forgets it: the next question raises its own. */
export const takeEarlyQuestionsBadge = (taskId: string): boolean => raisedEarly.delete(taskId);
