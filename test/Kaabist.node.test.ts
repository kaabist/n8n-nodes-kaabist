import type { IDataObject, ILoadOptionsFunctions } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';
import { Kaabist } from '../nodes/Kaabist/Kaabist.node';
import { getProgramInputs, searchPrograms } from '../nodes/Kaabist/methods';
import { fakeExecute, httpError } from './helpers';

const node = new Kaabist();

const RUN: IDataObject = {
	resource: 'job',
	operation: 'run',
	source: 'program',
	program: { mode: 'list', value: 'acme-report' },
	programVersion: 'production',
	inputsMode: 'mapper',
	inputs: { mappingMode: 'defineBelow', value: { report_id: '42', note: '' } },
	waitForCompletion: true,
	timeout: 300,
	output: 'data',
	errorOnFailure: true,
	runOptions: { tags: 'customer:42, nightly', maxTier: 'browser' },
};

describe('Kaabist · Job · Run', () => {
	it('posts the job with an idempotency key, then long-polls until it succeeds', async () => {
		const { context, calls } = fakeExecute(RUN, [
			() => ({ id: 'job_1', status: 'queued' }),
			() => ({ id: 'job_1', status: 'running' }),
			() => ({ id: 'job_1', status: 'succeeded', data: { title: 'Report 42' } }),
		]);
		const [out] = await node.execute.call(context);

		expect(out).toEqual([{ json: { title: 'Report 42' }, pairedItem: { item: 0 } }]);
		expect(calls).toHaveLength(3);
		const post = calls[0]!.options;
		expect(post.method).toBe('POST');
		expect(post.url).toBe('https://api.kaab.ist/v1/jobs');
		expect(post.body).toEqual({
			program: 'acme-report@production',
			inputs: { report_id: '42' },
			options: { max_tier: 'browser' },
			tags: ['customer:42', 'nightly'],
		});
		expect(post.headers).toMatchObject({
			'Idempotency-Key': expect.stringMatching(/^n8n:exec-1:node-1:0:[0-9a-z]+$/),
			Prefer: 'wait=60',
		});
		const poll = calls[1]!.options;
		expect(poll.url).toBe('https://api.kaab.ist/v1/jobs/job_1');
		expect(poll.qs).toEqual({ since_status: 'queued' });
		expect(poll.headers).toMatchObject({ Prefer: 'wait=60' });
		expect(calls[2]!.options.qs).toEqual({ since_status: 'running' });
		expect(calls.every((call) => call.authenticated)).toBe(true);
	});

	it('keys each request body apart, so a tool called twice in one execution runs twice', async () => {
		const urlRun = (extract: IDataObject): IDataObject => ({
			...RUN,
			source: 'url',
			url: 'https://example.com/blog',
			extract,
			waitForCompletion: false,
			runOptions: {},
		});
		const key = async (params: IDataObject): Promise<unknown> => {
			const { context, calls } = fakeExecute(params, [() => ({ id: 'job_1', status: 'queued' })]);
			await node.execute.call(context);
			return calls[0]!.options.headers?.['Idempotency-Key'];
		};
		const first = await key(urlRun({ title: 'h1', links: { selector: 'a', many: true } }));
		const sameReordered = await key(urlRun({ links: { many: true, selector: 'a' }, title: 'h1' }));
		const other = await key(urlRun({ title: 'h1' }));
		expect(first).toBe(sameReordered);
		expect(other).not.toBe(first);
		expect(await key({ ...urlRun({ title: 'h1' }), runOptions: { idempotencyKey: 'mine' } })).toBe(
			'mine',
		);
	});

	it('returns the queued job at once when waiting is off', async () => {
		const { context, calls } = fakeExecute({ ...RUN, waitForCompletion: false }, [
			() => ({ id: 'job_1', status: 'queued' }),
		]);
		const [out] = await node.execute.call(context);
		expect(out?.[0]?.json).toEqual({ id: 'job_1', status: 'queued' });
		expect(calls[0]!.options.headers).not.toHaveProperty('Prefer');
	});

	it('passes a parked job on whole, so the workflow can answer it', async () => {
		const parked = {
			id: 'job_1',
			status: 'awaiting_input',
			input_request: { name: 'otp', prompt: 'SMS code' },
		};
		const { context } = fakeExecute(RUN, [() => parked]);
		const [out] = await node.execute.call(context);
		expect(out?.[0]?.json).toEqual(parked);
	});

	it('fails the node on a failed job, and passes it on when asked not to', async () => {
		const failed = {
			id: 'job_1',
			status: 'failed',
			error: { code: 'blocked', message: 'Blocked' },
		};
		const strict = fakeExecute(RUN, [() => failed]);
		await expect(node.execute.call(strict.context)).rejects.toThrow('Job job_1 failed: Blocked');

		const lenient = fakeExecute({ ...RUN, errorOnFailure: false }, [() => failed]);
		const [out] = await node.execute.call(lenient.context);
		expect(out?.[0]?.json).toEqual(failed);
	});

	it('runs a URL with an extract schema from JSON', async () => {
		const params = {
			...RUN,
			source: 'url',
			url: 'https://example.com/p/1',
			extract: '{"price": ".price"}',
			output: 'job',
			runOptions: {},
		};
		const { context, calls } = fakeExecute(params, [
			() => ({ id: 'job_2', status: 'succeeded', data: { price: '10' } }),
		]);
		await node.execute.call(context);
		expect(calls[0]!.options.body).toEqual({
			url: 'https://example.com/p/1',
			extract: { price: '.price' },
		});
	});

	it("turns Kaabist's error envelope into the node error's message", async () => {
		const { context } = fakeExecute(RUN, [
			() => {
				throw httpError(402, {
					error: {
						code: 'insufficient_credits',
						message: 'Not enough credits',
						request_id: 'req_1',
					},
				});
			},
		]);
		await expect(node.execute.call(context)).rejects.toMatchObject({
			message: 'Not enough credits',
			description: 'insufficient_credits · request req_1',
		});
	});

	it('reports the error as an item when the node continues on fail', async () => {
		const { context } = fakeExecute(
			RUN,
			[() => ({ id: 'job_1', status: 'failed', error: { message: 'x' } })],
			{
				continueOnFail: true,
			},
		);
		const [out] = await node.execute.call(context);
		expect(out?.[0]?.json).toEqual({ error: 'Job job_1 failed: x' });
	});
});

