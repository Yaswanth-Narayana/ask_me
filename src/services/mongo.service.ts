import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { MongoClient, Db, Collection } from 'mongodb';
import { config } from '../config/env';
import { Logger } from '../utils/logger';
import { DocumentChunk, ApiEndpointDoc, VectorSearchResult } from '../types';

@Injectable()
export class MongoService implements OnModuleInit, OnModuleDestroy {
	private client: MongoClient;
	private db: Db;
	private readonly logger = new Logger('MongoService');

	// Collection names
	private readonly DOC_COLLECTION = 'document_chunks';
	private readonly API_COLLECTION = 'api_endpoints';

	async onModuleInit() {
		await this.connect();
	}

	async onModuleDestroy() {
		await this.disconnect();
	}

	async connect() {
		try {
			this.client = new MongoClient(config.mongodb.url);
			await this.client.connect();
			this.db = this.client.db(config.mongodb.dbName);
			this.logger.info(`Connected to MongoDB Atlas: ${config.mongodb.dbName}`);
			await this.ensureIndexes();
		} catch (err) {
			this.logger.error('Failed to connect to MongoDB', err);
			throw err;
		}
	}

	async disconnect() {
		if (this.client) {
			await this.client.close();
			this.logger.info('MongoDB connection closed');
		}
	}

	/**
	 * Ensure Atlas Vector Search indexes exist.
	 * NOTE: Vector search indexes must be created manually in Atlas UI
	 * or via Atlas Admin API. This method creates standard indexes only.
	 */
	private async ensureIndexes() {
		const docCol = this.db.collection(this.DOC_COLLECTION);
		const apiCol = this.db.collection(this.API_COLLECTION);

		await docCol.createIndex({ source: 1 });
		await docCol.createIndex({ chunkIndex: 1 });
		await apiCol.createIndex({ method: 1, path: 1 });

		this.logger.info('Standard indexes ensured');
	}

	// ─── Document Chunks ─────────────────────────────────────────────────────────

	getDocCollection(): Collection<DocumentChunk> {
		return this.db.collection<DocumentChunk>(this.DOC_COLLECTION);
	}

	async insertDocumentChunks(chunks: DocumentChunk[]): Promise<void> {
		if (!chunks.length) return;
		const col = this.getDocCollection();
		await col.insertMany(chunks);
		this.logger.info(`Inserted ${chunks.length} document chunks`);
	}

	async clearDocumentChunks(source?: string): Promise<void> {
		const col = this.getDocCollection();
		const filter = source ? { source } : {};
		const result = await col.deleteMany(filter);
		this.logger.info(`Deleted ${result.deletedCount} document chunks`);
	}

	/**
	 * Vector search over document chunks using MongoDB Atlas Vector Search.
	 * Requires an Atlas Search index named "doc_vector_index" on the
	 * "document_chunks" collection with field "embedding" (dimensions: 1024).
	 */
	async vectorSearchDocs(
		queryEmbedding: number[],
		limit = 5,
	): Promise<VectorSearchResult<DocumentChunk>[]> {
		const col = this.getDocCollection();

		const pipeline = [
			{
				$vectorSearch: {
					index: 'doc_vector_index',
					path: 'embedding',
					queryVector: queryEmbedding,
					numCandidates: limit * 10,
					limit,
				},
			},
			{
				$project: {
					_id: 1,
					content: 1,
					source: 1,
					chunkIndex: 1,
					score: { $meta: 'vectorSearchScore' },
				},
			},
		];

		const results = await col.aggregate(pipeline).toArray();
		return results.map((r) => ({
			document: r as DocumentChunk,
			score: r.score,
		}));
	}

	// ─── API Endpoint Docs ───────────────────────────────────────────────────────

	getApiCollection(): Collection<ApiEndpointDoc> {
		return this.db.collection<ApiEndpointDoc>(this.API_COLLECTION);
	}

	async upsertApiEndpoint(endpoint: ApiEndpointDoc): Promise<void> {
		const col = this.getApiCollection();
		await col.replaceOne(
			{ method: endpoint.method, path: endpoint.path },
			endpoint,
			{ upsert: true },
		);
		this.logger.info(`Upserted endpoint: ${endpoint.method} ${endpoint.path}`);
	}

	async insertApiEndpoints(endpoints: ApiEndpointDoc[]): Promise<void> {
		if (!endpoints.length) return;
		const col = this.getApiCollection();
		// Upsert each to avoid duplicates
		for (const ep of endpoints) {
			await this.upsertApiEndpoint(ep);
		}
		this.logger.info(`Upserted ${endpoints.length} API endpoints`);
	}

	/**
	 * Vector search over API endpoint embeddings using MongoDB Atlas Vector Search.
	 * Requires an Atlas Search index named "api_vector_index" on the
	 * "api_endpoints" collection with field "embedding" (dimensions: 1024).
	 */
	async vectorSearchApis(
		queryEmbedding: number[],
		limit = 3,
	): Promise<VectorSearchResult<ApiEndpointDoc>[]> {
		const col = this.getApiCollection();

		const pipeline = [
			{
				$vectorSearch: {
					index: 'api_vector_index',
					path: 'embedding',
					queryVector: queryEmbedding,
					numCandidates: limit * 10,
					limit,
				},
			},
			{
				$project: {
					_id: 1,
					method: 1,
					path: 1,
					description: 1,
					parameters: 1,
					embeddingText: 1,
					score: { $meta: 'vectorSearchScore' },
				},
			},
		];

		const results = await col.aggregate(pipeline).toArray();
		return results.map((r) => ({
			document: r as ApiEndpointDoc,
			score: r.score,
		}));
	}

	async listCollections(): Promise<string[]> {
		const collections = await this.db.listCollections().toArray();
		return collections.map((c) => c.name);
	}

	getDb(): Db {
		return this.db;
	}
}
