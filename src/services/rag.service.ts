import { Injectable } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import { Response } from 'express';
import { config } from '../config/env';
import { Logger } from '../utils/logger';
import { MongoService } from './mongo.service';
import { EmbeddingService } from './embedding.service';
import { SessionService } from './session.service';
import {
	AskRequest,
	AskResponse,
	ApiEndpointDoc,
	ConversationSession,
} from '../types';

@Injectable()
export class RagService {
	private readonly logger = new Logger('RagService');
	private readonly anthropic: Anthropic;

	constructor(
		private readonly mongoService: MongoService,
		private readonly embeddingService: EmbeddingService,
		private readonly sessionService: SessionService,
	) {
		this.anthropic = new Anthropic({ apiKey: config.anthropic.apiKey });
	}

	// ─── Public Entry Points ─────────────────────────────────────────────────────

	async handleUnauthenticated(req: AskRequest): Promise<AskResponse> {
		this.logger.info('Handling unauthenticated (docs) query');
		const queryEmbedding = await this.embeddingService.embed(req.question);
		const results = await this.mongoService.vectorSearchDocs(queryEmbedding, 5);

		if (!results.length) {
			return {
				answer: "I couldn't find relevant documentation to answer your question. Please try rephrasing.",
				mode: 'documentation',
			};
		}

		const context = results
			.map((r) => `[Source: ${r.document.source}, chunk ${r.document.chunkIndex}]\n${r.document.content}`)
			.join('\n\n---\n\n');

		const answer = await this.generateDocAnswer(req.question, context);
		return { answer, mode: 'documentation' };
	}

	async handleAuthenticated(req: AskRequest, sessionId: string): Promise<AskResponse> {
		this.logger.info(`Handling authenticated (API agent) query, session: ${sessionId}`);

		const session = await this.getOrCreateSession(sessionId);

		if (session.pendingEndpoint) {
			return this.continueParameterCollection(req, session);
		}

		const queryEmbedding = await this.embeddingService.embed(req.question);
		const results = await this.mongoService.vectorSearchApis(queryEmbedding, 1);

		if (!results.length || results[0].score < 0.5) {
			const answer = await this.generateFallbackAnswer(req.question);
			return { answer, mode: 'api-agent' };
		}

		const endpoint = results[0].document;
		this.logger.info(`Matched endpoint: ${endpoint.method} ${endpoint.path} (score: ${results[0].score.toFixed(3)})`);

		const collectedParams = this.extractParametersFromQuestion(req.question, endpoint, req.parameters || {});
		Object.assign(session.collectedParameters, collectedParams);

		const missingParams = this.findMissingParameters(endpoint, session.collectedParameters);

		if (missingParams.length) {
			session.pendingEndpoint = endpoint;
			session.history.push({ role: 'user', content: req.question });
			await this.sessionService.set(session);

			const ask = this.buildParameterQuestion(missingParams, endpoint);
			session.history.push({ role: 'assistant', content: ask });
			await this.sessionService.set(session);

			return {
				answer: ask,
				mode: 'api-agent',
				missingParameters: missingParams,
				endpointUsed: `${endpoint.method} ${endpoint.path}`,
			};
		}

		return this.triggerApi(endpoint, session, sessionId);
	}

	// ─── Streaming ───────────────────────────────────────────────────────────────

	async handleUnauthenticatedStream(req: AskRequest, res: Response): Promise<void> {
		const queryEmbedding = await this.embeddingService.embed(req.question);
		const results = await this.mongoService.vectorSearchDocs(queryEmbedding, 5);

		this.initSseStream(res);

		if (!results.length) {
			this.sendSseEvent(res, 'chunk', { text: "I couldn't find relevant documentation. Please try rephrasing." });
			this.sendSseEvent(res, 'done', { mode: 'documentation' });
			res.end();
			return;
		}

		const context = results
			.map((r) => `[Source: ${r.document.source}]\n${r.document.content}`)
			.join('\n\n---\n\n');

		await this.streamDocAnswer(req.question, context, res);
	}

