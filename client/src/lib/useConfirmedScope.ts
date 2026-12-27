import { useLocalization } from "@/contexts/LocalizationContext";

export interface ConfirmedScope {
  organizationId: number;
  branchId: number;
  jurisdictionId: number;
}

/**
 * Server-confirmed organization/branch/jurisdiction scope for standalone
 * pages. Returns null until the branch registry confirms a scope; callers
 * must not substitute a default tenant (the previous hardcoded
 * { organizationId: 1, branchId: 1, jurisdictionId: 0 } silently queried the
 * wrong organization for every other tenant).
 */
export function useConfirmedScope(): ConfirmedScope | null {
  const { organizationId, branchId, jurisdictionId } = useLocalization();
  if (!organizationId || !branchId || !jurisdictionId) return null;
  return { organizationId, branchId, jurisdictionId };
}

export const NO_SCOPE: ConfirmedScope = { organizationId: 0, branchId: 0, jurisdictionId: 0 };
