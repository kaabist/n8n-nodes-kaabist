// Following a job until it settles or parks.
//
// `GET /jobs/{id}` with `Prefer: wait=<s>` holds the request until the job's status differs from
// `since_status` (or the wait runs out), so a job that is not moving costs one request a minute,
// not one a second. The wait ends when the job is finished (succeeded, failed, canceled) or parked
// (awaiting_input, needs_attention): a parked job needs somebody, and the workflow decides who.
import { PARKED_STATUSES, TERMINAL_STATUSES, type Job } from './types';

/** `Prefer: wait` is capped at 60 s by the API. */
export const MAX_WAIT_SECONDS = 60;

export type GetJob = (sinceStatus: string, waitSeconds: number) => Promise<Job>;

export interface WaitResult {
	job: Job;
	/** The time ran out while the job was still queued or running. */
	timedOut: boolean;
}

export function isSettled(job: Job): boolean {
	return TERMINAL_STATUSES.has(job.status) || PARKED_STATUSES.has(job.status);
}

export async function waitForJob(
	initial: Job,
	getJob: GetJob,
	timeoutMs: number,
	now: () => number = Date.now,
): Promise<WaitResult> {
	const deadline = now() + timeoutMs;
	let job = initial;
	while (!isSettled(job)) {
		const remaining = deadline - now();
		if (remaining <= 0) return { job, timedOut: true };
		const waitSeconds = Math.max(1, Math.min(MAX_WAIT_SECONDS, Math.ceil(remaining / 1000)));
		job = await getJob(job.status, waitSeconds);
	}
	return { job, timedOut: false };
}