	async handleAuthenticatedStream(req: AskRequest, sessionId: string, res: Response): Promise<void> {
		const session = await this.getOrCreateSession(sessionId);
		this.initSseStream(res);

		// If there's a pending endpoint, handle parameter collection (non-streaming)
		if (session.pendingEndpoint) {
			const result = await this.continueParameterCollection(req, session);
			this.sendSseEvent(res, 'chunk', { text: result.answer });
			this.sendSseEvent(res, 'done', {
				mode: result.mode,
				apiTriggered: result.apiTriggered,
				endpointUsed: result.endpointUsed,
				missingParameters: result.missingParameters,
				rawApiResponse: result.rawApiResponse,
			});
			res.end();
			return;
		}

		const queryEmbedding = await this.embeddingService.embed(req.question);
		const results = await this.mongoService.vectorSearchApis(queryEmbedding, 1);

		if (!results.length || results[0].score < 0.5) {
			await this.streamFallbackAnswer(req.question, res);
			return;
		}

		const endpoint = results[0].document;
		const collectedParams = this.extractParametersFromQuestion(req.question, endpoint, req.parameters || {});
		Object.assign(session.collectedParameters, collectedParams);

		const missingParams = this.findMissingParameters(endpoint, session.collectedParameters);

		if (missingParams.length) {
			session.pendingEndpoint = endpoint;
			session.history.push({ role: 'user', content: req.question });
			await this.sessionService.set(session);

			const ask = this.buildParameterQuestion(missingParams, endpoint);
			this.sendSseEvent(res, 'chunk', { text: ask });
			this.sendSseEvent(res, 'done', {
				mode: 'api-agent',
				missingParameters: missingParams,
				endpointUsed: `${endpoint.method} ${endpoint.path}`,
			});
			res.end();
			return;
		}

		// Trigger API then stream the summary
		const apiResult = await this.triggerApi(endpoint, session, sessionId);
		if (!apiResult.apiTriggered) {
			this.sendSseEvent(res, 'chunk', { text: apiResult.answer });
			this.sendSseEvent(res, 'done', { mode: 'api-agent', apiTriggered: false });
			res.end();
			return;
		}

		await this.streamApiSummary(req.question, endpoint, apiResult.rawApiResponse, res);
	}

	// ─── SSE Helpers ─────────────────────────────────────────────────────────────

	private initSseStream(res: Response) {
		res.setHeader('Content-Type', 'text/event-stream');
		res.setHeader('Cache-Control', 'no-cache');
		res.setHeader('Connection', 'keep-alive');
		res.setHeader('X-Accel-Buffering', 'no');
		res.flushHeaders();
	}

	private sendSseEvent(res: Response, event: string, data: any) {
		res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
	}

	private async streamDocAnswer(question: string, context: string, res: Response) {
		const stream = this.anthropic.messages.stream({
			model: config.anthropic.model,
			max_tokens: 1024,
			system: `You are a helpful documentation assistant. Answer the user's question using ONLY the provided documentation context. If the context doesn't contain enough information, say so clearly.`,
			messages: [{ role: 'user', content: `Context:\n${context}\n\nQuestion: ${question}` }],
		});

		for await (const event of stream) {
			if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
				this.sendSseEvent(res, 'chunk', { text: event.delta.text });
			}
		}

