import { kvGet, kvSet } from "../shared/phidb.ts";
import { isRoleApply } from "../shared/role-models.ts";
import { registerCapabilityAction } from "../shared/capability-actions.ts";
import { addAnthropicFastBeta, applyFastMode, clearFastModeFallbacks, consumeFastModeFallbackFeedback, fastModeFellBack, fastModeActiveFor, fastModeTarget, isFastModeEnabled, recordFastModeFallback, setFastModeEnabled } from "../shared/fast-mode.ts";

export const host = () => ({ kvGet, kvSet, isRoleApply, registerCapabilityAction, addAnthropicFastBeta, applyFastMode, clearFastModeFallbacks, consumeFastModeFallbackFeedback, fastModeFellBack, fastModeActiveFor, fastModeTarget, isFastModeEnabled, recordFastModeFallback, setFastModeEnabled });
