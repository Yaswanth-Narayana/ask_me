import { Injectable } from '@nestjs/common';
import { config } from '../config/env';
import { Logger } from '../utils/logger';
import { DocumentChunk, ApiEndpointDoc } from '../types';

@Injectable()
export class EmbeddingService {
	private readonly logger = new Logger('EmbeddingService');
	private readonly apiKey = config.voyage.apiKey;
	private readonly model = config.voyage.model;
	private readonly baseUrl = 'https://api.voyageai.com/v1/embeddings';

	/**
	 * Generate an embedding vector for a single text using Voyage AI.
	 */
	async embed(text: string): Promise<number[]> {
		const response = await fetch(this.baseUrl, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				Authorization: `Bearer ${this.apiKey}`,
			},
			body: JSON.stringify({
				model: this.model,
				input: [text],
			}),
		});

		if (!response.ok) {
			const err = await response.text();
			this.logger.error('Voyage AI embedding failed', err);
			throw new Error(`Embedding API error: ${err}`);
		}

		const data = await response.json();
		return data.data[0].embedding as number[];
	}

	/**
	 * Batch embed multiple texts — more efficient than individual calls.
	 */
	async embedBatch(texts: string[]): Promise<number[][]> {
		if (!texts.length) return [];

		// Voyage AI supports up to 128 inputs per request
		const BATCH_SIZE = 128;
		const results: number[][] = [];

		for (let i = 0; i < texts.length; i += BATCH_SIZE) {
			const batch = texts.slice(i, i + BATCH_SIZE);

			const response = await fetch(this.baseUrl, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Authorization: `Bearer ${this.apiKey}`,
				},
				body: JSON.stringify({
					model: this.model,
					input: batch,
				}),
			});

			if (!response.ok) {
				const err = await response.text();
				throw new Error(`Embedding batch API error: ${err}`);
			}

			const data = await response.json();
			const embeddings = data.data
				.sort((a: any, b: any) => a.index - b.index)
				.map((d: any) => d.embedding as number[]);
			results.push(...embeddings);

			this.logger.info(
				`Embedded batch ${Math.floor(i / BATCH_SIZE) + 1}: ${batch.length} texts`,
			);
		}

		return results;
	}

	/**
	 * Chunk a long document into overlapping segments and return DocumentChunks
	 * ready to embed and store.
	 */
	async chunkAndEmbedDocument(
		text: string,
		source: string,
		chunkSize = 500,
		overlap = 50,
	): Promise<DocumentChunk[]> {
		const words = text.split(/\s+/);
		const chunks: string[] = [];

		for (let i = 0; i < words.length; i += chunkSize - overlap) {
			const chunk = words.slice(i, i + chunkSize).join(' ');
			if (chunk.trim()) chunks.push(chunk);
		}

		this.logger.info(`Chunked "${source}" into ${chunks.length} chunks`);
		const embeddings = await this.embedBatch(chunks);

		return chunks.map((content, index) => ({
			content,
			source,
			chunkIndex: index,
			embedding: embeddings[index],
			createdAt: new Date(),
		}));
	}

	/**
	 * Build the embedding text for an API endpoint and return it ready to store.
	 */
	buildApiEmbeddingText(endpoint: Omit<ApiEndpointDoc, 'embedding' | 'embeddingText' | 'createdAt'>): string {
		const params = endpoint.parameters
			.map(
				(p) =>
					`${p.name} (${p.in}, ${p.required ? 'required' : 'optional'}): ${p.description || p.type || ''}`,
			)
			.join(', ');

		return [
			`Endpoint: ${endpoint.method} ${endpoint.path}`,
			`Description: ${endpoint.description}`,
			`Parameters: ${params || 'none'}`,
		].join('\n');
	}

	async embedApiEndpoint(
		endpoint: Omit<ApiEndpointDoc, 'embedding' | 'embeddingText' | 'createdAt'>,
	): Promise<ApiEndpointDoc> {
		const embeddingText = this.buildApiEmbeddingText(endpoint);
		const embedding = await this.embed(embeddingText);
		return {
			...endpoint,
			embeddingText,
			embedding,
			createdAt: new Date(),
		};
	}
}
