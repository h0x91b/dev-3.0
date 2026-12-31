/** What the host reports about an install's own progress: fixed words and coarse buckets only (telemetry rule 1). */
export type SinceFirstRun = "under_10m" | "10m_1h" | "1h_1d" | "1d_7d" | "7d_30d" | "30d_plus";

export type FirstWorkEvent = {
	name: "first_project_added" | "first_task_created" | "first_agent_launched" | "first_task_completed";
	params: { since_first_run: SinceFirstRun };
};

export type WorkDayEvent = {
	name: "work_day";
	/** Noon of the finished day, epoch ms, to backdate the hit. Never the time of an action. */
	at?: number;
	params: {
		/** Work days among the seven ending on this one. */
		days_in_week: "1" | "2-3" | "4+";
		/** `returned`: 14 days or more after the previous work day. */
		user_state: "new" | "continuing" | "returned";
		/** A person, not only agents and automations, created or launched something that day. */
		person_work: boolean;
	};
};

export type WorkHistoryEvent = FirstWorkEvent | WorkDayEvent;
