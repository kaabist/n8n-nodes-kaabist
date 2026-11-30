// Webhook signatures, as Kaabist sends them.
//
// `Kaab-Signature: t=<unix seconds>,v1=<hex>` — the HMAC-SHA256, under the endpoint's whole
// `whsec_…` secret, of `"<t>.<raw body>"`. During a secret rotation a second `v1` follows, and a
// delivery is genuine when any `v1` matches. A timestamp more than 300 s from now is refused. The
// body must be the bytes as they arrived, before any JSON parser touched them.
import { createHmac, timingSafeEqual } from 'crypto';

export const SIGNATURE_HEADER = 'kaab-signature';
export const DEFAULT_TOLERANCE_SECONDS = 300;

/** Why `header` does not verify `rawBody` under `secret`, or `null` when it does. */
export function signatureProblem(
	rawBody: Buffer | string,
	header: string | undefined,
	secret: string,
	nowSeconds: number = Math.floor(Date.now() / 1000),
	toleranceSeconds: number = DEFAULT_TOLERANCE_SECONDS,
): string | null {
	if (header === undefined || header === '') return 'no Kaab-Signature header';
	const parts = header.split(',').map((part) => part.trim());
	const stamp = parts.find((part) => part.startsWith('t='));
	if (stamp === undefined) return 'the signature has no timestamp';
	const timestamp = Number(stamp.slice(2));
	if (!Number.isInteger(timestamp)) return "the signature's timestamp is not a number";
	if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) {
		return `the signature's timestamp is more than ${toleranceSeconds} s from now`;
	}
	const body = typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody;
	const signed = Buffer.concat([Buffer.from(`${timestamp}.`, 'utf8'), body]);
	const expected = createHmac('sha256', secret).update(signed).digest();
	const matches = parts
		.filter((part) => part.startsWith('v1='))
		.map((part) => Buffer.from(part.slice(3), 'hex'))
		.some((given) => given.length === expected.length && timingSafeEqual(given, expected));
	return matches ? null : 'no v1 signature matches the secret';
}

/** What Kaabist sends for `rawBody`; for tests of the receiver. */
export function sign(rawBody: string, secret: string, timestamp: number): string {
	const signed = Buffer.concat([
		Buffer.from(`${timestamp}.`, 'utf8'),
		Buffer.from(rawBody, 'utf8'),
	]);
	return `t=${timestamp},v1=${createHmac('sha256', secret).update(signed).digest('hex')}`;
}
