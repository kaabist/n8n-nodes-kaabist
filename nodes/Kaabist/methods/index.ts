import type {
	IDataObject,
	ILoadOptionsFunctions,
	INodeListSearchResult,
	ResourceMapperFields,
} from 'n8n-workflow';
import { requestPath } from 'n8n-workflow';
import { inputFields, resolveVersion, splitProgramRef } from '../shared/programs';
import { kaabistApiRequest } from '../shared/transport';
import type { Page, ProgramObject, ProgramVersionObject } from '../shared/types';

/** The organisation's programs for the program picker, filtered by the typed text. */
export async function searchPrograms(
	this: ILoadOptionsFunctions,
	filter?: string,
	paginationToken?: string,
): Promise<INodeListSearchResult> {
	const qs: IDataObject = { limit: 100 };
	if (paginationToken) qs.cursor = paginationToken;
	const page = await kaabistApiRequest<Page<ProgramObject>>(this, 'GET', requestPath`/programs`, {
		qs,
	});
	const needle = (filter ?? '').trim().toLowerCase();
	const results = page.data
		.filter(
			(program) =>
				needle === '' ||
				program.name.toLowerCase().includes(needle) ||
				(program.description ?? '').toLowerCase().includes(needle),
		)
		.map((program) => ({
			name: program.name,
			value: program.name,
			description: program.description ?? undefined,
			url: `https://app.kaab.ist/programs/${encodeURIComponent(program.id)}`,
		}));
	return { results, paginationToken: page.next_cursor ?? undefined };
}

/** One field per input the chosen program version declares. */
export async function getProgramInputs(this: ILoadOptionsFunctions): Promise<ResourceMapperFields> {
	const value = this.getNodeParameter('program', '', { extractValue: true }) as string;
	const typed = splitProgramRef(value);
	if (typed.name === '') return { fields: [], emptyFieldsNotice: 'Choose a program first' };
	const version = typed.version || (this.getNodeParameter('programVersion', '') as string);

	const program = await kaabistApiRequest<ProgramObject>(
		this,
		'GET',
		requestPath`/programs/${typed.name}`,
	);
	const number = resolveVersion(program, version);
	const programVersion = await kaabistApiRequest<ProgramVersionObject>(
		this,
		'GET',
		requestPath`/programs/${program.id}/versions/${number}`,
	);
	return {
		fields: inputFields(programVersion.definition.inputs),
		emptyFieldsNotice: 'This program declares no inputs',
	};
}
