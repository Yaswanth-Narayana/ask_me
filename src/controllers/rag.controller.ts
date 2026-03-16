import {
	Controller,
	Post,
	Get,
	Delete,
	Body,
	Req,
	Res,
	HttpStatus,
	Param,
	Header,
} from '@nestjs/common';
import {
	ApiTags,
	ApiOperation,
	ApiResponse,
	ApiHeader,
	ApiBody,
	ApiParam,
} from '@nestjs/swagger';
import { Request, Response } from 'express';
import { RagService } from '../services/rag.service';
import { MongoService } from '../services/mongo.service';
import { EmbeddingService } from '../services/embedding.service';
import { OpenApiDiscoveryService } from '../services/openapi-discovery.service';
import { SessionService } from '../services/session.service';
import { detectAuth } from '../guards/api-key.guard';
import { AskRequest, ApiEndpointDoc } from '../types';
import { Logger } from '../utils/logger';
import { randomUUID } from 'crypto';

@ApiTags('Ask Me')
@Controller('api')
export class RagController {
	private readonly logger = new Logger('RagController');

	constructor(
		private readonly ragService: RagService,
		private readonly mongoService: MongoService,
		private readonly embeddingService: EmbeddingService,
		private readonly openApiDiscovery: OpenApiDiscoveryService,
		private readonly sessionService: SessionService,
	) { }

	// ─── Health ──────────────────────────────────────────────────────────────────

	@Get('health')
	@ApiOperation({ summary: 'Health check' })
	@ApiResponse({ status: 200, description: 'Service is healthy' })
	health(@Res() res: Response) {
		return res.json({
			status: 'ok',
			timestamp: new Date().toISOString(),
			redis: this.sessionService.isRedisConnected() ? 'connected' : 'fallback (in-memory)',
		});
	}

	// ─── Collections ─────────────────────────────────────────────────────────────

