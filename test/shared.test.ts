import { describe, expect, it } from 'vitest';
import {
	cleanInputs,
	inputFields,
	programRef,
	resolveVersion,
	splitList,
	splitProgramRef,
} from '../nodes/Kaabist/shared/programs';
import { sign, signatureProblem } from '../nodes/Kaabist/shared/signature';
import type { Job, ProgramObject } from '../nodes/Kaabist/shared/types';
import { waitForJob } from '../nodes/Kaabist/shared/wait';

describe('signatureProblem', () => {
	const body = '{"id":"evt_1","type":"job.succeeded"}';
	const secret = 'whsec_test';
	const now = 1_800_000_000;

	it('accepts what Kaabist signs', () => {
		expect(signatureProblem(body, sign(body, secret, now), secret, now)).toBeNull();
	});

	it('accepts a delivery signed under either secret during a rotation', () => {
		const old = sign(body, 'whsec_old', now);
		const current = sign(body, secret, now).split(',')[1];
		expect(signatureProblem(body, `${old},${current}`, secret, now)).toBeNull();
	});

	it('refuses a changed body, another secret, a missing header and an old timestamp', () => {
		const header = sign(body, secret, now);
		expect(signatureProblem(`${body} `, header, secret, now)).toMatch(/no v1 signature/);
		expect(signatureProblem(body, header, 'whsec_other', now)).toMatch(/no v1 signature/);
		expect(signatureProblem(body, undefined, secret, now)).toMatch(/no Kaab-Signature/);
		expect(signatureProblem(body, header, secret, now + 301)).toMatch(/300 s/);
		expect(signatureProblem(body, 'v1=abcd', secret, now)).toMatch(/no timestamp/);
	});
});

describe('program references', () => {
	const program: ProgramObject = {
		id: 'prg_1',
		name: 'acme-report',
		description: null,
		latest_version: 4,
		aliases: { latest: 4, production: 3 },
	};

	it('joins a name and a version, and leaves a blank version to the API', () => {
		expect(programRef('acme-report', '')).toBe('acme-report');
		expect(programRef('acme-report', 'production')).toBe('acme-report@production');
		expect(programRef(' acme-report ', '3')).toBe('acme-report@3');
		expect(programRef('acme-report@2', 'production')).toBe('acme-report@2');
		expect(() => programRef('', '')).toThrow(/Choose a program/);
	});

	it('splits a typed name@version', () => {
		expect(splitProgramRef('acme@production')).toEqual({ name: 'acme', version: 'production' });
		expect(splitProgramRef('acme')).toEqual({ name: 'acme', version: '' });
	});

	it('resolves numbers, aliases and blank to a version number', () => {
		expect(resolveVersion(program, '')).toBe(4);
		expect(resolveVersion(program, 'production')).toBe(3);
		expect(resolveVersion(program, '2')).toBe(2);
		expect(() => resolveVersion(program, 'staging')).toThrow(/no version or alias "staging"/);
	});
});

describe('inputFields', () => {
	it('turns every InputSpec form into a field', () => {
		const fields = inputFields({
			email: 'string',
			password: { type: 'secret' },
			count: { type: 'number', default: 10 },
			mode: { type: 'enum', values: ['fast', 'full'], default: 'fast' },
			notify: { type: 'boolean', required: false },
		});
		expect(fields.map((field) => [field.id, field.type, field.required])).toEqual([
			['email', 'string', true],
			['password', 'string', true],
			['count', 'number', false],
			['mode', 'options', false],
			['notify', 'boolean', false],
		]);
		expect(fields[1]?.displayName).toBe('password (secret)');
		expect(fields[3]?.options).toEqual([
			{ name: 'fast', value: 'fast' },
			{ name: 'full', value: 'full' },
		]);
	});

	it('gives no fields for a program without inputs', () => {
		expect(inputFields(undefined)).toEqual([]);
	});
});

describe('cleanInputs and splitList', () => {
	it('drops blanks but keeps false and zero', () => {
		expect(cleanInputs({ a: '', b: null, c: 0, d: false, e: 'x' })).toEqual({
			c: 0,
			d: false,
			e: 'x',
		});
	});

	it('splits tags on commas and newlines', () => {
		expect(splitList('customer:42, nightly\n\n eu ')).toEqual(['customer:42', 'nightly', 'eu']);
	});
});

describe('waitForJob', () => {
	const job = (status: Job['status']): Job => ({ id: 'job_1', status });

	it('long-polls from the last status seen until the job settles', async () => {
		const seen: Array<[string, number]> = [];
		const answers = [job('running'), job('succeeded')];
		const result = await waitForJob(
			job('queued'),
			async (since, wait) => {
				seen.push([since, wait]);
				return answers.shift() ?? job('failed');
			},
			300_000,
			() => 0,
		);
		expect(result).toEqual({ job: job('succeeded'), timedOut: false });
		expect(seen).toEqual([
			['queued', 60],
			['running', 60],
		]);
	});

	it('stops at a parked job', async () => {
		const result = await waitForJob(job('running'), async () => job('awaiting_input'), 60_000);
		expect(result.job.status).toBe('awaiting_input');
	});

	it('returns a settled job without a request', async () => {
		const result = await waitForJob(
			job('succeeded'),
			async () => {
				throw new Error('no request expected');
			},
			1,
		);
		expect(result.timedOut).toBe(false);
	});

	it('shortens the last poll to the time left and reports a timeout', async () => {
		let clock = 0;
		const waits: number[] = [];
		const result = await waitForJob(
			job('queued'),
			async (_since, wait) => {
				waits.push(wait);
				clock += wait * 1000;
				return job('running');
			},
			90_000,
			() => clock,
		);
		expect(waits).toEqual([60, 30]);
		expect(result).toEqual({ job: job('running'), timedOut: true });
	});
});
