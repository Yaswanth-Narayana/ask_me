import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Request } from 'express';
import { config } from '../config/env';
import { Logger } from '../utils/logger';

@Injectable()
export class ApiKeyGuard implements CanActivate {
  private readonly logger = new Logger('ApiKeyGuard');

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const apiKey = this.extractApiKey(request);

    if (!apiKey) {
      throw new UnauthorizedException('API key is missing. Provide x-api-key header.');
    }

    if (!config.auth.validApiKeys.includes(apiKey)) {
      this.logger.warn('Invalid API key attempt');
      throw new UnauthorizedException('Invalid API key.');
    }

    // Attach auth state to request for downstream use
    (request as any).isAuthenticated = true;
    return true;
  }

  private extractApiKey(request: Request): string | null {
    return (request.headers['x-api-key'] as string) || null;
  }
}

/**
 * Helper to detect if the incoming request has a valid API key
 * without throwing — used in the RAG controller to toggle modes.
 */
export function detectAuth(request: Request): boolean {
  const apiKey = request.headers['x-api-key'] as string;
  if (!apiKey) return false;
  return config.auth.validApiKeys.includes(apiKey);
}
