import type { RoleWithPermissions, User } from '../../types';
import type {
  TourAudienceMode,
  TourChapterDto,
  TourChapterSnapshotDto,
  TourGlobalPolicy,
  TourStepDto,
} from '../../api/tour';

export interface TourStep {
  id: string;
  /** Real app route; supports dynamic tokens ':rdGroup', ':workGroup', ':sampleInfoEntry' */
  route: string;
  /** CSS selector to spotlight. Missing selector falls back gracefully to centered card. */
  selector?: string;
  title: string;
  body: string;
  required?: boolean;
  interactive?: boolean;
  how?: string;
  example?: string;
  pitfall?: string;
  /** Optional permission filter (any match suffices if array) */
  requirePerm?: string | string[];
  /** Optional permission filter requiring ALL listed keys */
  requireAllPerms?: string[];
  /** Omit step when user has ANY of the listed permission keys */
  excludePerm?: string | string[];
  /** Omit step for any public account (RD public or analysis public) */
  excludePublic?: boolean;
  requireRdPublic?: boolean;
  requireAnalysisPublic?: boolean;
  hint?: string;
}

export interface TourChapter {
  id: string;
  title: string;
  tag: string;
  desc: string;
  requirePerm?: string | string[];
  includeInAutoFlow?: boolean;
  sortOrder?: number;
  steps: TourStep[];
}

export interface MergedTourChapter extends TourChapter {
  isBuiltin: boolean;
  customized: boolean;
  isEnabled: boolean;
  includeInAutoFlow: boolean;
  /** Explicit override from tour-policy (undefined means inherit default flow rules) */
  policyAutoFlow?: boolean;
  /** Role-level visibility rule from tour-policy */
  audienceMode: TourAudienceMode;
  allowedRoleIds: number[];
  sortOrder: number;
  revisionNo: number;
  revisionCount: number;
  updatedBy: string;
  updatedAt: string;
  /** Original factory built-in definition for reset/baseline backup */
  factoryChapter?: TourChapter;
}

export interface TourState {
  version: number;
  dismissed: boolean;
  completed_chapters: string[];
}

export const isPublicAccountUser = (user: User | null): boolean =>
  Boolean(user?.is_public_account || user?.is_rd_public_account || user?.is_analysis_public_account);

export const isTourAdminUser = (user: User | null): boolean =>
  Boolean(user?.is_admin || user?.is_system_admin);

export const userHasTourPerm = (
  user: User | null,
  hasPermission: (key: string) => boolean,
  perm?: string | string[],
): boolean => {
  if (!perm) return true;
  if (!user) return false;
  const list = Array.isArray(perm) ? perm : [perm];
  if (list.length === 0) return true;
  if (user.is_admin) return true;
  return list.some(key => {
    if (key === 'admin:only') {
      return Boolean(user.is_admin);
    }
    if (key === 'admin:personal-system') {
      return Boolean((user.is_admin || user.is_system_admin) && !isPublicAccountUser(user));
    }
    if (key === 'manage:*') {
      return Boolean(user.is_system_admin) || (user.permissions || []).some(p => p.startsWith('manage:'));
    }
    if (key === 'manage:users' && user.is_system_admin) {
      return true;
    }
    return hasPermission(key);
  });
};

export function normalizePermsList(perm?: string | string[] | null): string[] {
  if (!perm) return [];
  const raw = Array.isArray(perm) ? perm : [perm];
  return Array.from(new Set(raw.map(item => item.trim()).filter(Boolean)));
}

export function stepDtoToStep(dto: TourStepDto): TourStep {
  return {
    id: dto.id,
    route: dto.route,
    selector: dto.selector || undefined,
    title: dto.title,
    body: dto.body,
    required: Boolean(dto.required),
    interactive: Boolean(dto.interactive),
    how: dto.how || undefined,
    example: dto.example || undefined,
    pitfall: dto.pitfall || undefined,
    requirePerm: dto.require_perm && dto.require_perm.length > 0 ? dto.require_perm : undefined,
    requireRdPublic: Boolean(dto.require_rd_public),
    requireAnalysisPublic: Boolean(dto.require_analysis_public),
    hint: dto.hint || undefined,
  };
}

