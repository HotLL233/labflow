import type { TourChapterDto, TourChapterSnapshotDto, TourStepDto } from '../../api/tour';
import {
  normalizePermsList,
  stepDtoToStep,
  stepToStepDto,
  type MergedTourChapter,
  type TourChapter,
  type TourStep,
} from './types';

export interface TourExportBundleV1 {
  format: 'labflow-tour';
  version: 1;
  exported_at: string;
  note?: string;
  chapters: TourChapterSnapshotDto[];
}

export interface ImportedTourChapter {
  chapterId?: string;
  isBuiltin: boolean;
  title: string;
  tag: string;
  desc: string;
  requirePerms: string[];
  includeInAutoFlow: boolean;
  isEnabled: boolean;
  sortOrder: number;
  steps: TourStep[];
}

const DANGEROUS_ACTION_RE =
  /提交|保存|新增|新建|创建|删除|移除|清空|撤回|退回|驳回|通过|审批|回退|恢复|导入|发布|确认完成|完成检测|取样|入账|批量删除|强制下线|强退|吊销|重置密码|修改密码/;

const SAFE_BUTTON_RE =
  /^(筛选|查询|搜索|重置筛选|重置|取消|关闭|返回|上一步|下一步|退出|查看统计|打开向导|开始播放|编辑|预览|试播|展开|收起|详情|导出|下载|复制|刷新)$/;

const SKIP_NOISE_TEXT_RE = /^(取消|关闭|确定退出|退出编辑)$/;

export function isDangerousSubmitElement(el: Element | null): { dangerous: boolean; label: string } {
  if (!el) return { dangerous: false, label: '' };
  const explicitSubmit = el.closest('[data-tour="rd-submit"], [data-tour="si-submit"]');
  if (explicitSubmit) {
    const lbl = getActionLabel(explicitSubmit) || '提交登记';
    return { dangerous: true, label: lbl };
  }

  const actionable = el.closest('button, [role="button"], input[type="submit"], a[href]');
  if (!actionable) return { dangerous: false, label: '' };

  const label = getActionLabel(actionable);
  if (label && SAFE_BUTTON_RE.test(label.trim())) {
    return { dangerous: false, label };
  }

  const tag = actionable.tagName.toLowerCase();
  const typeAttr = (actionable.getAttribute('type') || '').toLowerCase();
  if (typeAttr === 'submit' && (tag === 'button' || tag === 'input')) {
    return { dangerous: true, label: label || '提交' };
  }

  if (label && DANGEROUS_ACTION_RE.test(label)) {
    return { dangerous: true, label };
  }

  return { dangerous: false, label };
}

export function getActionLabel(el: Element): string {
  const aria = el.getAttribute('aria-label')?.trim();
  if (aria) return aria.slice(0, 32);
  const title = el.getAttribute('title')?.trim();
  if (title) return title.slice(0, 32);
  const placeholder = el.getAttribute('placeholder')?.trim();
  if (placeholder) return placeholder.slice(0, 32);
  const tag = el.tagName.toLowerCase();
  const type = (el.getAttribute('type') || '').toLowerCase();
  if (tag === 'input' && (type === 'checkbox' || type === 'radio')) {
    const labelText = (el.closest('label')?.textContent || '').replace(/\s+/g, ' ').trim();
    if (labelText) return labelText.slice(0, 32);
    return '';
  }
  const value = (el as HTMLInputElement).value;
  if (tag === 'input' && typeof value === 'string' && value.trim()) {
    if (type === 'submit' || type === 'button') return value.trim().slice(0, 32);
  }
  const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
  if (text) return text.slice(0, 32);
  return '';
}

export function isPasswordField(el: Element | null): boolean {
  if (!el) return false;
  if (el.tagName.toLowerCase() !== 'input') return false;
  return (el.getAttribute('type') || '').toLowerCase() === 'password';
}

export function shouldSkipNoiseClick(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === 'html' || tag === 'body') return true;
  if (el.classList.contains('MuiBackdrop-root')) return true;
  const label = getActionLabel(el);
  if (label && SKIP_NOISE_TEXT_RE.test(label.trim())) return true;
  return false;
}

