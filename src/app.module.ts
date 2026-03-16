import { Module } from '@nestjs/common';
import { RagController } from './controllers/rag.controller';
import { RagService } from './services/rag.service';
import { MongoService } from './services/mongo.service';
import { EmbeddingService } from './services/embedding.service';
import { SessionService } from './services/session.service';
import { OpenApiDiscoveryService } from './services/openapi-discovery.service';

@Module({
    imports: [],
    controllers: [
        RagController
    ],
    providers: [
        RagService,
        MongoService,
        EmbeddingService,
        SessionService,
        OpenApiDiscoveryService,
    ],
})
export class AppModule { }