export function stepToStepDto(step: TourStep, index: number): TourStepDto {
  const perms = normalizePermsList(step.requirePerm);
  return {
    id: step.id?.trim() || `step_${index + 1}`,
    route: step.route.trim() || '/',
    selector: step.selector?.trim() || null,
    title: step.title.trim(),
    body: step.body.trim(),
    required: Boolean(step.required),
    interactive: Boolean(step.interactive),
    how: step.how?.trim() || null,
    example: step.example?.trim() || null,
    pitfall: step.pitfall?.trim() || null,
    require_perm: perms.length > 0 ? perms : null,
    require_rd_public: Boolean(step.requireRdPublic),
    require_analysis_public: Boolean(step.requireAnalysisPublic),
    hint: step.hint?.trim() || null,
  };
}

export function chapterToSnapshotDto(chapter: TourChapter, isBuiltin: boolean): TourChapterSnapshotDto {
  return {
    chapter_id: chapter.id,
    is_builtin: isBuiltin,
    title: chapter.title,
    tag: chapter.tag,
    description: chapter.desc,
    require_perms: normalizePermsList(chapter.requirePerm),
    steps: chapter.steps.map(stepToStepDto),
    include_in_auto_flow: Boolean(chapter.includeInAutoFlow),
    is_enabled: true,
    sort_order: chapter.sortOrder ?? 100,
  };
}

/**
 * Plan A merge:
 * - Built-in chapters stay in order; if an admin edited one in DB, the DB row overrides its content.
 * - Custom chapters recorded by admins are appended after built-in chapters (sorted by sortOrder).
 */
export function mergeTourChapters(
  builtins: TourChapter[],
  serverChapters: TourChapterDto[],
  revisionCounts: Record<string, number> = {},
  policy?: TourGlobalPolicy | null,
): MergedTourChapter[] {
  const byId = new Map(serverChapters.map(ch => [ch.chapter_id, ch]));
  const builtinIds = new Set(builtins.map(ch => ch.id));
  const applyPolicy = (ch: MergedTourChapter): MergedTourChapter => {
    const p = policy?.chapters?.[ch.id];
    if (!p) return ch;
    return {
      ...ch,
      isEnabled: typeof p.enabled === 'boolean' ? p.enabled : ch.isEnabled,
      includeInAutoFlow: typeof p.auto_flow === 'boolean' ? p.auto_flow : ch.includeInAutoFlow,
      policyAutoFlow: typeof p.auto_flow === 'boolean' ? p.auto_flow : ch.policyAutoFlow,
      audienceMode: p.audience_mode ?? ch.audienceMode,
      allowedRoleIds: p.audience_mode === 'roles' ? [...(p.role_ids || [])] : [],
    };
  };

  const mergedBuiltins: MergedTourChapter[] = builtins.map((builtin, idx) => {
    const override = byId.get(builtin.id);
    const revCount = revisionCounts[builtin.id] ?? override?.revision_count ?? 0;
    if (!override) {
      return applyPolicy({
        ...builtin,
        isBuiltin: true,
        customized: false,
        isEnabled: true,
        includeInAutoFlow: Boolean(builtin.includeInAutoFlow),
        audienceMode: 'default',
        allowedRoleIds: [],
        sortOrder: builtin.sortOrder ?? (idx + 1) * 10,
        revisionNo: 0,
        revisionCount: revCount,
        updatedBy: '',
        updatedAt: '',
        factoryChapter: builtin,
      });
    }
    return applyPolicy({
      id: builtin.id,
      title: override.title,
      tag: override.tag,
      desc: override.description,
      requirePerm: override.require_perms.length > 0 ? override.require_perms : undefined,
      steps: override.steps.map(stepDtoToStep),
      isBuiltin: true,
      customized: true,
      isEnabled: override.is_enabled,
      includeInAutoFlow: override.include_in_auto_flow,
      audienceMode: 'default',
      allowedRoleIds: [],
      sortOrder: override.sort_order,
      revisionNo: override.revision_no,
      revisionCount: Math.max(revCount, override.revision_count),
      updatedBy: override.updated_by,
      updatedAt: override.updated_at,
      factoryChapter: builtin,
    });
  });

  const customChapters: MergedTourChapter[] = serverChapters
    .filter(ch => !ch.is_builtin && !builtinIds.has(ch.chapter_id))
    .map(ch => applyPolicy({
      id: ch.chapter_id,
      title: ch.title,
      tag: ch.tag || '自定义录制',
      desc: ch.description,
      requirePerm: ch.require_perms.length > 0 ? ch.require_perms : undefined,
      steps: ch.steps.map(stepDtoToStep),
      isBuiltin: false,
      customized: true,
      isEnabled: ch.is_enabled,
      includeInAutoFlow: ch.include_in_auto_flow,
      audienceMode: 'default',
      allowedRoleIds: [],
      sortOrder: ch.sort_order,
      revisionNo: ch.revision_no,
      revisionCount: Math.max(revisionCounts[ch.chapter_id] ?? 0, ch.revision_count),
      updatedBy: ch.updated_by,
      updatedAt: ch.updated_at,
    }))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));

  return [...mergedBuiltins, ...customChapters];
}

