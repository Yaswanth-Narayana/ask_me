import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';
import { config } from '../config/env';
import { Logger } from '../utils/logger';
import { ConversationSession } from '../types';

@Injectable()
export class SessionService implements OnModuleInit, OnModuleDestroy {
	private client: Redis;
	private readonly logger = new Logger('SessionService');
	private readonly TTL = config.redis.sessionTtlSeconds;
	private readonly PREFIX = 'ask-me:session:';

	async onModuleInit() {
		this.client = new Redis(config.redis.url, {
			lazyConnect: true,
			retryStrategy: (times) => Math.min(times * 100, 3000),
		});

		try {
			await this.client.connect();
			this.logger.info('Redis connected');
		} catch (err) {
			this.logger.warn('Redis unavailable — falling back to in-memory sessions');
			this.client = null;
		}
	}

	async onModuleDestroy() {
		if (this.client) {
			await this.client.quit();
			this.logger.info('Redis connection closed');
		}
	}

	private key(sessionId: string): string {
		return `${this.PREFIX}${sessionId}`;
	}

	async get(sessionId: string): Promise<ConversationSession | null> {
		if (!this.client) return this.memoryGet(sessionId);

		try {
			const data = await this.client.get(this.key(sessionId));
			return data ? JSON.parse(data) : null;
		} catch (err) {
			this.logger.error('Redis GET error', err);
			return null;
		}
	}

	async set(session: ConversationSession): Promise<void> {
		if (!this.client) return this.memorySet(session);

		try {
			await this.client.setex(
				this.key(session.sessionId),
				this.TTL,
				JSON.stringify(session),
			);
		} catch (err) {
			this.logger.error('Redis SET error', err);
		}
	}

	async delete(sessionId: string): Promise<void> {
		if (!this.client) return this.memoryDelete(sessionId);

		try {
			await this.client.del(this.key(sessionId));
		} catch (err) {
			this.logger.error('Redis DEL error', err);
		}
	}

	async extend(sessionId: string): Promise<void> {
		if (!this.client) return;
		try {
			await this.client.expire(this.key(sessionId), this.TTL);
		} catch (_) { }
	}

	// ─── In-memory fallback ───────────────────────────────────────────────────────

	private memoryStore = new Map<string, ConversationSession>();

	private memoryGet(sessionId: string): ConversationSession | null {
		return this.memoryStore.get(sessionId) ?? null;
	}

	private memorySet(session: ConversationSession): void {
		this.memoryStore.set(session.sessionId, session);
	}

	private memoryDelete(sessionId: string): void {
		this.memoryStore.delete(sessionId);
	}

	isRedisConnected(): boolean {
		return !!this.client && this.client.status === 'ready';
	}
}
