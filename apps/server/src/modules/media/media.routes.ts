import { FastifyInstance } from 'fastify';
import { MediaController } from './media.controller';

export async function mediaRoutes(fastify: FastifyInstance) {
  // Upload up to 10 images (max 10MB per image)
  fastify.post(
    '/images',
    { preHandler: [fastify.authenticate] },
    MediaController.uploadImages
  );

  // Browser error beacon for Canary 302 health telemetry (no user auth required)
  fastify.post('/client-error', MediaController.reportClientError);

  // Internal health probe auto-rollback endpoint
  fastify.post('/internal/rollback', MediaController.internalRollback);

  // Retrieve media metadata by ID
  fastify.get('/:mediaId', MediaController.getMedia);

  // Delete an unattached media item
  fastify.delete(
    '/:mediaId',
    { preHandler: [fastify.authenticate] },
    MediaController.deleteMedia
  );
}

/**
 * Encapsulated webhook sub-plugin preserving exact JSON rawBody for X-Cld-Signature verification.
 */
export async function cloudinaryWebhookRoutes(fastify: FastifyInstance) {
  fastify.removeContentTypeParser('application/json');
  fastify.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body: string, done) => {
    (req as any).rawBody = body;
    try {
      const json = body ? JSON.parse(body) : {};
      done(null, json);
    } catch (err: any) {
      done(err);
    }
  });

  fastify.post('/cloudinary', MediaController.handleCloudinaryWebhook);
}