export function formatRecordedStepCopy(
  kind: 'click' | 'input' | 'change',
  rawLabel: string,
  elementTag: string,
  blocked: boolean,
  inputType = '',
): { title: string; body: string } {
  const normalizedTag = elementTag.toLowerCase();
  const normalizedInputType = inputType.toLowerCase();
  const cleaned = rawLabel.replace(/\s+/g, ' ').trim().slice(0, 28);
  const isGenericTagName = !cleaned || ['input', 'textarea', 'select', 'div', 'span', 'button'].includes(cleaned.toLowerCase());

  if (normalizedTag === 'input' && normalizedInputType === 'checkbox') {
    if (isGenericTagName) {
      return {
        title: '勾选复选框',
        body: '勾选或取消勾选对应行（可补充勾选用途）。',
      };
    }
    return {
      title: `勾选「${cleaned}」`,
      body: `勾选或取消勾选「${cleaned}」（可补充勾选用途）。`,
    };
  }
  if (normalizedTag === 'input' && normalizedInputType === 'radio') {
    if (isGenericTagName) {
      return {
        title: '选择单选项',
        body: '选中对应单选项（可补充选择说明）。',
      };
    }
    return {
      title: `选择「${cleaned}」`,
      body: `选中「${cleaned}」（可补充选择说明）。`,
    };
  }

  const label = isGenericTagName ? (kind === 'input' ? '此输入框' : '此控件') : cleaned;
  if (kind === 'input' || (kind === 'change' && (normalizedTag === 'input' || normalizedTag === 'textarea'))) {
    return {
      title: isGenericTagName ? '填写此输入框' : `填写「${label}」`,
      body: isGenericTagName
        ? '在这里填写内容（可补充填写格式、示例或注意事项）。'
        : `在这里填写「${label}」（可补充填写格式、示例或注意事项）。`,
    };
  }
  if (kind === 'change' || normalizedTag === 'select') {
    return {
      title: `选择「${label}」`,
      body: `下拉或勾选「${label}」（可补充选择依据与联动说明）。`,
    };
  }
  if (blocked) {
    return {
      title: `点击「${label}」`,
      body: `核对信息无误后点击「${label}」完成操作（录制时已拦截真实提交）。`,
    };
  }
  return {
    title: `点击「${label}」`,
    body: `点击「${label}」继续操作。`,
  };
}

export function isDuplicateRecordedStep(
  prev: TourStep | undefined,
  route: string,
  selector: string | undefined,
  title: string,
): boolean {
  if (!prev) return false;
  if (prev.route !== route) return false;
  if (selector && prev.selector === selector && prev.title === title) return true;
  if (!selector && !prev.selector && prev.title === title) return true;
  return false;
}

export function buildExportBundle(chapters: TourChapterSnapshotDto[], note?: string): TourExportBundleV1 {
  return {
    format: 'labflow-tour',
    version: 1,
    exported_at: new Date().toISOString(),
    note: note || '可在文本或 AI 润色文案与提示后，回到「操作向导中心 → 导入向导」直接导入（覆盖原章会自动备份上一版）。',
    chapters,
  };
}

export function chapterToExportSnapshot(
  chapter: MergedTourChapter | (TourChapter & { isBuiltin?: boolean; isEnabled?: boolean; sortOrder?: number; includeInAutoFlow?: boolean }),
): TourChapterSnapshotDto {
  return {
    chapter_id: chapter.id || '',
    is_builtin: Boolean(chapter.isBuiltin),
    title: chapter.title.trim() || '未命名向导',
    tag: chapter.tag.trim() || (chapter.isBuiltin ? '基础操作' : '自定义录制'),
    description: (chapter.desc || '').trim(),
    require_perms: normalizePermsList(chapter.requirePerm),
    steps: chapter.steps.map(stepToStepDto),
    include_in_auto_flow: Boolean(chapter.includeInAutoFlow),
    is_enabled: chapter.isEnabled ?? true,
    sort_order: chapter.sortOrder ?? 100,
  };
}

export function sanitizeFilenamePart(value: string): string {
  const cleaned = value.replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, '_').trim().slice(0, 48);
  return cleaned || 'tour';
}

