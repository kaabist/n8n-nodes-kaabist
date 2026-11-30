import type { IDataObject } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';
import { sign } from '../nodes/Kaabist/shared/signature';
import { KaabistTrigger } from '../nodes/KaabistTrigger/KaabistTrigger.node';
import { fakeHook, fakeWebhook, httpError } from './helpers';

const trigger = new KaabistTrigger();
const hooks = trigger.webhookMethods.default;
const URL = 'https://n8n.example.com/webhook/abc/webhook';
const PARAMS: IDataObject = { events: ['job.succeeded', 'job.failed'], options: {} };

describe('Kaabist Trigger · webhook lifecycle', () => {
	it('registers the endpoint and keeps its id and secret', async () => {
		const { context, calls, staticData } = fakeHook({ ...PARAMS, options: { mode: 'live' } }, [
			() => ({
				id: 'whk_1',
				url: URL,
				events: ['job.succeeded'],
				status: 'active',
				secret: 'whsec_1',
			}),
		]);
		await expect(hooks.create.call(context)).resolves.toBe(true);
		expect(calls[0]!.options).toMatchObject({
			method: 'POST',
			url: 'https://api.kaab.ist/v1/webhooks',
			body: {
				url: URL,
				events: ['job.succeeded', 'job.failed'],
				mode: 'live',
				format: 'standard',
				description: 'n8n: Orders',
			},
		});
		expect(staticData).toEqual({ webhookId: 'whk_1', webhookSecret: 'whsec_1' });
	});

	it('keeps a matching endpoint and replaces a stale one', async () => {
		const fresh = fakeHook(
			PARAMS,
			[
				() => ({
					id: 'whk_1',
					url: URL,
					events: ['job.failed', 'job.succeeded'],
					status: 'active',
				}),
			],
			{ webhookId: 'whk_1', webhookSecret: 'whsec_1' },
		);
		await expect(hooks.checkExists.call(fresh.context)).resolves.toBe(true);

		const stale = fakeHook(
			PARAMS,
			[
				() => ({ id: 'whk_1', url: URL, events: ['job.succeeded'], status: 'active' }),
				() => undefined,
			],
			{ webhookId: 'whk_1', webhookSecret: 'whsec_1' },
		);
		await expect(hooks.checkExists.call(stale.context)).resolves.toBe(false);
		expect(stale.calls[1]!.options.method).toBe('DELETE');
		expect(stale.staticData).toEqual({});
	});

	it('treats a deleted endpoint as missing, and surfaces other errors', async () => {
		const gone = fakeHook(
			PARAMS,
			[
				() => {
					throw httpError(404, { error: { code: 'not_found', message: 'Not found' } });
				},
			],
			{
				webhookId: 'whk_1',
				webhookSecret: 'whsec_1',
			},
		);
		await expect(hooks.checkExists.call(gone.context)).resolves.toBe(false);
		expect(gone.staticData).toEqual({});

		const forbidden = fakeHook(
			PARAMS,
			[
				() => {
					throw httpError(403, {
						error: { code: 'forbidden', message: 'The key lacks the admin scope' },
					});
				},
			],
			{
				webhookId: 'whk_1',
			},
		);
		await expect(hooks.checkExists.call(forbidden.context)).rejects.toThrow(
			'The key lacks the admin scope',
		);
	});

	it('deletes the endpoint and forgets it, also when it is already gone', async () => {
		const { context, calls, staticData } = fakeHook(
			PARAMS,
			[
				() => {
					throw httpError(404, {});
				},
			],
			{
				webhookId: 'whk_1',
				webhookSecret: 'whsec_1',
			},
		);
		await expect(hooks.delete.call(context)).resolves.toBe(true);
		expect(calls[0]!.options).toMatchObject({
			method: 'DELETE',
			url: 'https://api.kaab.ist/v1/webhooks/whk_1',
		});
		expect(staticData).toEqual({});
	});
});

describe('Kaabist Trigger · deliveries', () => {
	const state = { webhookId: 'whk_1', webhookSecret: 'whsec_1' };
	const event = {
		id: 'evt_1',
		type: 'job.succeeded',
		created_at: '2026-11-30T10:00:00Z',
		org: 'org_1',
		mode: 'live',
		data: { job: 'job_1', program: 'acme-report@3', url: 'https://api.kaab.ist/v1/jobs/job_1' },
	};
	const deliver = (body: IDataObject, params: IDataObject, header?: string) => {
		const raw = JSON.stringify(body);
		const signature = header ?? sign(raw, 'whsec_1', Math.floor(Date.now() / 1000));
		return { raw, signature, params };
	};

	it('verifies the signature, fetches the job and starts the workflow', async () => {
		const { raw, signature } = deliver(event, PARAMS);
		const { context, calls } = fakeWebhook(
			PARAMS,
			{ rawBody: raw, headers: { 'kaab-signature': signature } },
			[() => ({ id: 'job_1', status: 'succeeded', data: { total: 3 } })],
			{ ...state },
		);
		const result = await trigger.webhook.call(context);
		expect(calls[0]!.options.url).toBe('https://api.kaab.ist/v1/jobs/job_1');
		expect(result.workflowData?.[0]?.[0]?.json).toEqual({
			...event,
			job: { id: 'job_1', status: 'succeeded', data: { total: 3 } },
		});
	});

	it('refuses a delivery with a wrong signature without running the workflow', async () => {
		const { raw } = deliver(event, PARAMS);
		const forged = sign(raw, 'whsec_other', Math.floor(Date.now() / 1000));
		const { context, sent, calls } = fakeWebhook(
			PARAMS,
			{ rawBody: raw, headers: { 'kaab-signature': forged } },
			[],
			{ ...state },
		);
		const result = await trigger.webhook.call(context);
		expect(result).toEqual({ noWebhookResponse: true });
		expect(sent.status).toBe(401);
		expect(calls).toHaveLength(0);
	});

	it('ignores pings and events of other programs', async () => {
		const ping = deliver({ ...event, type: 'ping', data: { url: 'x' } }, PARAMS);
		const pinged = fakeWebhook(
			PARAMS,
			{ rawBody: ping.raw, headers: { 'kaab-signature': ping.signature } },
			[],
			{ ...state },
		);
		await expect(trigger.webhook.call(pinged.context)).resolves.toEqual({});

		const filtered = { ...PARAMS, options: { program: 'other-program' } };
		const other = deliver(event, filtered);
		const skipped = fakeWebhook(
			filtered,
			{ rawBody: other.raw, headers: { 'kaab-signature': other.signature } },
			[],
			{ ...state },
		);
		await expect(trigger.webhook.call(skipped.context)).resolves.toEqual({});
	});

	it('passes the bare event on when fetching the job is off', async () => {
		const params = { ...PARAMS, options: { fetchJob: false, program: 'acme-report' } };
		const { raw, signature } = deliver(event, params);
		const { context, calls } = fakeWebhook(
			params,
			{ rawBody: raw, headers: { 'kaab-signature': signature } },
			[],
			{ ...state },
		);
		const result = await trigger.webhook.call(context);
		expect(calls).toHaveLength(0);
		expect(result.workflowData?.[0]?.[0]?.json).toEqual(event);
	});
});