const CIRCLED_NUMBERS = [
  '①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩',
  '⑪', '⑫', '⑬', '⑭', '⑮', '⑯', '⑰', '⑱', '⑲', '⑳',
];

export function stripLeadingCircledNumber(title: string): string {
  return title.replace(/^[①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳]\s*/, '').trim();
}

export function formatCircledStepTitle(title: string, index: number): string {
  const clean = stripLeadingCircledNumber(title);
  const prefix = CIRCLED_NUMBERS[index] || `${index + 1}.`;
  return `${prefix} ${clean}`;
}

export function filterVisibleTourChapters(
  chapters: MergedTourChapter[],
  user: User | null,
  hasPermission: (key: string) => boolean,
  options?: { includeDisabledForAdmin?: boolean; globalEnabled?: boolean },
): MergedTourChapter[] {
  const isRdPub = Boolean(user?.is_rd_public_account ?? user?.is_public_account);
  const isAnalysisPub = Boolean(user?.is_analysis_public_account);
  const isAnyPub = isPublicAccountUser(user);
  const canSeeDisabled = Boolean(options?.includeDisabledForAdmin && isTourAdminUser(user));
  const globalEnabled = options?.globalEnabled !== false;
  if (!globalEnabled && !canSeeDisabled) return [];

  const userRoleIds = new Set(user?.role_ids || []);

  return chapters
    .map(ch => {
      if (!ch.isEnabled && !canSeeDisabled) return null;

      if (ch.audienceMode === 'roles') {
        const roleHit = ch.allowedRoleIds.some(id => userRoleIds.has(id));
        if (!roleHit && !canSeeDisabled) return null;
      } else if (ch.audienceMode === 'default') {
        if (!userHasTourPerm(user, hasPermission, ch.requirePerm)) return null;
      }

      const filteredSteps = ch.steps.filter(step => {
        if (step.requireRdPublic && !isRdPub) return false;
        if (step.requireAnalysisPublic && !isAnalysisPub) return false;
        if (step.excludePublic && isAnyPub) return false;
        if (!userHasTourPerm(user, hasPermission, step.requirePerm)) return false;
        if (step.requireAllPerms && step.requireAllPerms.some(k => !userHasTourPerm(user, hasPermission, k))) return false;
        if (step.excludePerm && userHasTourPerm(user, hasPermission, step.excludePerm)) return false;
        return true;
      });
      if (!filteredSteps.length) return null;

      // Built-in manage chapters must have at least one accessible /manage/* sub-page
      if (ch.isBuiltin && !ch.customized && ch.id.startsWith('manage_')) {
        const subCount = filteredSteps.filter(s => s.route.startsWith('/manage/')).length;
        if (subCount === 0) return null;
        const steps = filteredSteps.map((s, idx) => ({ ...s, title: formatCircledStepTitle(s.title, idx) }));
        const baseTitle = ch.title.replace(/（\d+\s*项）$/, '');
        return { ...ch, title: `${baseTitle}（${subCount} 项）`, steps };
      }

      if (ch.isBuiltin && !ch.customized) {
        const steps = filteredSteps.map((s, idx) => ({ ...s, title: formatCircledStepTitle(s.title, idx) }));
        if (ch.id === 'personnel_materials') {
          const hasPc = steps.some(s => s.id.startsWith('pc-'));
          const hasMat = steps.some(s => s.id === 'materials-sso-card');
          if (hasPc && !hasMat) {
            return {
              ...ch,
              title: '人员变动通知',
              desc: '从首页顶部「帮助与反馈」进入人员变动通知，查看通知列表、发起或审批变动及维护汇总表',
              steps,
            };
          }
          if (!hasPc && hasMat) {
            return {
              ...ch,
              title: '物资管理入口',
              desc: '通过首页「物资管理」卡片免密单点登录跳转至物资管理系统',
              steps,
            };
          }
        }
        return { ...ch, steps };
      }

      return { ...ch, steps: filteredSteps };
    })
    .filter((ch): ch is MergedTourChapter => ch !== null);
}

