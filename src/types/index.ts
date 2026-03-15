export interface AskRequest {
	question: string;
	sessionId?: string;
	parameters?: Record<string, string>;
}

export interface AskResponse {
	answer: string;
	mode: 'documentation' | 'api-agent';
	apiTriggered?: boolean;
	endpointUsed?: string;
	missingParameters?: string[];
	rawApiResponse?: any;
}

// SSE events emitted by /api/ask/stream
export interface SseChunkEvent {
	text: string;
}

export interface SseDoneEvent {
	mode: 'documentation' | 'api-agent';
	apiTriggered?: boolean;
	endpointUsed?: string;
	missingParameters?: string[];
	rawApiResponse?: any;
}

export interface DocumentChunk {
	_id?: string;
	content: string;
	source: string;
	chunkIndex: number;
	embedding: number[];
	createdAt: Date;
}

export interface ApiEndpointDoc {
	_id?: string;
	method: string;
	path: string;
	description: string;
	parameters: ApiParameter[];
	embeddingText: string;
	embedding: number[];
	createdAt: Date;
}

export interface ApiParameter {
	name: string;
	in: 'path' | 'query' | 'body';
	required: boolean;
	description?: string;
	type?: string;
}

export interface VectorSearchResult<T> {
	document: T;
	score: number;
}

export interface ConversationSession {
	sessionId: string;
	pendingEndpoint?: ApiEndpointDoc;
	collectedParameters: Record<string, string>;
	history: Array<{ role: 'user' | 'assistant'; content: string }>;
}