export function downloadTourJson(filename: string, bundle: TourExportBundleV1): void {
  const text = JSON.stringify(bundle, null, 2);
  const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename.endsWith('.json') ? filename : `${filename}.json`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function normalizeImportedStep(raw: unknown, index: number, chapterTitle: string): TourStep {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`向导「${chapterTitle}」的第 ${index + 1} 步格式无效`);
  }
  const obj = raw as Record<string, unknown>;
  const route = typeof obj.route === 'string' ? obj.route.trim() : '';
  const title = typeof obj.title === 'string' ? obj.title.trim() : '';
  const body = typeof obj.body === 'string' ? obj.body.trim() : '';
  if (!route) throw new Error(`向导「${chapterTitle}」的第 ${index + 1} 步缺少页面路径 route`);
  if (!title) throw new Error(`向导「${chapterTitle}」的第 ${index + 1} 步缺少标题 title`);
  if (!body) throw new Error(`向导「${chapterTitle}」的第 ${index + 1} 步缺少说明 body`);

  const rawPerms = obj.require_perm ?? obj.requirePerm;
  const requirePermList = Array.isArray(rawPerms)
    ? rawPerms.filter((v): v is string => typeof v === 'string').map(v => v.trim()).filter(Boolean)
    : typeof rawPerms === 'string' && rawPerms.trim()
      ? [rawPerms.trim()]
      : null;

  const dto: TourStepDto = {
    id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `step_${Date.now()}_${index + 1}`,
    route,
    selector: typeof obj.selector === 'string' && obj.selector.trim() ? obj.selector.trim() : null,
    title,
    body,
    required: Boolean(obj.required),
    interactive: Boolean(obj.interactive),
    how: typeof obj.how === 'string' && obj.how.trim() ? obj.how.trim() : null,
    example: typeof obj.example === 'string' && obj.example.trim() ? obj.example.trim() : null,
    pitfall: typeof obj.pitfall === 'string' && obj.pitfall.trim() ? obj.pitfall.trim() : null,
    require_perm: requirePermList,
    require_rd_public: Boolean(obj.require_rd_public ?? obj.requireRdPublic),
    require_analysis_public: Boolean(obj.require_analysis_public ?? obj.requireAnalysisPublic),
    hint: typeof obj.hint === 'string' && obj.hint.trim() ? obj.hint.trim() : null,
  };
  return stepDtoToStep(dto);
}

function normalizeImportedChapter(raw: unknown, index: number): ImportedTourChapter {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`第 ${index + 1} 章格式无效`);
  }
  const obj = raw as Record<string, unknown>;
  const title = typeof obj.title === 'string' ? obj.title.trim() : '';
  if (!title) throw new Error(`第 ${index + 1} 章缺少向导名称 title`);
  const rawSteps = obj.steps;
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    throw new Error(`向导「${title}」至少需要 1 个步骤`);
  }
  const chapterIdRaw = obj.chapter_id ?? obj.id;
  const chapterId = typeof chapterIdRaw === 'string' && chapterIdRaw.trim() ? chapterIdRaw.trim() : undefined;
  const rawPerms = obj.require_perms ?? obj.requirePerm;
  const requirePerms = Array.isArray(rawPerms)
    ? normalizePermsList(rawPerms.filter((v): v is string => typeof v === 'string'))
    : typeof rawPerms === 'string'
      ? normalizePermsList(rawPerms)
      : [];
  const descRaw = obj.description ?? obj.desc;
  const sortRaw = obj.sort_order ?? obj.sortOrder;

  return {
    chapterId,
    isBuiltin: Boolean(obj.is_builtin ?? obj.isBuiltin),
    title,
    tag: typeof obj.tag === 'string' && obj.tag.trim() ? obj.tag.trim() : '导入向导',
    desc: typeof descRaw === 'string' ? descRaw.trim() : '',
    requirePerms,
    includeInAutoFlow: Boolean(obj.include_in_auto_flow ?? obj.includeInAutoFlow),
    isEnabled: obj.is_enabled !== undefined ? Boolean(obj.is_enabled) : obj.isEnabled !== undefined ? Boolean(obj.isEnabled) : true,
    sortOrder: typeof sortRaw === 'number' && Number.isFinite(sortRaw) ? sortRaw : 200,
    steps: rawSteps.map((step, sIdx) => normalizeImportedStep(step, sIdx, title)),
  };
}

export function parseImportedTourJson(text: string): ImportedTourChapter[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('JSON 文件无法解析，请确认文件格式完整且为 UTF-8 编码');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('JSON 顶层必须是对象或数组');
  }
  if (Array.isArray(parsed)) {
    if (parsed.length === 0) throw new Error('JSON 中没有任何向导章节');
    return parsed.map((ch, idx) => normalizeImportedChapter(ch, idx));
  }
  const obj = parsed as Record<string, unknown>;
  if (Array.isArray(obj.chapters)) {
    if (obj.chapters.length === 0) throw new Error('JSON 中的 chapters 为空');
    return obj.chapters.map((ch, idx) => normalizeImportedChapter(ch, idx));
  }
  if (Array.isArray(obj.steps)) {
    return [normalizeImportedChapter(obj, 0)];
  }
  throw new Error('未找到有效的向导章节（需要 chapters 数组或单章 steps 数组）');
}

export function serverDtoToSnapshot(dto: TourChapterDto): TourChapterSnapshotDto {
  return {
    chapter_id: dto.chapter_id,
    is_builtin: dto.is_builtin,
    title: dto.title,
    tag: dto.tag,
    description: dto.description,
    require_perms: dto.require_perms,
    steps: dto.steps,
    include_in_auto_flow: dto.include_in_auto_flow,
    is_enabled: dto.is_enabled,
    sort_order: dto.sort_order,
  };
}