	@Get('collections')
	@ApiOperation({ summary: 'List MongoDB collections' })
	async getCollections(@Res() res: Response) {
		try {
			const collections = await this.mongoService.listCollections();
			return res.json({ collections });
		} catch (err) {
			return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ error: err.message });
		}
	}

	// ─── Ask (standard) ──────────────────────────────────────────────────────────

	@Post('ask')
	@ApiOperation({
		summary: 'Ask a question',
		description:
			'Without `x-api-key`: documentation RAG mode. With `x-api-key`: API agent mode that can trigger backend APIs.',
	})
	@ApiHeader({ name: 'x-api-key', description: 'API key for authenticated (agent) mode', required: false })
	@ApiHeader({ name: 'x-session-id', description: 'Session ID for multi-turn API agent conversations', required: false })
	@ApiBody({
		schema: {
			type: 'object',
			required: ['question'],
			properties: {
				question: { type: 'string', example: 'Show my projects' },
				sessionId: { type: 'string', example: 'abc-123' },
				parameters: { type: 'object', example: { tenantId: '456' } },
			},
		},
	})
	@ApiResponse({ status: 200, description: 'AI-generated answer' })
	async ask(@Body() body: AskRequest, @Req() req: Request, @Res() res: Response) {
		try {
			if (!body.question?.trim()) {
				return res.status(HttpStatus.BAD_REQUEST).json({ error: 'question is required' });
			}

			const isAuthenticated = detectAuth(req);

			if (!isAuthenticated) {
				const result = await this.ragService.handleUnauthenticated(body);
				return res.json(result);
			}

			const sessionId = (req.headers['x-session-id'] as string) || body.sessionId || randomUUID();
			const result = await this.ragService.handleAuthenticated(body, sessionId);
			return res.setHeader('x-session-id', sessionId).json(result);
		} catch (err) {
			this.logger.error('Error in /ask', err);
			return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ error: err.message });
		}
	}

	// ─── Ask (streaming) ─────────────────────────────────────────────────────────

	@Post('ask/stream')
	@ApiOperation({
		summary: 'Ask a question with streaming (SSE)',
		description:
			'Returns a Server-Sent Events stream. Each `chunk` event contains a `text` delta. A final `done` event signals completion.',
	})
	@ApiHeader({ name: 'x-api-key', description: 'API key for authenticated mode', required: false })
	@ApiHeader({ name: 'x-session-id', description: 'Session ID for multi-turn conversations', required: false })
	@ApiResponse({ status: 200, description: 'SSE stream of text chunks' })
	async askStream(@Body() body: AskRequest, @Req() req: Request, @Res() res: Response) {
		try {
			if (!body.question?.trim()) {
				return res.status(HttpStatus.BAD_REQUEST).json({ error: 'question is required' });
			}

			const isAuthenticated = detectAuth(req);

			if (!isAuthenticated) {
				await this.ragService.handleUnauthenticatedStream(body, res);
				return;
			}

			const sessionId = (req.headers['x-session-id'] as string) || body.sessionId || randomUUID();
			res.setHeader('x-session-id', sessionId);
			await this.ragService.handleAuthenticatedStream(body, sessionId, res);
		} catch (err) {
			this.logger.error('Error in /ask/stream', err);
			if (!res.headersSent) {
				res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ error: err.message });
			} else {
				res.write(`event: error\ndata: ${JSON.stringify({ error: err.message })}\n\n`);
				res.end();
			}
		}
	}

	// ─── Ingest: Documents ───────────────────────────────────────────────────────

	@Post('ingest/document')
	@ApiOperation({ summary: 'Ingest a text document into the documentation knowledge base' })
	@ApiHeader({ name: 'x-api-key', description: 'Required', required: true })
	@ApiBody({
		schema: {
			type: 'object',
			required: ['text', 'source'],
			properties: {
				text: { type: 'string', description: 'Full text of the document' },
				source: { type: 'string', description: 'Source label, e.g. manual-v1.pdf' },
			},
		},
	})
	async ingestDocument(@Body() body: { text: string; source: string }, @Req() req: Request, @Res() res: Response) {
		if (!detectAuth(req)) return res.status(HttpStatus.UNAUTHORIZED).json({ error: 'Unauthorized' });
		try {
			const { text, source } = body;
			if (!text || !source) return res.status(HttpStatus.BAD_REQUEST).json({ error: 'text and source are required' });
			const chunks = await this.embeddingService.chunkAndEmbedDocument(text, source);
			await this.mongoService.insertDocumentChunks(chunks);
			return res.json({ message: `Ingested ${chunks.length} chunks from "${source}"`, chunks: chunks.length });
		} catch (err) {
			return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ error: err.message });
		}
	}

	// ─── Ingest: API Endpoints (manual) ──────────────────────────────────────────

	@Post('ingest/endpoints')
	@ApiOperation({ summary: 'Manually ingest API endpoint definitions' })
	@ApiHeader({ name: 'x-api-key', description: 'Required', required: true })
	async ingestEndpoints(
		@Body() body: { endpoints: Omit<ApiEndpointDoc, 'embedding' | 'embeddingText' | 'createdAt'>[] },
		@Req() req: Request,
		@Res() res: Response,
	) {
		if (!detectAuth(req)) return res.status(HttpStatus.UNAUTHORIZED).json({ error: 'Unauthorized' });
		try {
			if (!body.endpoints?.length) return res.status(HttpStatus.BAD_REQUEST).json({ error: 'endpoints array is required' });
			const embedded = await Promise.all(body.endpoints.map((ep) => this.embeddingService.embedApiEndpoint(ep)));
			await this.mongoService.insertApiEndpoints(embedded);
			return res.json({ message: `Ingested ${embedded.length} API endpoints`, endpoints: embedded.length });
		} catch (err) {
			return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ error: err.message });
		}
	}

	// ─── Ingest: OpenAPI Auto-discovery ──────────────────────────────────────────

	@Post('ingest/openapi')
	@ApiOperation({
		summary: 'Auto-discover and ingest endpoints from an OpenAPI/Swagger spec',
		description: 'Provide either a `specUrl` (remote JSON) or a raw `spec` object.',
	})
	@ApiHeader({ name: 'x-api-key', description: 'Required', required: true })
	@ApiBody({
		schema: {
			type: 'object',
			properties: {
				specUrl: { type: 'string', example: 'https://petstore3.swagger.io/api/v3/openapi.json' },
				spec: { type: 'object', description: 'Raw OpenAPI spec object' },
			},
		},
	})
	async ingestOpenApi(
		@Body() body: { specUrl?: string; spec?: any },
		@Req() req: Request,
		@Res() res: Response,
	) {
		if (!detectAuth(req)) return res.status(HttpStatus.UNAUTHORIZED).json({ error: 'Unauthorized' });
		try {
			if (!body.specUrl && !body.spec) {
				return res.status(HttpStatus.BAD_REQUEST).json({ error: 'specUrl or spec is required' });
			}
			const result = body.specUrl
				? await this.openApiDiscovery.discoverFromUrl(body.specUrl)
				: await this.openApiDiscovery.discoverFromSpec(body.spec);
			return res.json({ message: `Discovered ${result.ingested} endpoints`, ...result });
		} catch (err) {
			return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ error: err.message });
		}
	}

	// ─── Session Management ──────────────────────────────────────────────────────

	@Delete('session/:sessionId')
	@ApiOperation({ summary: 'Clear a conversation session' })
	@ApiHeader({ name: 'x-api-key', description: 'Required', required: true })
	@ApiParam({ name: 'sessionId', description: 'Session ID to clear' })
	async clearSession(@Param('sessionId') sessionId: string, @Req() req: Request, @Res() res: Response) {
		if (!detectAuth(req)) return res.status(HttpStatus.UNAUTHORIZED).json({ error: 'Unauthorized' });
		await this.ragService.clearSession(sessionId);
		return res.json({ message: `Session ${sessionId} cleared` });
	}

	@Post('debug/search')
	@ApiOperation({ summary: 'Debug: Search documents with raw cosine similarity' })
	@ApiBody({
		schema: {
			type: 'object',
			required: ['question'],
			properties: {
				question: { type: 'string', example: 'What is the refund policy?' },
			},
		},
	})
	async debugSearch(@Body() body: { question: string }, @Req() req: Request, @Res() res: Response) {
	const embedding = await this.embeddingService.embed(body.question);

	// Raw cosine search against all docs
	const docs = await this.mongoService
		.getDocCollection()
		.find({}, { projection: { content: 1, source: 1, embedding: 1 } })
		.toArray();

	const results = docs.map((doc) => ({
		content: doc.content,
		source: doc.source,
		score: this.cosineSimilarity(embedding, doc.embedding),
	})).sort((a, b) => b.score - a.score);

	return res.json(results);
	}

	private cosineSimilarity(a: number[], b: number[]): number {
	let dot = 0, normA = 0, normB = 0;
	for (let i = 0; i < a.length; i++) {
		dot += a[i] * b[i];
		normA += a[i] * a[i];
		normB += b[i] * b[i];
	}
	return dot / (Math.sqrt(normA) * Math.sqrt(normB));
	}
}
