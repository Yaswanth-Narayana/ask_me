import { Injectable, NestMiddleware } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { Logger } from '../utils/logger';

const logger = new Logger('HTTP');

@Injectable()
export class RequestLoggerMiddleware implements NestMiddleware {
    use(req: Request, res: Response, next: NextFunction) {
        const { method, originalUrl } = req;
        const start = Date.now();

        res.on('finish', () => {
            const duration = Date.now() - start;
            const status = res.statusCode;
            const timestamp = new Date().toISOString();

            const level = status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info';

            logger[level](
                `[${timestamp}] ${method} ${originalUrl} → ${status} (${duration}ms)`,
            );
        });

        next();
    }
}