export function computeDefaultFlowIds(
  visibleChapters: MergedTourChapter[],
  user: User | null,
): string[] {
  const enabled = visibleChapters.filter(c => c.isEnabled);
  const enabledById = new Map(enabled.map(c => [c.id, c]));
  const ids: string[] = [];
  const pushIfEnabled = (id: string) => {
    const ch = enabledById.get(id);
    if (!ch || ch.policyAutoFlow === false) return;
    if (!ids.includes(id)) ids.push(id);
  };

  const roles = new Set(user?.role_identity_keys || []);
  pushIfEnabled('common');

  if (user?.is_admin || user?.is_system_admin) {
    ['manage_master', 'manage_people', 'manage_governance', 'manage_system'].forEach(pushIfEnabled);
  } else if (roles.has('analyst') || roles.has('analysis_leader')) {
    ['analysis_entry_fill', 'rd_records_flow', 'si_entry_fill', 'aux_entry_fill', 'stats'].forEach(pushIfEnabled);
  } else if (roles.has('rd_sender') || roles.has('rd_leader')) {
    ['rd_entry_fill', 'rd_records_flow', 'si_entry_fill', 'stats'].forEach(pushIfEnabled);
  } else {
    ['rd_entry_fill', 'analysis_entry_fill', 'aux_entry_fill', 'si_entry_fill', 'rd_records_flow', 'stats'].forEach(pushIfEnabled);
  }

  // Append any custom or policy-enabled chapter explicitly flagged for auto-flow
  for (const ch of enabled) {
    if (ch.policyAutoFlow === false) continue;
    if ((ch.policyAutoFlow === true || ch.includeInAutoFlow) && !ids.includes(ch.id)) {
      ids.push(ch.id);
    }
  }
  return ids;
}

/**
 * Simulates the exact tour visibility & auto-flow for a given role in the Tour Management UI.
 */
export function simulateRoleVisibleChapters(
  mergedChapters: MergedTourChapter[],
  role: Pick<RoleWithPermissions, 'id' | 'name' | 'permissions' | 'role_purpose' | 'identity_key' | 'template_identity_key' | 'system_key' | 'is_public_account'>,
  globalEnabled = true,
): { visible: MergedTourChapter[]; autoFlowIds: Set<string>; isPublic: boolean } {
  const isAdmin = role.system_key === 'system_admin' || role.identity_key === 'system_admin';
  const purpose = role.role_purpose
    ?? (role.system_key === 'analysis_public_account' ? 'public_analysis'
      : (role.system_key === 'public_account' || role.system_key === 'rd_public_account' || role.is_public_account) ? 'public_rd'
      : 'personal');
  const isRdPub = purpose === 'public_rd';
  const isAnalysisPub = purpose === 'public_analysis';
  const identityKey = role.identity_key || role.template_identity_key || '';
  const syntheticUser = {
    id: -role.id,
    username: role.name,
    is_admin: isAdmin,
    is_system_admin: isAdmin,
    is_public_account: isRdPub || isAnalysisPub,
    is_rd_public_account: isRdPub,
    is_analysis_public_account: isAnalysisPub,
    permissions: role.permissions || [],
    role_ids: [role.id],
    role_names: [role.name],
    role_identity_keys: identityKey ? [identityKey] : [],
  } as unknown as User;
  const permSet = new Set(role.permissions || []);
  const hasPerm = (key: string) => isAdmin || permSet.has('*') || permSet.has(key);
  const visible = filterVisibleTourChapters(mergedChapters, syntheticUser, hasPerm, {
    includeDisabledForAdmin: false,
    globalEnabled: isAdmin ? true : globalEnabled,
  });
  const isPublic = isPublicAccountUser(syntheticUser);
  const autoFlowIds = isPublic ? new Set<string>() : new Set(computeDefaultFlowIds(visible, syntheticUser));
  return { visible, autoFlowIds, isPublic };
}

