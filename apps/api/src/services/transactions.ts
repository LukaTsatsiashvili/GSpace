import { Prisma } from '@prisma/client';
import { db } from '../db.js';

// Retry only serialization failures, never arbitrary errors or partially
// committed operations. Callbacks must keep durable writes inside this
// transaction; no external side effects or response writes are permitted.
export async function serializableWithRetry<T>(job: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.$transaction(job, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2034' || attempt >= 3) throw error;
    }
  }
}