		this.sendSseEvent(res, 'done', { mode: 'documentation' });
		res.end();
	}

	private async streamFallbackAnswer(question: string, res: Response) {
		const stream = this.anthropic.messages.stream({
			model: config.anthropic.model,
			max_tokens: 512,
			system: `You are a helpful API assistant. You couldn't find a matching API endpoint. Explain this and suggest what kinds of questions you can help with.`,
			messages: [{ role: 'user', content: question }],
		});

		for await (const event of stream) {
			if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
				this.sendSseEvent(res, 'chunk', { text: event.delta.text });
			}
		}

		this.sendSseEvent(res, 'done', { mode: 'api-agent' });
		res.end();
	}

	private async streamApiSummary(
		originalQuestion: string,
		endpoint: ApiEndpointDoc,
		apiResponse: any,
		res: Response,
	) {
		const stream = this.anthropic.messages.stream({
			model: config.anthropic.model,
			max_tokens: 1024,
			system: `You are a helpful assistant. Summarize the API response in a clear, human-readable way that directly answers the user's original question.`,
			messages: [{
				role: 'user',
				content: `Original question: ${originalQuestion}\nEndpoint: ${endpoint.method} ${endpoint.path}\nAPI Response:\n${JSON.stringify(apiResponse, null, 2)}`,
			}],
		});

		for await (const event of stream) {
			if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
				this.sendSseEvent(res, 'chunk', { text: event.delta.text });
			}
		}

		this.sendSseEvent(res, 'done', {
			mode: 'api-agent',
			apiTriggered: true,
			endpointUsed: `${endpoint.method} ${endpoint.path}`,
			rawApiResponse: apiResponse,
		});
		res.end();
	}

	// ─── Parameter Collection ────────────────────────────────────────────────────

	private async continueParameterCollection(req: AskRequest, session: ConversationSession): Promise<AskResponse> {
		const endpoint = session.pendingEndpoint!;
		const extracted = await this.extractParametersWithClaude(req.question, endpoint, session.collectedParameters);
		Object.assign(session.collectedParameters, extracted);

		const missingParams = this.findMissingParameters(endpoint, session.collectedParameters);

		if (missingParams.length) {
			const ask = this.buildParameterQuestion(missingParams, endpoint);
			await this.sessionService.set(session);
			return {
				answer: ask,
				mode: 'api-agent',
				missingParameters: missingParams,
				endpointUsed: `${endpoint.method} ${endpoint.path}`,
			};
		}

		return this.triggerApi(endpoint, session, session.sessionId);
	}

	private async extractParametersWithClaude(
		userMessage: string,
		endpoint: ApiEndpointDoc,
		alreadyCollected: Record<string, string>,
	): Promise<Record<string, string>> {
		const neededParams = endpoint.parameters
			.filter((p) => p.required && !alreadyCollected[p.name])
			.map((p) => p.name);

		if (!neededParams.length) return {};

		const prompt = `Extract parameter values from the user message below.
Endpoint: ${endpoint.method} ${endpoint.path}
Parameters to extract: ${neededParams.join(', ')}
User message: "${userMessage}"
Respond ONLY with a valid JSON object mapping parameter names to their values. If not mentioned, omit the key. Example: {"tenantId": "123"}`;

		const response = await this.anthropic.messages.create({
			model: config.anthropic.model,
			max_tokens: 256,
			messages: [{ role: 'user', content: prompt }],
		});

		try {
			const text = (response.content[0] as any).text.trim();
			return JSON.parse(text);
		} catch {
			return {};
		}
	}

	private extractParametersFromQuestion(
		question: string,
		endpoint: ApiEndpointDoc,
		provided: Record<string, string>,
	): Record<string, string> {
		const result: Record<string, string> = { ...provided };
		for (const param of endpoint.parameters) {
			if (result[param.name]) continue;
			const patterns = [
				new RegExp(`${param.name}[:\\s]+([\\w-]+)`, 'i'),
				new RegExp(`${param.name.replace(/Id$/, '')}[:\\s#]+([\\w-]+)`, 'i'),
			];
			for (const pattern of patterns) {
				const match = question.match(pattern);
				if (match) { result[param.name] = match[1]; break; }
			}
		}
		return result;
	}

	private findMissingParameters(endpoint: ApiEndpointDoc, collected: Record<string, string>): string[] {
		return endpoint.parameters.filter((p) => p.required && !collected[p.name]).map((p) => p.name);
	}

	private buildParameterQuestion(missingParams: string[], endpoint: ApiEndpointDoc): string {
		const descriptions = missingParams.map((name) => {
			const param = endpoint.parameters.find((p) => p.name === name);
			return param?.description ? `**${name}** — ${param.description}` : `**${name}**`;
		});
		if (missingParams.length === 1) {
			return `To call \`${endpoint.method} ${endpoint.path}\`, I need one more detail:\n\n${descriptions[0]}\n\nPlease provide this value.`;
		}
		return `To call \`${endpoint.method} ${endpoint.path}\`, I need the following:\n\n${descriptions.map((d) => `- ${d}`).join('\n')}\n\nPlease provide these values.`;
	}

	// ─── API Triggering ──────────────────────────────────────────────────────────

	private async triggerApi(endpoint: ApiEndpointDoc, session: ConversationSession, sessionId: string): Promise<AskResponse> {
		const url = this.buildUrl(endpoint, session.collectedParameters);
		const body = this.buildBody(endpoint, session.collectedParameters);
		this.logger.info(`Triggering: ${endpoint.method} ${url}`);

		let rawApiResponse: any;
		let apiError: string | null = null;

		try {
			const fetchOptions: RequestInit = { method: endpoint.method, headers: { 'Content-Type': 'application/json' } };
			if (['POST', 'PUT', 'PATCH'].includes(endpoint.method) && Object.keys(body).length) {
				fetchOptions.body = JSON.stringify(body);
			}
			const response = await fetch(url, fetchOptions);
			rawApiResponse = await response.json();
		} catch (err) {
			this.logger.error('API call failed', err);
			apiError = err.message;
		}

		session.pendingEndpoint = undefined;
		session.collectedParameters = {};
		await this.sessionService.set(session);

		if (apiError) {
			return {
				answer: `I tried to call \`${endpoint.method} ${url}\` but got an error: ${apiError}`,
				mode: 'api-agent',
				apiTriggered: false,
				endpointUsed: `${endpoint.method} ${endpoint.path}`,
			};
		}

		const answer = await this.summarizeApiResponse(
			session.history.at(-1)?.content || '',
			endpoint,
			rawApiResponse,
		);

		return {
			answer,
			mode: 'api-agent',
			apiTriggered: true,
			endpointUsed: `${endpoint.method} ${endpoint.path}`,
			rawApiResponse,
		};
	}

	private buildUrl(endpoint: ApiEndpointDoc, params: Record<string, string>): string {
		let path = endpoint.path;
		for (const [key, value] of Object.entries(params)) {
			path = path.replace(`:${key}`, encodeURIComponent(value));
		}
		const queryParams = endpoint.parameters
			.filter((p) => p.in === 'query' && params[p.name])
			.map((p) => `${p.name}=${encodeURIComponent(params[p.name])}`)
			.join('&');
		const base = config.backend.baseUrl.replace(/\/$/, '');
		return queryParams ? `${base}${path}?${queryParams}` : `${base}${path}`;
	}

	private buildBody(endpoint: ApiEndpointDoc, params: Record<string, string>): Record<string, string> {
		const body: Record<string, string> = {};
		for (const p of endpoint.parameters.filter((p) => p.in === 'body')) {
			if (params[p.name]) body[p.name] = params[p.name];
		}
		return body;
	}

	// ─── AI Response Generation ──────────────────────────────────────────────────

	private async generateDocAnswer(question: string, context: string): Promise<string> {
		const response = await this.anthropic.messages.create({
			model: config.anthropic.model,
			max_tokens: 1024,
			system: `You are a helpful documentation assistant. Answer using ONLY the provided context. If insufficient, say so.`,
			messages: [{ role: 'user', content: `Context:\n${context}\n\nQuestion: ${question}` }],
		});
		return (response.content[0] as any).text;
	}

	private async generateFallbackAnswer(question: string): Promise<string> {
		const response = await this.anthropic.messages.create({
			model: config.anthropic.model,
			max_tokens: 512,
			system: `You are a helpful API assistant. No matching endpoint was found. Explain and suggest what you can help with.`,
			messages: [{ role: 'user', content: question }],
		});
		return (response.content[0] as any).text;
	}

	private async summarizeApiResponse(originalQuestion: string, endpoint: ApiEndpointDoc, apiResponse: any): Promise<string> {
		const response = await this.anthropic.messages.create({
			model: config.anthropic.model,
			max_tokens: 1024,
			system: `You are a helpful assistant. Summarize the API response clearly to answer the user's question.`,
			messages: [{
				role: 'user',
				content: `Original question: ${originalQuestion}\nEndpoint: ${endpoint.method} ${endpoint.path}\nAPI Response:\n${JSON.stringify(apiResponse, null, 2)}`,
			}],
		});
		return (response.content[0] as any).text;
	}

	// ─── Session Management ──────────────────────────────────────────────────────

	private async getOrCreateSession(sessionId: string): Promise<ConversationSession> {
		const existing = await this.sessionService.get(sessionId);
		if (existing) {
			await this.sessionService.extend(sessionId);
			return existing;
		}
		const session: ConversationSession = { sessionId, collectedParameters: {}, history: [] };
		await this.sessionService.set(session);
		return session;
	}

	async clearSession(sessionId: string): Promise<void> {
		await this.sessionService.delete(sessionId);
		this.logger.info(`Session cleared: ${sessionId}`);
	}
}