/** Escape CSS attribute value safely even in non-DOM test runtimes */
function escapeAttrValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * Generates a stable CSS selector for a picked element during recording.
 * Prefers explicit data-tour / data-testid / aria-label / name / stable id,
 * avoiding fragile auto-generated MUI classes or random `:r0:` React ids.
 */
export function buildStableSelector(el: Element | null): { selector: string; isStable: boolean; hintLabel: string } {
  if (!el) return { selector: '', isStable: false, hintLabel: '' };

  // Walk up slightly to snap onto nearest explicit data-tour or data-testid anchor (up to 3 levels)
  let probe: Element | null = el;
  for (let depth = 0; depth < 4 && probe; depth++) {
    const dt = probe.getAttribute('data-tour');
    if (dt) {
      return { selector: `[data-tour="${escapeAttrValue(dt)}"]`, isStable: true, hintLabel: guessElementLabel(probe) };
    }
    const tid = probe.getAttribute('data-testid');
    if (tid) {
      return { selector: `[data-testid="${escapeAttrValue(tid)}"]`, isStable: true, hintLabel: guessElementLabel(probe) };
    }
    probe = probe.parentElement;
  }

  const aria = el.getAttribute('aria-label')?.trim();
  if (aria && aria.length <= 60) {
    const tag = el.tagName.toLowerCase();
    return {
      selector: `${tag}[aria-label="${escapeAttrValue(aria)}"]`,
      isStable: true,
      hintLabel: aria,
    };
  }

  const name = el.getAttribute('name')?.trim();
  if (name && name.length <= 60) {
    const tag = el.tagName.toLowerCase();
    return {
      selector: `${tag}[name="${escapeAttrValue(name)}"]`,
      isStable: true,
      hintLabel: guessElementLabel(el),
    };
  }

  const id = el.getAttribute('id')?.trim();
  if (id && !/^:?r[0-9a-z]+:?$/i.test(id) && !/^mui-/i.test(id)) {
    return {
      selector: `#${id.replace(/[^a-zA-Z0-9_-]/g, '\\$&')}`,
      isStable: true,
      hintLabel: guessElementLabel(el),
    };
  }

  // Fallback: compact structural path anchored to nearest data-tour / data-manage-content / main
  const parts: string[] = [];
  let cur: Element | null = el;
  let hops = 0;
  while (cur && cur.tagName.toLowerCase() !== 'body' && hops < 6) {
    const dt = cur.getAttribute('data-tour');
    if (dt) {
      parts.unshift(`[data-tour="${escapeAttrValue(dt)}"]`);
      break;
    }
    if (cur.hasAttribute('data-manage-content')) {
      parts.unshift('[data-manage-content]');
      break;
    }
    const tag = cur.tagName.toLowerCase();
    if (tag === 'main' || tag === 'header' || tag === 'nav') {
      parts.unshift(tag);
      break;
    }
    const parent: Element | null = cur.parentElement;
    if (!parent) {
      parts.unshift(tag);
      break;
    }
    const sameTagSiblings = Array.from(parent.children).filter(child => child.tagName === cur!.tagName);
    if (sameTagSiblings.length > 1) {
      const idx = sameTagSiblings.indexOf(cur) + 1;
      parts.unshift(`${tag}:nth-of-type(${idx})`);
    } else {
      parts.unshift(tag);
    }
    cur = parent;
    hops++;
  }
  return {
    selector: parts.join(' > '),
    isStable: false,
    hintLabel: guessElementLabel(el),
  };
}

export function guessElementLabel(el: Element): string {
  const aria = el.getAttribute('aria-label')?.trim();
  if (aria) return aria.slice(0, 40);
  const title = el.getAttribute('title')?.trim();
  if (title) return title.slice(0, 40);
  const placeholder = el.getAttribute('placeholder')?.trim();
  if (placeholder) return placeholder.slice(0, 40);
  const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
  if (text) return text.slice(0, 32);
  return el.tagName.toLowerCase();
}
