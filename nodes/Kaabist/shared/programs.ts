// Program references and the inputs a program declares, turned into n8n fields.
import type { IDataObject, INodePropertyOptions, ResourceMapperField } from 'n8n-workflow';
import type { InputSpec, ProgramObject } from './types';

const VERSION_NUMBER = /^[1-9][0-9]*$/;

/**
 * The `program` a job names: `acme-report` (alias `latest`), `acme-report@3`, or
 * `acme-report@production`. A blank version leaves the API to pick `latest`.
 */
export function programRef(name: string, version: string): string {
	const program = name.trim();
	const at = version.trim();
	if (program === '') throw new Error('Choose a program');
	if (program.includes('@')) return program;
	return at === '' ? program : `${program}@${at}`;
}

/** The version number a version field names on a program: a number, an alias, or blank for `latest`. */
export function resolveVersion(program: ProgramObject, version: string): number {
	const at = version.trim();
	if (VERSION_NUMBER.test(at)) return Number(at);
	const alias = at === '' ? 'latest' : at;
	const number =
		program.aliases[alias] ?? (alias === 'latest' ? program.latest_version : undefined);
	if (number === undefined || number < 1) {
		throw new Error(`Program "${program.name}" has no version or alias "${alias}"`);
	}
	return number;
}

/** Splits `name@version` as a user may type it in the program field. */
export function splitProgramRef(value: string): { name: string; version: string } {
	const at = value.indexOf('@');
	return at === -1
		? { name: value.trim(), version: '' }
		: { name: value.slice(0, at).trim(), version: value.slice(at + 1).trim() };
}

function specObject(spec: InputSpec): Exclude<InputSpec, string> {
	return typeof spec === 'string' ? { type: spec } : spec;
}

/** One resource-mapper field per declared input, in declaration order. */
export function inputFields(inputs: Record<string, InputSpec> | undefined): ResourceMapperField[] {
	return Object.entries(inputs ?? {}).map(([name, raw]) => {
		const spec = specObject(raw);
		const type = spec.type ?? 'string';
		const required = spec.required ?? spec.default === undefined;
		const field: ResourceMapperField = {
			id: name,
			displayName: type === 'secret' ? `${name} (secret)` : name,
			required,
			defaultMatch: false,
			canBeUsedToMatch: false,
			display: true,
			type: 'string',
		};
		if (type === 'number') field.type = 'number';
		if (type === 'boolean') field.type = 'boolean';
		if (type === 'enum' && Array.isArray(spec.values)) {
			field.type = 'options';
			field.options = spec.values.map(
				(value): INodePropertyOptions => ({ name: String(value), value: String(value) }),
			);
		}
		return field;
	});
}

/** The values a mapper or a JSON field holds, without the blanks the user left. */
export function cleanInputs(values: IDataObject | null | undefined): IDataObject {
	const out: IDataObject = {};
	for (const [key, value] of Object.entries(values ?? {})) {
		if (value === null || value === undefined || value === '') continue;
		out[key] = value;
	}
	return out;
}

/** Comma- or newline-separated tags, trimmed, blanks dropped. */
export function splitList(value: string): string[] {
	return value
		.split(/[,\n]/)
		.map((part) => part.trim())
		.filter((part) => part !== '');
}