describe('Kaabist · Job · other operations', () => {
	it('answers an input request and waits for the job to finish', async () => {
		const params = {
			resource: 'job',
			operation: 'provideInput',
			jobId: 'job_1',
			inputName: 'otp',
			inputValue: '123456',
			waitAfterInput: true,
			timeout: 60,
			output: 'job',
			errorOnFailure: true,
		};
		const { context, calls } = fakeExecute(params, [
			() => ({ id: 'job_1', status: 'running' }),
			() => ({ id: 'job_1', status: 'succeeded' }),
		]);
		await node.execute.call(context);
		expect(calls[0]!.options.url).toBe('https://api.kaab.ist/v1/jobs/job_1/input');
		expect(calls[0]!.options.body).toEqual({ values: { otp: '123456' } });
	});

	it('resumes with the chosen action', async () => {
		const base = { resource: 'job', operation: 'resume', jobId: 'job_1', waitAfterInput: false };
		const cases: Array<[IDataObject, IDataObject]> = [
			[{ resumeAction: 'continue' }, { continue: true }],
			[{ resumeAction: 'abort' }, { abort: true }],
			[{ resumeAction: 'retry_from', checkpoint: 'logged_in' }, { retry_from: 'logged_in' }],
			[
				{ resumeAction: 'apply', proposalId: 'prp_1', promote: true },
				{ apply: 'prp_1', promote: true },
			],
		];
		for (const [params, body] of cases) {
			const { context, calls } = fakeExecute({ ...base, ...params }, [
				() => ({ id: 'job_1', status: 'queued' }),
			]);
			await node.execute.call(context);
			expect(calls[0]!.options.body).toEqual(body);
		}
	});

	it('pages through jobs with filters until the limit', async () => {
		const params = {
			resource: 'job',
			operation: 'getAll',
			returnAll: false,
			limit: 3,
			filters: { status: 'failed', tag: 'nightly' },
		};
		const { context, calls } = fakeExecute(params, [
			() => ({ data: [{ id: 'job_1' }, { id: 'job_2' }], next_cursor: 'c1' }),
			() => ({ data: [{ id: 'job_3' }], next_cursor: 'c2' }),
		]);
		const [out] = await node.execute.call(context);
		expect(out?.map((item) => item.json.id)).toEqual(['job_1', 'job_2', 'job_3']);
		expect(calls[0]!.options.qs).toEqual({ status: 'failed', tag: 'nightly', limit: 3 });
		expect(calls[1]!.options.qs).toEqual({
			status: 'failed',
			tag: 'nightly',
			limit: 1,
			cursor: 'c1',
		});
	});

	it('downloads an artifact from its presigned URL without sending the key there', async () => {
		const params = {
			resource: 'job',
			operation: 'downloadArtifact',
			jobId: 'job_1',
			artifactName: 'report',
			binaryPropertyName: 'data',
		};
		const { context, calls } = fakeExecute(params, [
			() => ({
				statusCode: 302,
				headers: { location: 'https://files.kaab.ist/a/report?sig=1' },
				body: Buffer.alloc(0),
			}),
			() => ({
				statusCode: 200,
				headers: {
					'content-type': 'application/pdf',
					'content-disposition': 'attachment; filename="report-42.pdf"',
				},
				body: Buffer.from('%PDF'),
			}),
		]);
		const [out] = await node.execute.call(context);

		expect(calls[0]).toMatchObject({
			authenticated: true,
			options: {
				url: 'https://api.kaab.ist/v1/jobs/job_1/artifacts/report',
				disableFollowRedirect: true,
			},
		});
		expect(calls[1]).toMatchObject({
			authenticated: false,
			options: { url: 'https://files.kaab.ist/a/report?sig=1' },
		});
		expect(calls[1]!.options.headers).toBeUndefined();
		expect(out?.[0]?.binary?.data).toMatchObject({
			fileName: 'report-42.pdf',
			mimeType: 'application/pdf',
			data: Buffer.from('%PDF').toString('base64'),
		});
	});

	it('refuses an ID that would leave its path segment', async () => {
		const { context, calls } = fakeExecute(
			{ resource: 'job', operation: 'get', jobId: 'job_1/../org' },
			[],
		);
		await expect(node.execute.call(context)).rejects.toThrow(/not allowed/);
		expect(calls).toHaveLength(0);
	});

	it('uses a self-hosted base URL from the credential', async () => {
		const { context, calls } = fakeExecute(
			{ resource: 'job', operation: 'get', jobId: 'job_1' },
			[() => ({ id: 'job_1', status: 'queued' })],
			{ baseUrl: 'https://kaab.internal.example/v1/' },
		);
		await node.execute.call(context);
		expect(calls[0]!.options.url).toBe('https://kaab.internal.example/v1/jobs/job_1');
	});
});

