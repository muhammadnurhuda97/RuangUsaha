import { Controller, Get, Optional, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { RedisService } from '../services/redis.service';

@Controller()
export class HealthController {
  constructor(@Optional() private readonly redisService?: RedisService) {}

  @Get('/health')
  health(@Res({ passthrough: true }) res: FastifyReply) {
    return res.send({
      status: 'ok',
      uptime: process.uptime(),
      redis: this.redisService ? this.redisService.getStatus() : 'disabled',
    });
  }
}
