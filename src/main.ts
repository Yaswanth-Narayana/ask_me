import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { Logger } from './utils/logger';
import { config } from './config/env';
import { RequestLoggerMiddleware } from './middlewares/logger.middleware';
const logger = new Logger('Bootstrap');

async function bootstrap() {

	const app = await NestFactory.create(AppModule, {
		logger: ['error', 'warn', 'log'],
	});

	app.enableCors({
		origin: '*',
		methods: ['GET', 'POST', 'DELETE'],
		allowedHeaders: ['Content-Type', 'x-api-key', 'x-session-id'],
		exposedHeaders: ['x-session-id'],
	});

	const requestMiddleware = new RequestLoggerMiddleware();
	app.use(requestMiddleware.use)

	// ─── Swagger ────────────────────────────────────────────────────────────────
	if (config.swagger.enabled) {
		const swaggerConfig = new DocumentBuilder()
			.setTitle('Ask Me API')
			.setDescription(
				'RAG-based AI assistant API.\n\n' +
				'**Two modes:**\n' +
				'- **Documentation RAG** (no `x-api-key`): Answers questions from ingested docs\n' +
				'- **API Agent** (valid `x-api-key`): Semantically matches user questions to backend API endpoints, collects parameters interactively, and triggers the API\n\n' +
				'**Streaming:** Use `POST /api/ask/stream` for real-time SSE responses.',
			)
			.setVersion('1.0')
			.addApiKey({ type: 'apiKey', name: 'x-api-key', in: 'header' }, 'x-api-key')
			.build();

		const document = SwaggerModule.createDocument(app, swaggerConfig);
		SwaggerModule.setup(config.swagger.path, app, document, {
			swaggerOptions: {
				persistAuthorization: true,
				tagsSorter: 'alpha',
			},
		});

		logger.info(`Swagger docs: http://localhost:${config.port}/${config.swagger.path}`);
	}

	await app.listen(config.port);
	logger.info(`Ask Me API running on http://localhost:${config.port}`);
	logger.info(`Health check: http://localhost:${config.port}/api/health`);
}

bootstrap().catch((err) => {
	logger.error('Failed to start server', err);
	process.exit(1);
});
