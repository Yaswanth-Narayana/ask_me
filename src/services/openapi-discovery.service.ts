import { Injectable } from '@nestjs/common';
import { EmbeddingService } from './embedding.service';
import { MongoService } from './mongo.service';
import { Logger } from '../utils/logger';
import { ApiEndpointDoc, ApiParameter } from '../types';

interface OpenApiSpec {
	openapi?: string;
	swagger?: string;
	info?: { title?: string; version?: string };
	paths?: Record<string, Record<string, OpenApiOperation>>;
	components?: { schemas?: Record<string, any> };
	servers?: Array<{ url: string }>;
}

interface OpenApiOperation {
	summary?: string;
	description?: string;
	operationId?: string;
	parameters?: OpenApiParameter[];
	requestBody?: {
		content?: {
			'application/json'?: { schema?: any };
		};
	};
	tags?: string[];
}

interface OpenApiParameter {
	name: string;
	in: 'path' | 'query' | 'header' | 'cookie';
	required?: boolean;
	description?: string;
	schema?: { type?: string };
}

@Injectable()
export class OpenApiDiscoveryService {
	private readonly logger = new Logger('OpenApiDiscoveryService');

	constructor(
		private readonly embeddingService: EmbeddingService,
		private readonly mongoService: MongoService,
	) { }

	/**
	 * Fetch an OpenAPI/Swagger spec from a URL, parse it,
	 * embed each endpoint, and store in MongoDB.
	 */
	async discoverFromUrl(specUrl: string): Promise<{ ingested: number; skipped: number }> {
		this.logger.info(`Fetching OpenAPI spec from: ${specUrl}`);
		const response = await fetch(specUrl);
		if (!response.ok) {
			throw new Error(`Failed to fetch spec: ${response.statusText}`);
		}
		const spec: OpenApiSpec = await response.json();
		return this.processSpec(spec);
	}

	/**
	 * Parse a raw OpenAPI spec object directly.
	 */
	async discoverFromSpec(spec: OpenApiSpec): Promise<{ ingested: number; skipped: number }> {
		return this.processSpec(spec);
	}

	private async processSpec(spec: OpenApiSpec): Promise<{ ingested: number; skipped: number }> {
		const endpoints = this.extractEndpoints(spec);
		this.logger.info(`Extracted ${endpoints.length} endpoints from spec`);

		if (!endpoints.length) return { ingested: 0, skipped: 0 };

		const embedded = await Promise.all(
			endpoints.map((ep) => this.embeddingService.embedApiEndpoint(ep)),
		);

		await this.mongoService.insertApiEndpoints(embedded);
		return { ingested: embedded.length, skipped: 0 };
	}

	private extractEndpoints(
		spec: OpenApiSpec,
	): Omit<ApiEndpointDoc, 'embedding' | 'embeddingText' | 'createdAt'>[] {
		const results: Omit<ApiEndpointDoc, 'embedding' | 'embeddingText' | 'createdAt'>[] = [];

		if (!spec.paths) return results;

		const SUPPORTED_METHODS = ['get', 'post', 'put', 'patch', 'delete'];

		for (const [path, pathItem] of Object.entries(spec.paths)) {
			for (const method of SUPPORTED_METHODS) {
				const operation: OpenApiOperation = (pathItem as any)[method];
				if (!operation) continue;

				const parameters = this.extractParameters(operation, spec);

				const description =
					operation.summary ||
					operation.description ||
					`${method.toUpperCase()} ${path}`;

				results.push({
					method: method.toUpperCase(),
					path,
					description,
					parameters,
				});
			}
		}

		return results;
	}

	private extractParameters(
		operation: OpenApiOperation,
		spec: OpenApiSpec,
	): ApiParameter[] {
		const params: ApiParameter[] = [];

		// Path & query params
		for (const p of operation.parameters || []) {
			if (p.in === 'header' || p.in === 'cookie') continue;
			params.push({
				name: p.name,
				in: p.in as 'path' | 'query',
				required: p.required ?? p.in === 'path',
				description: p.description,
				type: p.schema?.type || 'string',
			});
		}

		// Request body fields
		const bodySchema =
			operation.requestBody?.content?.['application/json']?.schema;
		if (bodySchema) {
			const resolved = this.resolveSchema(bodySchema, spec);
			if (resolved?.properties) {
				const required: string[] = resolved.required || [];
				for (const [fieldName, fieldSchema] of Object.entries(
					resolved.properties as Record<string, any>,
				)) {
					params.push({
						name: fieldName,
						in: 'body',
						required: required.includes(fieldName),
						description: fieldSchema.description,
						type: fieldSchema.type || 'string',
					});
				}
			}
		}

		return params;
	}

	private resolveSchema(schema: any, spec: OpenApiSpec): any {
		if (!schema) return null;
		if (schema.$ref) {
			const ref = schema.$ref.replace('#/components/schemas/', '');
			return spec.components?.schemas?.[ref] ?? null;
		}
		return schema;
	}
}