describe('Kaabist · Proposal', () => {
	it('approves with promote and site memory', async () => {
		const params = {
			resource: 'proposal',
			operation: 'approve',
			proposalId: 'prp_1',
			approveOptions: { promote: true, rememberSite: true, notes: 'ok' },
		};
		const { context, calls } = fakeExecute(params, [() => ({ id: 'prp_1', status: 'approved' })]);
		await node.execute.call(context);
		expect(calls[0]!.options.url).toBe('https://api.kaab.ist/v1/proposals/prp_1/approve');
		expect(calls[0]!.options.body).toEqual({ promote: true, remember: 'site', notes: 'ok' });
	});
});

describe('Kaabist · load options', () => {
	it("maps the chosen version's declared inputs", async () => {
		const { context, calls } = fakeExecute(
			{ program: { mode: 'list', value: 'acme-report' }, programVersion: 'production' },
			[
				() => ({
					id: 'prg_1',
					name: 'acme-report',
					latest_version: 4,
					aliases: { latest: 4, production: 3 },
				}),
				() => ({
					version: 3,
					definition: { inputs: { report_id: 'string', password: { type: 'secret' } } },
				}),
			],
		);
		const result = await getProgramInputs.call(context as unknown as ILoadOptionsFunctions);
		expect(calls[1]!.options.url).toBe('https://api.kaab.ist/v1/programs/prg_1/versions/3');
		expect(result.fields.map((field) => field.id)).toEqual(['report_id', 'password']);
	});

	it('filters programs by the typed text and pages by cursor', async () => {
		const { context } = fakeExecute({}, [
			() => ({
				data: [
					{ id: 'prg_1', name: 'acme-report', description: null },
					{ id: 'prg_2', name: 'prices', description: 'Competitor prices' },
				],
				next_cursor: 'c1',
			}),
		]);
		const result = await searchPrograms.call(
			context as unknown as ILoadOptionsFunctions,
			'competitor',
		);
		expect(result.results.map((row) => row.value)).toEqual(['prices']);
		expect(result.paginationToken).toBe('c1');
	});
});
