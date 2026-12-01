import type { SetupFacts } from '@/domain/services/SetupGuide';

/** Reads what a store has set up, for the owner's setup guide. */
export interface SetupFactsRepository {
  read(tenantId: string, options: { workshop: boolean }): Promise<SetupFacts>;
}
